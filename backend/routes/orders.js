const express = require('express');
const crypto = require('crypto');
const QRCode = require('qrcode');
const mongoose = require('mongoose');
const Razorpay = require('razorpay');
const Order = require('../models/Order');
const Inventory = require('../models/Inventory');
const { requireAdmin } = require('../middleware/requireAdmin');
const { releaseOrderInventoryInSession } = require('../utils/inventoryReservations');
const { finalizeRefund } = require('../utils/refunds');
const { recordCapturedPayment } = require('./payment');
const { sendOrderNotice } = require('../utils/brevoEmail');

const router = express.Router();
router.use(requireAdmin);

function amountInPaise(value) {
  const result = Math.round(Number(value || 0) * 100);
  if (!Number.isSafeInteger(result) || result < 0) throw new Error('Invalid payment amount stored on the order');
  return result;
}

function canFulfil(order) {
  if (order.fulfilmentHold || !order.inventoryReserved) return false;
  if (order.paymentDetails?.method === 'COD') return ['COD_PENDING', 'PARTIALLY_PAID', 'PAID'].includes(order.paymentStatus);
  return order.paymentStatus === 'PAID';
}

router.get('/', async (req, res, next) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const filter = {};
    if (req.query.status) filter.status = String(req.query.status);
    if (req.query.paymentStatus) filter.paymentStatus = String(req.query.paymentStatus);
    const [orders, total] = await Promise.all([
      Order.find(filter).sort({ createdAt: -1 }).limit(limit).skip((page - 1) * limit).lean(),
      Order.countDocuments(filter)
    ]);
    res.json({ success: true, data: orders, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) { next(error); }
});

router.get('/:orderId', async (req, res, next) => {
  try {
    const order = await Order.findOne({ orderId: req.params.orderId }).lean();
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    res.json({ success: true, data: order });
  } catch (error) { next(error); }
});

router.patch('/:orderId/payment', async (req, res, next) => {
  try {
    const transactionId = String(req.body.transactionId || '').trim();
    if (transactionId.length < 4 || transactionId.length > 100) {
      return res.status(400).json({ success: false, message: 'Enter the transaction/reference ID checked against your bank statement' });
    }
    const order = await Order.findOne({ orderId: req.params.orderId });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (order.paymentDetails?.gateway === 'RAZORPAY') return res.status(409).json({ success: false, message: 'Razorpay payments are verified automatically. Do not manually mark this order paid.' });
    if (order.paymentStatus === 'PAID') return res.status(409).json({ success: false, message: 'Payment is already verified' });
    if (order.status !== 'PENDING_PAYMENT') return res.status(409).json({ success: false, message: 'This order can no longer be marked paid' });
    order.paymentStatus = 'PAID';
    order.status = 'PAID';
    order.paymentDetails.transactionId = transactionId;
    order.paymentDetails.verifiedAt = new Date();
    order.paymentDetails.verifiedBy = req.admin.sub;
    if (order.paymentBreakdown) {
      order.paymentBreakdown.onlineAmountPaid = Number(order.paymentBreakdown.onlineAmountDue || order.totalAmount);
    }
    await order.save();
    res.json({ success: true, message: 'Payment marked verified', data: order });
  } catch (error) { next(error); }
});

