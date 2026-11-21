const express = require('express');
const Order = require('../models/Order');
const { requireCustomer } = require('../middleware/requireAdmin');

const router = express.Router();
router.use(requireCustomer);

router.get('/orders', async (req, res, next) => {
  try {
    const email = String(req.customer.sub).toLowerCase();
    const orders = await Order.find({ 'customerInfo.email': email })
      .select('orderId customerInfo.name items subtotal shippingAmount taxAmount totalAmount paymentStatus status createdAt paymentDetails.gateway paymentDetails.gatewayPaymentStatus')
      .sort({ createdAt: -1 }).limit(50).lean();
    res.json({ success: true, data: orders });
  } catch (error) { next(error); }
});

module.exports = router;
