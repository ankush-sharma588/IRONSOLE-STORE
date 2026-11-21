const express = require('express');
const crypto = require('crypto');
const GatewayEvent = require('../models/GatewayEvent');
const Order = require('../models/Order');
const { recordCapturedPayment } = require('./payment');
const { finalizeRefund, markRefundFailed } = require('../utils/refunds');

const router = express.Router();

function signatureMatches(rawBody, signature, secret) {
  if (!Buffer.isBuffer(rawBody) || typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const received = Buffer.from(signature, 'hex');
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

router.post('/razorpay', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
  let eventId = '';
  let eventRecordId = null;
  try {
    const secret = String(process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
    if (!secret) {
      console.error('Razorpay webhook received but RAZORPAY_WEBHOOK_SECRET is not configured');
      return res.status(503).json({ success: false, message: 'Webhook is not configured' });
    }
    const signature = req.get('X-Razorpay-Signature') || '';
    if (!signatureMatches(req.body, signature, secret)) {
      return res.status(400).json({ success: false, message: 'Invalid Razorpay webhook signature' });
    }

    let event;
    try { event = JSON.parse(req.body.toString('utf8')); }
    catch { return res.status(400).json({ success: false, message: 'Invalid webhook JSON' }); }

    const eventType = String(event.event || 'unknown');
    const payment = event.payload?.payment?.entity || null;
    const refund = event.payload?.refund?.entity || null;
    const paymentId = String(payment?.id || refund?.payment_id || '');
    const razorpayOrderId = String(payment?.order_id || '');
    const refundId = String(refund?.id || '');
    eventId = String(req.get('x-razorpay-event-id') || crypto.createHash('sha256').update(req.body).digest('hex'));

    // Durable inbox + atomic lease. Razorpay delivers at least once and may send events out of order.
    const inbox = await GatewayEvent.findOneAndUpdate(
      { eventId },
      { $setOnInsert: { eventId, eventType, paymentId, razorpayOrderId, refundId, status: 'RECEIVED', attempts: 0 } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    eventRecordId = inbox._id;
    if (inbox.status === 'PROCESSED') return res.status(200).json({ success: true, duplicate: true });

    const now = new Date();
    const claimed = await GatewayEvent.findOneAndUpdate(
      {
        _id: inbox._id,
        $or: [
          { status: 'RECEIVED' },
          { status: 'FAILED' },
          { status: 'PROCESSING', processingUntil: { $lte: now } }
        ]
      },
      { $set: { status: 'PROCESSING', processingUntil: new Date(Date.now() + 60 * 1000), lastError: '' }, $inc: { attempts: 1 } },
      { new: true }
    );
    if (!claimed) {
      // A concurrent delivery owns the lease. Non-2xx asks the provider to retry after that lease.
      return res.status(500).json({ success: false, message: 'This event is already being processed; retry requested.' });
    }

    if (eventType === 'payment.captured') {
      if (!payment || payment.status !== 'captured') throw new Error('Captured event has no captured payment entity');
      await recordCapturedPayment({ razorpayOrderId, paymentId, amount: payment.amount, currency: payment.currency, source: 'webhook' });
    } else if (eventType === 'payment.failed' && payment) {
      await Order.updateOne(
        { 'paymentDetails.razorpayOrderId': razorpayOrderId, paymentStatus: 'PENDING' },
        { $set: {
          'paymentDetails.gatewayPaymentStatus': 'failed',
          'paymentDetails.lastFailureAt': new Date(),
          'paymentDetails.lastFailureCode': String(payment.error_code || '').slice(0, 100),
          'paymentDetails.lastFailureDescription': String(payment.error_description || payment.error_reason || 'Payment attempt failed').slice(0, 500)
        } }
      );
    } else if (eventType === 'refund.processed' && refund) {
      if (!refund.payment_id || !refund.id || !Number.isFinite(Number(refund.amount))) throw new Error('Refund event is missing its payment, refund ID or amount');
      const relatedOrder = await Order.findOne({ 'paymentDetails.razorpayPaymentId': refund.payment_id });
      if (!relatedOrder) {
        // This merchant account may also receive webhook events for payments not created by IronSole.
        console.warn(`Ignoring processed Razorpay refund ${refund.id}: no IronSole order matches payment ${refund.payment_id}`);
      } else if (['REQUESTED', 'PROCESSING'].includes(relatedOrder.paymentDetails?.refundStatus)) {
        await finalizeRefund({ paymentId: refund.payment_id, refundId: refund.id, amount: refund.amount });
      } else if (relatedOrder.paymentDetails?.refundStatus === 'PROCESSED' && relatedOrder.paymentDetails?.refundId === refund.id) {
        // Duplicate event with a different webhook event ID; already fully reconciled.
      } else {
        // A dashboard/manual refund has no IronSole refund intent. Do not infer full cancellation
        // from a possibly partial refund. Pause fulfilment and leave an auditable review marker.
        await Order.updateOne(
          { _id: relatedOrder._id },
          { $set: {
            fulfilmentHold: true,
            fulfilmentHoldReason: `Razorpay refund ${refund.id} (${Number(refund.amount)} paise) was processed outside IronSole. Reconcile the refund and customer/order balance before fulfilment.`,
            'paymentDetails.externalRefundId': String(refund.id),
            'paymentDetails.externalRefundAmount': Number(refund.amount) / 100,
            'paymentDetails.externalRefundDetectedAt': new Date(),
            'paymentDetails.gatewayPaymentStatus': 'external_refund_manual_review'
          } }
        );
      }
    } else if (eventType === 'refund.failed' && refund) {
      if (!refund.payment_id) throw new Error('Failed-refund event is missing its payment ID');
      await markRefundFailed({
        paymentId: refund.payment_id,
        refundId: refund.id,
        reason: refund.error_description || refund.failure_reason || 'Razorpay reported that the refund failed'
      });
    }

    await GatewayEvent.updateOne(
      { _id: claimed._id, status: 'PROCESSING' },
      { $set: { status: 'PROCESSED', processedAt: new Date(), processingUntil: null, lastError: '' } }
    );
    return res.status(200).json({ success: true, received: true });
  } catch (error) {
    console.error('Razorpay webhook processing failed:', error.message);
    if (eventRecordId) {
      await GatewayEvent.updateOne(
        { _id: eventRecordId, status: 'PROCESSING' },
        { $set: { status: 'FAILED', processingUntil: null, lastError: String(error.message || 'Webhook processing failed').slice(0, 500) } }
      ).catch(() => {});
    }
    // Non-2xx asks Razorpay to retry. Business handlers are independently idempotent.
    return res.status(500).json({ success: false, message: 'Webhook processing failed; retry requested' });
  }
});

module.exports = router;