router.patch('/:orderId/status', async (req, res, next) => {
  const status = String(req.body.status || '').toUpperCase();
  const allowed = ['PROCESSING', 'PACKED', 'OUT_FOR_DELIVERY', 'CANCELLED'];
  if (!allowed.includes(status)) return res.status(400).json({ success: false, message: 'Invalid order status. Delivery can only be completed by the customer QR.' });

  try {
    const order = await Order.findOne({ orderId: req.params.orderId });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (order.fulfilmentHold && status !== 'CANCELLED') {
      return res.status(409).json({ success: false, message: order.fulfilmentHoldReason || 'Resolve the order hold before fulfilment' });
    }

    const transitions = {
      PENDING_PAYMENT: ['CANCELLED'],
      CONFIRMED: ['PROCESSING', 'CANCELLED'],
      PAID: ['PROCESSING', 'CANCELLED'],
      PROCESSING: ['PACKED', 'CANCELLED'],
      PACKED: ['OUT_FOR_DELIVERY', 'CANCELLED'],
      OUT_FOR_DELIVERY: [], DELIVERED: [], CANCELLED: [], REFUNDED: []
    };
    if (!(transitions[order.status] || []).includes(status)) {
      return res.status(409).json({ success: false, message: `Cannot move an order from ${order.status} to ${status}` });
    }
    if (status !== 'CANCELLED' && !canFulfil(order)) {
      return res.status(409).json({ success: false, message: 'Verify the required online payment and resolve inventory before fulfilment' });
    }
    if (status === 'CANCELLED') {
      if (['CREATING', 'UNKNOWN'].includes(order.paymentDetails?.gatewayOrderCreationStatus) && !order.paymentDetails?.razorpayOrderId) {
        return res.status(409).json({ success: false, message: 'Reconcile the uncertain Razorpay order-creation result before cancelling. It may already exist and could still capture a payment.' });
      }
      const onlineAmountPaid = Number(order.paymentBreakdown?.onlineAmountPaid || 0);
      const legacyPrepaidAmount = order.paymentDetails?.method !== 'COD' && order.paymentStatus === 'PAID' ? Number(order.totalAmount) : 0;
      const onlinePaid = onlineAmountPaid > 0 ? onlineAmountPaid : legacyPrepaidAmount;
      if (onlinePaid > 0) {
        return res.status(409).json({ success: false, message: 'This order has collected online money. Use Refund & Cancel so the provider refund is recorded before stock is released.' });
      }
      const session = await mongoose.startSession();
      let cancelled = null;
      try {
        await session.withTransaction(async () => {
          cancelled = await Order.findOneAndUpdate(
            {
              _id: order._id,
              status: order.status,
              paymentStatus: order.paymentStatus,
              fulfilmentHold: false,
              'paymentDetails.gatewayOrderCreationStatus': order.paymentDetails?.gatewayOrderCreationStatus
            },
            { $set: { status: 'CANCELLED', deliveryTokenHash: '', deliveryTokenExpiresAt: null, updatedAt: new Date() } },
            { new: true, session }
          );
          if (!cancelled) throw Object.assign(new Error('Order changed while it was being cancelled. Refresh and retry.'), { status: 409 });
          await releaseOrderInventoryInSession(order._id, session);
        }, { readPreference: 'primary', writeConcern: { w: 'majority' }, readConcern: { level: 'snapshot' } });
      } finally { await session.endSession(); }
      return res.json({ success: true, message: 'Order cancelled and reserved stock released.', data: cancelled });
    }

    const updated = await Order.findOneAndUpdate(
      { _id: order._id, status: order.status, fulfilmentHold: false, inventoryReserved: true },
      { $set: { status, updatedAt: new Date() } },
      { new: true }
    );
    if (!updated) return res.status(409).json({ success: false, message: 'Order changed during this update. Refresh and try again.' });

    const customerMessages = {
      PROCESSING: ['Your IronSole order is being prepared', 'Your order is confirmed and our team has started preparing it.'],
      PACKED: ['Your IronSole order is packed', 'Your order has been packed and is ready for dispatch.'],
      OUT_FOR_DELIVERY: ['Your IronSole order is out for delivery', 'Your parcel is on its way. The delivery QR confirms receipt after any COD balance is collected.']
    };
    if (customerMessages[status]) {
      const [heading, message] = customerMessages[status];
      sendOrderNotice(updated, { subject: `${heading} — ${updated.orderId}`, heading, message, tag: status.toLowerCase() })
        .catch(error => console.error('Order status email failed:', error.message));
    }
    res.json({ success: true, message: `Order updated to ${status}`, data: updated });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, message: error.message });
    next(error);
  }
});

