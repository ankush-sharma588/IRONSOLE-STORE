const mongoose = require('mongoose');
const Order = require('../models/Order');
const { releaseOrderInventoryInSession } = require('./inventoryReservations');
const { sendOrderNotice } = require('./brevoEmail');

async function finalizeRefund({ paymentId, refundId, amount }) {
  const session = await mongoose.startSession();
  let completedOrder = null;
  let shouldNotify = false;
  try {
    await session.withTransaction(async () => {
      shouldNotify = false;
      completedOrder = null;
      const order = await Order.findOne({ 'paymentDetails.razorpayPaymentId': paymentId }).session(session);
      if (!order) throw new Error(`No IronSole order found for refunded Razorpay payment ${paymentId}`);
      if (order.paymentDetails.refundId && refundId && order.paymentDetails.refundId !== refundId) {
        throw new Error('Razorpay refund ID does not match the pending IronSole refund');
      }
      const expectedPaise = Math.round(Number(order.paymentDetails.refundAmount || order.paymentBreakdown?.onlineAmountPaid || order.totalAmount) * 100);
      if (Number(amount) !== expectedPaise) throw new Error('Razorpay refund amount does not match the pending IronSole refund');
      if (order.paymentDetails.refundStatus === 'PROCESSED') {
        completedOrder = order;
        return;
      }
      if (!['REQUESTED', 'PROCESSING'].includes(order.paymentDetails.refundStatus)) {
        throw new Error('No matching refund is awaiting completion for this order');
      }

      const previousStatus = order.status;
      if (['OUT_FOR_DELIVERY', 'DELIVERED'].includes(previousStatus)) {
        throw new Error('A refund cannot automatically cancel an order that has already been dispatched');
      }
      shouldNotify = true;
      order.paymentDetails.refundStatus = 'PROCESSED';
      order.paymentDetails.refundId = refundId || order.paymentDetails.refundId;
      order.paymentDetails.refundProcessedAt = new Date();
      order.paymentDetails.refundFailureReason = '';
      order.paymentStatus = 'REFUNDED';
      order.status = 'CANCELLED';
      order.fulfilmentHold = false;
      order.fulfilmentHoldReason = '';
      order.deliveryTokenHash = '';
      order.deliveryTokenExpiresAt = null;
      order.updatedAt = new Date();
      await order.save({ session });
      const releasedOrder = await releaseOrderInventoryInSession(order._id, session);
      completedOrder = releasedOrder || order;
    }, { readPreference: 'primary', writeConcern: { w: 'majority' }, readConcern: { level: 'snapshot' } });
  } finally {
    await session.endSession();
  }

  if (completedOrder && shouldNotify) {
    sendOrderNotice(completedOrder, {
      subject: `Refund processed — IronSole order ${completedOrder.orderId}`,
      heading: 'Refund processed',
      message: 'Your online payment refund has been processed by the payment provider. Your order has been cancelled.',
      tag: 'refund-processed'
    }).catch(error => console.error('Refund email failed:', error.message));
  }
  return completedOrder;
}

async function markRefundFailed({ paymentId, refundId, reason }) {
  return Order.findOneAndUpdate(
    {
      'paymentDetails.razorpayPaymentId': paymentId,
      ...(refundId ? { $or: [
        { 'paymentDetails.refundId': refundId },
        { 'paymentDetails.refundId': '' },
        { 'paymentDetails.refundId': { $exists: false } }
      ] } : {}),
      'paymentDetails.refundStatus': { $in: ['REQUESTED', 'PROCESSING'] }
    },
    [
      { $set: {
        'paymentDetails.refundStatus': 'FAILED',
        'paymentDetails.refundFailureReason': String(reason || 'Refund failed').slice(0, 500),
        fulfilmentHold: { $ifNull: ['$paymentDetails.refundPriorFulfilmentHold', false] },
        fulfilmentHoldReason: { $ifNull: ['$paymentDetails.refundPriorHoldReason', ''] },
        'paymentDetails.refundPriorFulfilmentHold': false,
        'paymentDetails.refundPriorHoldReason': '',
        updatedAt: '$$NOW'
      } }
    ],
    { new: true }
  );
}

module.exports = { finalizeRefund, markRefundFailed };
