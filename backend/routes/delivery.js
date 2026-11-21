const express = require('express');
const crypto = require('crypto');
const Order = require('../models/Order');
const { sendOrderNotice } = require('../utils/brevoEmail');

const router = express.Router();
function tokenHash(token) {
  if (typeof token !== 'string' || token.length < 30 || token.length > 150) return '';
  return crypto.createHash('sha256').update(token).digest('hex');
}
function publicOrder(order) {
  return {
    orderId: order.orderId,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentDetails?.method || 'RAZORPAY',
    codAmountDue: Number(order.paymentBreakdown?.codAmountDue || 0),
    codAmountCollected: Number(order.paymentBreakdown?.codAmountCollected || 0),
    codCollectedAt: order.paymentBreakdown?.codCollectedAt || null,
    createdAt: order.createdAt,
    deliveredAt: order.deliveredAt,
    items: order.items.map(item => ({
      name: item.name, quantity: item.quantity, size: item.size,
      color: item.color, image: item.image
    }))
  };
}

router.get('/verify/:token', async (req, res, next) => {
  try {
    const hash = tokenHash(req.params.token);
    if (!hash) return res.status(404).json({ success: false, message: 'This delivery QR is not valid' });
    const order = await Order.findOne({ deliveryTokenHash: hash }).lean();
    if (!order || !order.deliveryTokenExpiresAt || order.deliveryTokenExpiresAt <= new Date()) {
      return res.status(404).json({ success: false, message: 'This delivery QR is invalid or has expired' });
    }
    if (!['OUT_FOR_DELIVERY', 'DELIVERED'].includes(order.status)) {
      return res.status(409).json({ success: false, message: 'This order is not currently out for delivery' });
    }
    const alreadyConfirmed = order.status === 'DELIVERED' || Boolean(order.deliveryTokenUsedAt);
    const isCodDue = order.paymentDetails?.method === 'COD' && Number(order.paymentBreakdown?.codAmountDue || 0) > Number(order.paymentBreakdown?.codAmountCollected || 0);
    res.json({
      success: true,
      alreadyConfirmed,
      canConfirm: alreadyConfirmed || (!isCodDue && order.paymentStatus === 'PAID'),
      data: publicOrder(order),
      message: isCodDue ? 'The COD balance must be collected and recorded by delivery staff before delivery can be confirmed.' : ''
    });
  } catch (error) { next(error); }
});

router.post('/confirm/:token', async (req, res, next) => {
  try {
    const hash = tokenHash(req.params.token);
    if (!hash) return res.status(404).json({ success: false, message: 'This delivery QR is not valid' });
    const now = new Date();
    const order = await Order.findOneAndUpdate(
      {
        deliveryTokenHash: hash,
        deliveryTokenExpiresAt: { $gt: now },
        deliveryTokenUsedAt: null,
        status: 'OUT_FOR_DELIVERY',
        paymentStatus: 'PAID',
        $or: [
          { 'paymentDetails.method': { $ne: 'COD' } },
          { $expr: { $gte: ['$paymentBreakdown.codAmountCollected', '$paymentBreakdown.codAmountDue'] } }
        ]
      },
      { $set: { status: 'DELIVERED', deliveredAt: now, deliveryTokenUsedAt: now, updatedAt: now } },
      { new: true }
    ).lean();
    if (!order) {
      const existing = await Order.findOne({ deliveryTokenHash: hash }).lean();
      if (existing && existing.status === 'DELIVERED') {
        return res.json({ success: true, alreadyConfirmed: true, message: 'Delivery was already confirmed', data: publicOrder(existing) });
      }
      if (existing?.paymentDetails?.method === 'COD' && Number(existing.paymentBreakdown?.codAmountCollected || 0) < Number(existing.paymentBreakdown?.codAmountDue || 0)) {
        return res.status(409).json({ success: false, message: 'The COD balance has not been recorded as collected yet. Ask the delivery agent to record the payment before confirming receipt.' });
      }
      return res.status(409).json({ success: false, message: 'This QR has expired or can no longer confirm delivery' });
    }
    sendOrderNotice(order, {
      subject: `Delivery confirmed — IronSole order ${order.orderId}`,
      heading: 'Delivery confirmed',
      message: 'Your delivery has been confirmed. Thank you for shopping with IronSole!',
      tag: 'delivered'
    }).catch(error => console.error('Delivery confirmation email failed:', error.message));
    res.json({ success: true, alreadyConfirmed: false, message: 'Delivery confirmed. Thank you!', data: publicOrder(order) });
  } catch (error) { next(error); }
});

module.exports = router;