router.post('/:orderId/reconcile-inventory', async (req, res, next) => {
  const session = await mongoose.startSession();
  try {
    let updatedOrder = null;
    await session.withTransaction(async () => {
      const order = await Order.findOne({ orderId: req.params.orderId }).session(session);
      if (!order) throw Object.assign(new Error('Order not found'), { status: 404 });
      if (!['PAID', 'PARTIALLY_PAID'].includes(order.paymentStatus) || order.status === 'CANCELLED' || !order.fulfilmentHold || order.inventoryReserved) {
        throw Object.assign(new Error('This order does not need inventory reconciliation'), { status: 409 });
      }

      for (const item of order.items) {
        const updated = await Inventory.findOneAndUpdate(
          { productId: item.productId, active: true, variants: { $elemMatch: { size: String(item.size), color: item.color, stock: { $gte: item.quantity } } } },
          { $inc: { 'variants.$.stock': -item.quantity }, $set: { updatedAt: new Date() } },
          { new: true, session }
        );
        if (!updated) throw Object.assign(new Error(`Insufficient stock to reconcile ${item.name}, size ${item.size} (${item.color}). Update inventory or issue the appropriate refund.`), { status: 409 });
      }
      updatedOrder = await Order.findOneAndUpdate(
        { _id: order._id, paymentStatus: order.paymentStatus, fulfilmentHold: true, inventoryReserved: false },
        { $set: { inventoryReserved: true, inventoryReleasedAt: null, fulfilmentHold: false, fulfilmentHoldReason: '', updatedAt: new Date() } },
        { new: true, session }
      );
      if (!updatedOrder) throw Object.assign(new Error('Order changed during reconciliation. Refresh and try again.'), { status: 409 });
    }, { readPreference: 'primary', writeConcern: { w: 'majority' }, readConcern: { level: 'snapshot' } });
    res.json({ success: true, message: 'Inventory reserved successfully. The order can now be processed.', data: updatedOrder });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, message: error.message });
    next(error);
  } finally { await session.endSession(); }
});

// Recover an uncertain Razorpay order-creation response without creating a second provider order.
// The admin supplies the order ID found in the Razorpay dashboard; the API verifies its receipt,
// notes, amount and currency directly with Razorpay before attaching it to the IronSole order.
router.post('/:orderId/reconcile-payment-session', async (req, res, next) => {
  try {
    const order = await Order.findOne({ orderId: req.params.orderId });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (order.paymentDetails?.gateway !== 'RAZORPAY' || order.paymentDetails?.method === 'COD' && Number(order.paymentBreakdown?.onlineAmountDue || 0) <= 0) {
      return res.status(409).json({ success: false, message: 'This order does not have an online Razorpay payment session to reconcile.' });
    }
    if (order.paymentDetails?.gatewayOrderCreationStatus === 'CREATED' && order.paymentDetails?.razorpayOrderId) {
      return res.json({ success: true, alreadyReconciled: true, message: 'The Razorpay payment session is already linked to this order.' });
    }
    const creationState = order.paymentDetails?.gatewayOrderCreationStatus;
    if (!['UNKNOWN', 'CREATING'].includes(creationState)) {
      return res.status(409).json({ success: false, message: `This payment session is in ${creationState || 'an unsupported'} state and does not need manual reconciliation.` });
    }
    if (creationState === 'CREATING') {
      const startedAt = order.paymentDetails?.gatewayOrderCreationStartedAt?.getTime?.() || 0;
      if (!startedAt || Date.now() - startedAt < 2 * 60 * 1000) {
        return res.status(409).json({ success: false, message: 'Payment-session creation is still recent. Refresh the order and retry after the current request has settled.' });
      }
    }

    const razorpayOrderId = String(req.body?.razorpayOrderId || '').trim();
    if (!/^order_[A-Za-z0-9]+$/.test(razorpayOrderId)) {
      return res.status(400).json({ success: false, message: 'Enter the Razorpay order ID from the payment dashboard.' });
    }
    const keyId = String(process.env.RAZORPAY_KEY_ID || '').trim();
    const keySecret = String(process.env.RAZORPAY_KEY_SECRET || '').trim();
    if (!keyId || !keySecret) return res.status(503).json({ success: false, message: 'Razorpay is not configured on the backend.' });

    const client = new Razorpay({ key_id: keyId, key_secret: keySecret });
    const providerOrder = await client.orders.fetch(razorpayOrderId);
    const expectedAmount = Math.round(Number(order.paymentBreakdown?.onlineAmountDue || 0) * 100);
    const receiptMatches = String(providerOrder.receipt || '') === order.orderId;
    const noteMatches = String(providerOrder.notes?.ironsoleOrderId || '') === order.orderId;
    if (providerOrder.id !== razorpayOrderId || (!receiptMatches && !noteMatches) ||
        Number(providerOrder.amount) !== expectedAmount || String(providerOrder.currency).toUpperCase() !== 'INR') {
      return res.status(409).json({ success: false, message: 'That Razorpay order does not match this IronSole order, receipt, amount and currency.' });
    }

    const paymentsResult = await client.orders.fetchPayments(razorpayOrderId);
    const capturedPayments = (paymentsResult.items || []).filter(payment => payment.status === 'captured' || payment.captured === true);
    if (capturedPayments.length > 1) {
      await Order.updateOne(
        { _id: order._id, paymentStatus: 'PENDING' },
        { $set: { fulfilmentHold: true, fulfilmentHoldReason: 'More than one captured payment was found for this Razorpay order. Manual payment reconciliation is required before fulfilment.' } }
      );
      return res.status(409).json({ success: false, message: 'Multiple captured payments were found. The order has been placed on hold. Reconcile the duplicate captures with the payment provider before fulfilment.' });
    }
    if (!['created', 'attempted', 'paid'].includes(String(providerOrder.status || '').toLowerCase())) {
      return res.status(409).json({ success: false, message: `Razorpay reports this payment order as ${providerOrder.status || 'unknown'}; it cannot be safely attached.` });
    }
    if (String(providerOrder.status).toLowerCase() === 'paid' && capturedPayments.length !== 1) {
      return res.status(409).json({ success: false, message: 'Razorpay reports this order paid but did not return exactly one captured payment. Retry reconciliation or contact payment support.' });
    }
    if (capturedPayments.length === 1 &&
        (Number(capturedPayments[0].amount) !== expectedAmount || String(capturedPayments[0].currency).toUpperCase() !== 'INR')) {
      await Order.updateOne(
        { _id: order._id, paymentStatus: 'PENDING' },
        { $set: { fulfilmentHold: true, fulfilmentHoldReason: 'A captured payment does not match the expected online amount. Manual payment reconciliation is required.' } }
      );
      return res.status(409).json({ success: false, message: 'The captured Razorpay payment does not match the expected amount. The order has been placed on hold.' });
    }

    const linked = await Order.findOneAndUpdate(
      { _id: order._id, 'paymentDetails.gatewayOrderCreationStatus': { $in: ['UNKNOWN', 'CREATING'] }, 'paymentDetails.razorpayOrderId': { $in: ['', null] } },
      { $set: { 'paymentDetails.razorpayOrderId': razorpayOrderId, 'paymentDetails.gatewayOrderCreationStatus': 'CREATED', 'paymentDetails.lastFailureDescription': '' } },
      { new: true }
    );
    if (!linked) {
      const latest = await Order.findById(order._id);
      if (latest?.paymentDetails?.razorpayOrderId === razorpayOrderId && latest.paymentDetails.gatewayOrderCreationStatus === 'CREATED') {
        return res.json({ success: true, alreadyReconciled: true, message: 'The Razorpay payment session is already linked to this order.' });
      }
      return res.status(409).json({ success: false, message: 'The order changed during reconciliation. Reload it and try again.' });
    }

    if (capturedPayments.length === 1) {
      const paid = capturedPayments[0];
      const updated = await recordCapturedPayment({ razorpayOrderId, paymentId: paid.id, amount: paid.amount, currency: paid.currency, source: 'reconciliation' });
      return res.json({ success: true, message: 'Payment session linked and captured payment verified with Razorpay.', data: { orderId: updated.orderId, paymentStatus: updated.paymentStatus, orderStatus: updated.status } });
    }
    return res.json({ success: true, message: 'Razorpay payment session verified and linked. No captured payment was found; the customer may continue with the same payment session.', data: { orderId: linked.orderId, paymentStatus: linked.paymentStatus, orderStatus: linked.status } });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, message: error.message });
    next(error);
  }
});

// Initiate or safely retry a full refund of the money actually received online.
// For COD, this refunds the online shipping fee only; the undelivered COD amount was never collected.
router.post('/:orderId/refund', async (req, res, next) => {
  try {
    let order = await Order.findOne({ orderId: req.params.orderId });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (['OUT_FOR_DELIVERY', 'DELIVERED'].includes(order.status)) {
      return res.status(409).json({ success: false, message: 'This order has already been dispatched. The automatic refund-and-cancel flow is limited to orders before dispatch.' });
    }

    const paymentId = order.paymentDetails?.razorpayPaymentId;
    if (Number(order.paymentDetails?.externalRefundAmount || 0) > 0 || order.paymentDetails?.externalRefundId) {
      return res.status(409).json({ success: false, message: 'A refund was already detected outside IronSole. Reconcile it with the provider before requesting another refund.' });
    }
    const onlineAmountPaid = Number(order.paymentBreakdown?.onlineAmountPaid || 0);
    const legacyPrepaidAmount = order.paymentDetails?.method !== 'COD' && order.paymentStatus === 'PAID' ? Number(order.totalAmount) : 0;
    const onlinePaid = onlineAmountPaid > 0 ? onlineAmountPaid : legacyPrepaidAmount;
    if (!paymentId || onlinePaid <= 0 || order.paymentDetails?.gateway !== 'RAZORPAY') {
      return res.status(409).json({ success: false, message: 'No captured online payment is available for provider refund on this order.' });
    }

    let refundStatus = order.paymentDetails.refundStatus || 'NONE';
    if (refundStatus === 'PROCESSED') {
      return res.json({ success: true, message: 'Refund is already processed.', data: { orderId: order.orderId, refundStatus, refundId: order.paymentDetails.refundId } });
    }
    if (refundStatus === 'FAILED') {
      return res.status(409).json({ success: false, message: `The previous refund request failed: ${order.paymentDetails.refundFailureReason || 'provider declined the refund'}. Contact payment support before retrying.` });
    }

    if (refundStatus === 'NONE') {
      const reason = String(req.body?.reason || 'Order cancelled by store').trim().slice(0, 200);
      const key = crypto.randomBytes(16).toString('hex');
      order = await Order.findOneAndUpdate(
        { _id: order._id, 'paymentDetails.refundStatus': { $in: ['NONE', null] }, status: order.status },
        { $set: {
          'paymentDetails.refundStatus': 'REQUESTED',
          'paymentDetails.refundIdempotencyKey': key,
          'paymentDetails.refundAmount': onlinePaid,
          'paymentDetails.refundReason': reason,
          'paymentDetails.refundRequestedAt': new Date(),
          'paymentDetails.refundFailureReason': '',
          'paymentDetails.refundPriorFulfilmentHold': Boolean(order.fulfilmentHold),
          'paymentDetails.refundPriorHoldReason': String(order.fulfilmentHoldReason || ''),
          fulfilmentHold: true,
          fulfilmentHoldReason: 'Refund requested. Fulfilment is paused until the payment provider confirms the refund.'
        } },
        { new: true }
      );
      if (!order) return res.status(409).json({ success: false, message: 'A refund request was started by another admin. Refresh the order.' });
      refundStatus = 'REQUESTED';
    }

    if (!['REQUESTED', 'PROCESSING'].includes(refundStatus) || !order.paymentDetails.refundIdempotencyKey) {
      return res.status(409).json({ success: false, message: 'Refund is not in a retryable state. Contact payment support.' });
    }

    const amountPaise = amountInPaise(order.paymentDetails.refundAmount);
    const keyId = String(process.env.RAZORPAY_KEY_ID || '').trim();
    const keySecret = String(process.env.RAZORPAY_KEY_SECRET || '').trim();
    if (!keyId || !keySecret) return res.status(503).json({ success: false, message: 'Razorpay is not configured on the backend.' });

    let providerResponse;
    try {
      const response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}/refund`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`,
          'Content-Type': 'application/json',
          'X-Refund-Idempotency': order.paymentDetails.refundIdempotencyKey
        },
        body: JSON.stringify({
          amount: amountPaise,
          speed: 'normal',
          notes: { ironsole_order_id: order.orderId, reason: order.paymentDetails.refundReason || 'Order cancelled' }
        })
      });
      providerResponse = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status >= 400 && response.status < 500 && ![408, 409, 429].includes(response.status)) {
          await Order.updateOne(
            { _id: order._id, 'paymentDetails.refundStatus': { $in: ['REQUESTED', 'PROCESSING'] } },
            { $set: { 'paymentDetails.refundStatus': 'FAILED', 'paymentDetails.refundFailureReason': String(providerResponse.error?.description || providerResponse.error?.reason || 'Payment provider rejected the refund').slice(0, 500), fulfilmentHold: false, fulfilmentHoldReason: '' } }
          );
          return res.status(409).json({ success: false, message: providerResponse.error?.description || 'The payment provider rejected the refund. Check payment settings and reconcile with the provider.' });
        }
        return res.status(202).json({ success: true, message: 'Refund request has an uncertain provider response. It is safe to retry this same request; the same idempotency key will be reused.', data: { orderId: order.orderId, refundStatus: 'REQUESTED' } });
      }
    } catch (networkError) {
      // Keep REQUESTED plus the same key and exact body so retry cannot double-refund.
      return res.status(202).json({ success: true, message: 'Refund request is awaiting provider confirmation. Retry from this order to safely check the same request.', data: { orderId: order.orderId, refundStatus: 'REQUESTED' } });
    }

    // Keep the order PROCESSING until finalizeRefund atomically commits the refund,
    // cancellation and stock release. Marking PROCESSED here would short-circuit it.
    const nextStatus = 'PROCESSING';
    await Order.updateOne(
      { _id: order._id, 'paymentDetails.refundStatus': { $in: ['REQUESTED', 'PROCESSING'] } },
      { $set: {
        'paymentDetails.refundStatus': nextStatus,
        ...(providerResponse.id ? { 'paymentDetails.refundId': providerResponse.id } : {}),
        'paymentDetails.refundFailureReason': ''
      } }
    );
    if (providerResponse.status === 'processed') {
      const done = await finalizeRefund({ paymentId, refundId: providerResponse.id, amount: providerResponse.amount });
      return res.json({ success: true, message: 'Refund processed and order cancelled.', data: { orderId: done.orderId, refundStatus: 'PROCESSED', refundId: providerResponse.id } });
    }
    return res.status(202).json({ success: true, message: 'Refund accepted by Razorpay. Fulfilment remains paused until the refund.processed webhook confirms completion.', data: { orderId: order.orderId, refundStatus: 'PROCESSING', refundId: providerResponse.id || '' } });
  } catch (error) { next(error); }
});

// Delivery agent/admin records the exact COD balance collected before customer QR confirmation.
router.post('/:orderId/cod-collection', async (req, res, next) => {
  try {
    const order = await Order.findOne({ orderId: req.params.orderId });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (order.paymentDetails?.method !== 'COD') return res.status(409).json({ success: false, message: 'This is not a Cash on Delivery order.' });
    if (order.status !== 'OUT_FOR_DELIVERY') return res.status(409).json({ success: false, message: 'COD collection can only be recorded while the order is out for delivery.' });
    if (order.paymentStatus === 'PAID' && order.paymentBreakdown?.codCollectedAt) {
      return res.json({ success: true, alreadyCollected: true, data: order.paymentBreakdown });
    }
    const onlineDue = Number(order.paymentBreakdown?.onlineAmountDue || 0);
    const onlinePaid = Number(order.paymentBreakdown?.onlineAmountPaid || 0);
    if (onlinePaid + 0.009 < onlineDue) {
      return res.status(409).json({ success: false, message: 'The required shipping payment has not been verified. Do not collect or confirm the COD balance yet.' });
    }
    const amountDue = Number(order.paymentBreakdown?.codAmountDue || 0);
    if (amountDue <= 0) return res.status(409).json({ success: false, message: 'There is no COD balance due on this order.' });
    const method = String(req.body?.method || '').toUpperCase();
    const reference = String(req.body?.reference || '').trim();
    if (!['CASH', 'UPI', 'CARD', 'OTHER'].includes(method)) return res.status(400).json({ success: false, message: 'Choose CASH, UPI, CARD or OTHER as the collection method.' });
    if (['UPI', 'CARD'].includes(method) && (reference.length < 4 || reference.length > 100)) {
      return res.status(400).json({ success: false, message: 'Enter the bank/payment reference for the COD collection.' });
    }
    const now = new Date();
    const updated = await Order.findOneAndUpdate(
      {
        _id: order._id,
        status: 'OUT_FOR_DELIVERY',
        paymentStatus: { $in: ['COD_PENDING', 'PARTIALLY_PAID'] },
        'paymentDetails.method': 'COD',
        'paymentBreakdown.codCollectedAt': null,
        'paymentBreakdown.codAmountCollected': 0
      },
      { $set: {
        paymentStatus: 'PAID',
        'paymentBreakdown.codAmountCollected': amountDue,
        'paymentBreakdown.codCollectionMethod': method,
        'paymentBreakdown.codCollectionReference': reference,
        'paymentBreakdown.codCollectedAt': now,
        'paymentBreakdown.codCollectedBy': req.admin.sub,
        updatedAt: now
      } },
      { new: true }
    );
    if (!updated) return res.status(409).json({ success: false, message: 'COD payment was already recorded or the order changed. Refresh before trying again.' });
    sendOrderNotice(updated, {
      subject: `COD payment recorded — IronSole order ${updated.orderId}`,
      heading: 'Cash on Delivery payment received',
      message: 'The delivery balance has been recorded by the store. You can now confirm receipt using your delivery QR.',
      tag: 'cod-collected'
    }).catch(error => console.error('COD collection email failed:', error.message));
    res.json({ success: true, message: 'Exact COD balance recorded. Customer delivery confirmation is now enabled.', data: updated.paymentBreakdown });
  } catch (error) { next(error); }
});

router.post('/:orderId/delivery-qr', async (req, res, next) => {
  try {
    const order = await Order.findOne({ orderId: req.params.orderId });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    const isCod = order.paymentDetails?.method === 'COD';
    if (order.status !== 'OUT_FOR_DELIVERY' || (isCod ? !['COD_PENDING', 'PARTIALLY_PAID', 'PAID'].includes(order.paymentStatus) : order.paymentStatus !== 'PAID')) {
      return res.status(409).json({ success: false, message: 'The order must be paid as required and marked OUT_FOR_DELIVERY before generating its customer QR.' });
    }
    const frontendUrl = String(process.env.FRONTEND_URL || '').trim().replace(/\/$/, '');
    if (!/^https?:\/\//i.test(frontendUrl)) {
      return res.status(503).json({ success: false, message: 'Set FRONTEND_URL to your public storefront URL on the backend.' });
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
    const verifyUrl = `${frontendUrl}/verify-delivery.html?token=${encodeURIComponent(token)}`;
    const qrCode = await QRCode.toDataURL(verifyUrl, { width: 340, margin: 2, errorCorrectionLevel: 'M' });
    const updated = await Order.findOneAndUpdate(
      { _id: order._id, status: 'OUT_FOR_DELIVERY', deliveryTokenUsedAt: null },
      { $set: { deliveryTokenHash: tokenHash, deliveryTokenExpiresAt: expiresAt, updatedAt: new Date() } },
      { new: true }
    );
    if (!updated) return res.status(409).json({ success: false, message: 'Delivery state changed while creating the QR. Refresh and try again.' });
    res.json({ success: true, data: { orderId: updated.orderId, qrCode, verifyUrl, expiresAt } });
  } catch (error) { next(error); }
});

module.exports = router;
