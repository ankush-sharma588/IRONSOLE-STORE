const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');
const Razorpay = require('razorpay');
const Order = require('../models/Order');
const Inventory = require('../models/Inventory');
const UPIGenerator = require('../utils/upiGenerator');
const { requireCustomer } = require('../middleware/requireAdmin');
const { releaseOrderInventoryInSession } = require('../utils/inventoryReservations');
const { sendOrderNotice } = require('../utils/brevoEmail');

const router = express.Router();

function validText(value, max = 180) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;
}

function getRazorpay() {
  const keyId = String(process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = String(process.env.RAZORPAY_KEY_SECRET || '').trim();
  if (!keyId || !keySecret) {
    throw Object.assign(new Error('Razorpay is not configured. Ask the store operator to configure the payment service.'), { status: 503 });
  }
  return { client: new Razorpay({ key_id: keyId, key_secret: keySecret }), keyId, keySecret };
}

function safeEqualHex(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || !/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) return false;
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function moneyFromPaise(paise) {
  return Number((Number(paise) / 100).toFixed(2));
}

function checkoutResponse(order) {
  const onlineDue = Number(order.paymentBreakdown?.onlineAmountDue || 0);
  const onlinePaid = Number(order.paymentBreakdown?.onlineAmountPaid || 0);
  const amountDueNow = Math.max(0, Number((onlineDue - onlinePaid).toFixed(2)));
  return {
    orderId: order.orderId,
    items: order.items,
    subtotal: order.subtotal,
    shippingAmount: order.shippingAmount,
    taxAmount: order.taxAmount,
    totalAmount: order.totalAmount,
    paymentMethod: order.paymentDetails?.method || 'RAZORPAY',
    paymentStatus: order.paymentStatus,
    orderStatus: order.status,
    paymentBreakdown: order.paymentBreakdown,
    amountDueNow,
    amountPaise: Math.round(amountDueNow * 100),
    amountDueNowPaise: Math.round(amountDueNow * 100),
    currency: 'INR',
    razorpayKeyId: amountDueNow > 0 ? String(process.env.RAZORPAY_KEY_ID || '').trim() : '',
    razorpayOrderId: order.paymentDetails?.razorpayOrderId || '',
    customerPrefill: {
      name: order.customerInfo.name,
      email: order.customerInfo.email,
      contact: order.customerInfo.phone
    }
  };
}

function normalizeCheckout(customerInfo, rawItems, paymentMethod) {
  const cleanCustomer = {
    name: customerInfo.name.trim(),
    email: customerInfo.email.trim().toLowerCase(),
    phone: customerInfo.phone.trim(),
    address: {
      street: customerInfo.address.street.trim(),
      city: customerInfo.address.city.trim(),
      state: customerInfo.address.state.trim(),
      pincode: customerInfo.address.pincode.trim(),
      country: String(customerInfo.address.country || 'India').trim()
    }
  };
  const merged = new Map();
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw Object.assign(new Error('A cart item is invalid'), { status: 400 });
    }
    const productId = String(raw.productId || raw.id || '').trim();
    const size = String(raw.size || '').trim();
    const color = String(raw.color || '').trim();
    const quantity = Number(raw.quantity);
    if (!productId || !size || !Number.isInteger(quantity) || quantity < 1 || quantity > 20 || color.length > 60) {
      throw Object.assign(new Error('A cart item has invalid product, size, colour or quantity'), { status: 400 });
    }
    const key = JSON.stringify([productId, size, color]);
    const combined = (merged.get(key)?.quantity || 0) + quantity;
    if (combined > 20) throw Object.assign(new Error('The quantity for one product variant cannot exceed 20'), { status: 400 });
    merged.set(key, { productId, size, color, quantity: combined });
  }
  const cleanItems = [...merged.values()].sort((a, b) =>
    `${a.productId}|${a.size}|${a.color}`.localeCompare(`${b.productId}|${b.size}|${b.color}`)
  );
  const requestHash = crypto.createHash('sha256').update(JSON.stringify({ customer: cleanCustomer, items: cleanItems, paymentMethod })).digest('hex');
  return { customerInfo: cleanCustomer, items: cleanItems, requestHash };
}

async function ensureGatewayOrder(order) {
  const onlineAmountDuePaise = Math.round(Number(order.paymentBreakdown?.onlineAmountDue || 0) * 100);
  if (onlineAmountDuePaise <= 0) return order;
  if (order.paymentDetails?.razorpayOrderId && order.paymentDetails?.gatewayOrderCreationStatus === 'CREATED') return order;
  if (['CREATING', 'UNKNOWN'].includes(order.paymentDetails?.gatewayOrderCreationStatus)) {
    throw Object.assign(new Error(`Payment session for order ${order.orderId} is awaiting reconciliation. Do not create another order.`), { status: 409, orderId: order.orderId });
  }
  // Validate configuration before claiming creation; missing credentials are a known
  // failure and must not strand the order in CREATING/UNKNOWN.
  const { client } = getRazorpay();
  const claim = await Order.findOneAndUpdate(
    { _id: order._id, 'paymentDetails.gatewayOrderCreationStatus': 'NOT_STARTED' },
    { $set: { 'paymentDetails.gatewayOrderCreationStatus': 'CREATING', 'paymentDetails.gatewayOrderCreationStartedAt': new Date() } },
    { new: true }
  );
  if (!claim) {
    throw Object.assign(new Error(`Payment session for order ${order.orderId} is already being created. Refresh this page shortly.`), { status: 409, orderId: order.orderId });
  }
  try {
    const gatewayOrder = await client.orders.create({
      amount: onlineAmountDuePaise,
      currency: 'INR',
      receipt: order.orderId,
      notes: { ironsoleOrderId: order.orderId, purpose: order.paymentDetails.method === 'COD' ? 'shipping_fee' : 'full_order' }
    });
    const updated = await Order.findOneAndUpdate(
      { _id: order._id, 'paymentDetails.gatewayOrderCreationStatus': 'CREATING' },
      { $set: { 'paymentDetails.razorpayOrderId': gatewayOrder.id, 'paymentDetails.gatewayOrderCreationStatus': 'CREATED' } },
      { new: true }
    );
    if (!updated) throw new Error('Razorpay order was created but its reference could not be saved. Store reconciliation is required.');
    return updated;
  } catch (gatewayError) {
    const providerStatus = Number(gatewayError.statusCode || gatewayError.status || gatewayError.error?.statusCode || 0);
    const definitelyRejected = providerStatus >= 400 && providerStatus < 500 && ![408, 409, 429].includes(providerStatus);
    const nextCreationState = definitelyRejected ? 'NOT_STARTED' : 'UNKNOWN';
    await Order.updateOne(
      { _id: order._id, 'paymentDetails.gatewayOrderCreationStatus': 'CREATING' },
      { $set: {
        'paymentDetails.gatewayOrderCreationStatus': nextCreationState,
        'paymentDetails.lastFailureAt': new Date(),
        'paymentDetails.lastFailureCode': String(providerStatus || '').slice(0, 100),
        'paymentDetails.lastFailureDescription': String(gatewayError.message || 'Gateway order creation could not be confirmed').slice(0, 500)
      } }
    ).catch(() => {});
    const message = definitelyRejected
      ? `Razorpay rejected payment-session creation for order ${order.orderId}. Correct the provider configuration and retry this same checkout.`
      : `Order ${order.orderId} was saved, but the payment-session result is uncertain. Do not place the order again; reconcile it with the store.`;
    throw Object.assign(new Error(message), { status: 502, orderId: order.orderId });
  }
}

async function recordCapturedPayment({ razorpayOrderId, paymentId, amount, currency, source }) {
  const order = await Order.findOne({ 'paymentDetails.razorpayOrderId': razorpayOrderId });
  if (!order) throw Object.assign(new Error('IronSole order for this Razorpay payment was not found'), { status: 404 });

  const expectedAmount = Math.round(Number(order.paymentBreakdown?.onlineAmountDue ?? order.totalAmount) * 100);
  if (Number(amount) !== expectedAmount || String(currency).toUpperCase() !== 'INR') {
    throw Object.assign(new Error('Captured payment amount or currency does not match the IronSole amount due online'), { status: 409 });
  }

  if (order.paymentStatus === 'PAID' || order.paymentStatus === 'PARTIALLY_PAID') {
    if (order.paymentDetails.razorpayPaymentId === paymentId) return order;
    throw Object.assign(new Error('A different payment is already recorded for this IronSole order'), { status: 409 });
  }
  if (['REFUND_PENDING', 'REFUNDED'].includes(order.paymentStatus)) {
    throw Object.assign(new Error('This IronSole order is being refunded or has been refunded'), { status: 409 });
  }

  const now = new Date();
  const lateCapture = !order.inventoryReserved || order.status === 'CANCELLED';
  const existingHold = Boolean(order.fulfilmentHold);
  const keepOnHold = existingHold || lateCapture;
  const holdReason = existingHold
    ? (order.fulfilmentHoldReason || 'This order has an existing manual fulfilment hold and must be reviewed before dispatch.')
    : (lateCapture ? 'Payment was captured after the stock reservation was released or the order was cancelled. Reconcile stock or issue a refund before fulfilment.' : '');
  const isCodBalanceDue = order.paymentDetails.method === 'COD' && Number(order.paymentBreakdown?.codAmountDue || 0) > 0;
  const nextPaymentStatus = isCodBalanceDue ? 'PARTIALLY_PAID' : 'PAID';
  const nextOrderStatus = order.status === 'CANCELLED' ? 'CANCELLED' : (isCodBalanceDue ? 'CONFIRMED' : 'PAID');
  const updated = await Order.findOneAndUpdate(
    {
      $and: [
        {
          _id: order._id,
          status: order.status,
          paymentStatus: 'PENDING',
          'paymentDetails.gateway': 'RAZORPAY',
          'paymentDetails.razorpayOrderId': razorpayOrderId
        },
        // Optimistic state guards prevent a concurrent cancellation/hold from being overwritten.
        { $or: [{ inventoryReserved: order.inventoryReserved }, { inventoryReserved: { $exists: false } }] },
        { $or: [{ fulfilmentHold: order.fulfilmentHold }, { fulfilmentHold: { $exists: false } }] },
        { $or: [{ fulfilmentHoldReason: order.fulfilmentHoldReason }, { fulfilmentHoldReason: { $exists: false } }] }
      ]
    },
    { $set: {
      paymentStatus: nextPaymentStatus,
      status: nextOrderStatus,
      'paymentBreakdown.onlineAmountPaid': moneyFromPaise(expectedAmount),
      'paymentDetails.razorpayPaymentId': paymentId,
      'paymentDetails.transactionId': paymentId,
      'paymentDetails.gatewayPaymentStatus': 'captured',
      'paymentDetails.paymentCapturedAt': now,
      'paymentDetails.verifiedAt': now,
      ...(source === 'checkout' ? { 'paymentDetails.checkoutSignatureVerifiedAt': now } : {}),
      fulfilmentHold: keepOnHold,
      fulfilmentHoldReason: holdReason
    } },
    { new: true }
  );
  if (updated) {
    sendOrderNotice(updated, {
      subject: `Payment received — IronSole order ${updated.orderId}`,
      heading: isCodBalanceDue ? 'Shipping payment received' : 'Payment confirmed',
      message: isCodBalanceDue
        ? `Your shipping fee is paid. ${updated.paymentBreakdown.codAmountDue.toLocaleString('en-IN', { style: 'currency', currency: 'INR' })} remains payable at delivery.`
        : 'We have received your payment. Your IronSole order is confirmed and will be prepared for dispatch.',
      tag: isCodBalanceDue ? 'cod-shipping-paid' : 'payment-confirmed'
    }).catch(error => console.error('Payment confirmation email failed:', error.message));
    return updated;
  }

  // Checkout callback and webhook can race; identical captured payment is still success.
  const latest = await Order.findById(order._id);
  if (latest && ['PAID', 'PARTIALLY_PAID'].includes(latest.paymentStatus) && latest.paymentDetails.razorpayPaymentId === paymentId) return latest;
  throw Object.assign(new Error('The order payment state changed. Refresh the order status.'), { status: 409 });
}

router.post('/cancel/:orderId', requireCustomer, async (req, res, next) => {
  let session;
  try {
    session = await mongoose.startSession();
    let cancelled = null;
    await session.withTransaction(async () => {
      const order = await Order.findOne({
        orderId: req.params.orderId,
        'customerInfo.email': String(req.customer.sub).toLowerCase()
      }).session(session);
      if (!order) throw Object.assign(new Error('Order not found'), { status: 404 });
      if (!['PENDING_PAYMENT', 'CONFIRMED'].includes(order.status) || !['PENDING', 'COD_PENDING'].includes(order.paymentStatus)) {
        throw Object.assign(new Error('This order can no longer be cancelled from checkout. Contact the store for help.'), { status: 409 });
      }
      if (order.fulfilmentHold) {
        throw Object.assign(new Error('This order is on a payment or inventory hold. Contact the store before cancelling.'), { status: 409 });
      }
      if (['CREATING', 'UNKNOWN'].includes(order.paymentDetails?.gatewayOrderCreationStatus) && !order.paymentDetails?.razorpayOrderId) {
        throw Object.assign(new Error('The Razorpay order-creation result is uncertain. The store must reconcile the payment session before this order can be cancelled.'), { status: 409 });
      }
      if (Number(order.paymentBreakdown?.onlineAmountPaid || 0) > 0 || order.paymentStatus === 'PARTIALLY_PAID' || order.paymentStatus === 'PAID') {
        throw Object.assign(new Error('This order has received an online payment. The store must process a provider refund before cancellation.'), { status: 409 });
      }
      cancelled = await Order.findOneAndUpdate(
        {
          _id: order._id,
          status: order.status,
          paymentStatus: order.paymentStatus,
          fulfilmentHold: false,
          'paymentDetails.gatewayOrderCreationStatus': order.paymentDetails?.gatewayOrderCreationStatus,
          'paymentBreakdown.onlineAmountPaid': { $in: [0, null] }
        },
        { $set: { status: 'CANCELLED', deliveryTokenHash: '', deliveryTokenExpiresAt: null, updatedAt: new Date() } },
        { new: true, session }
      );
      if (!cancelled) throw Object.assign(new Error('The payment or order state changed while cancelling. Refresh and check the order status.'), { status: 409 });
      await releaseOrderInventoryInSession(order._id, session);
    }, { readPreference: 'primary', writeConcern: { w: 'majority' }, readConcern: { level: 'snapshot' } });

    sendOrderNotice(cancelled, {
      subject: `Order cancelled — IronSole order ${cancelled.orderId}`,
      heading: 'Order cancelled',
      message: 'Your unpaid order has been cancelled and its reserved stock has been released.',
      tag: 'order-cancelled'
    }).catch(error => console.error('Cancellation email failed:', error.message));
    res.json({ success: true, message: 'Unpaid order cancelled and reserved stock released.', data: { orderId: cancelled.orderId, status: cancelled.status } });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, message: error.message });
    next(error);
  } finally {
    if (session) await session.endSession();
  }
});

router.post('/create-order', requireCustomer, async (req, res, next) => {
  try {
    const { customerInfo, items } = req.body || {};
    const checkoutKey = String(req.get('Idempotency-Key') || req.body?.checkoutKey || '').trim();
    const method = String(req.body?.paymentMethod || 'RAZORPAY').toUpperCase();
    if (!['RAZORPAY', 'COD'].includes(method)) {
      return res.status(400).json({ success: false, message: 'Choose Razorpay or Cash on Delivery.' });
    }
    if (!/^[A-Za-z0-9_-]{16,100}$/.test(checkoutKey)) {
      return res.status(400).json({ success: false, message: 'A valid checkout idempotency key is required. Refresh checkout and try again.' });
    }
    if (!customerInfo || !validText(customerInfo.name, 100) || !validText(customerInfo.email, 180) ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerInfo.email) ||
        !validText(customerInfo.phone, 30) || !customerInfo.address ||
        !validText(customerInfo.address.street, 180) || !validText(customerInfo.address.city, 100) ||
        !validText(customerInfo.address.state, 100) || !validText(customerInfo.address.pincode, 20)) {
      return res.status(400).json({ success: false, message: 'Please provide complete and valid customer and delivery information' });
    }
    if (String(customerInfo.email).trim().toLowerCase() !== String(req.customer.sub).toLowerCase()) {
      return res.status(403).json({ success: false, message: 'The checkout email must match the email address verified at sign-in.' });
    }
    if (!Array.isArray(items) || items.length < 1 || items.length > 30) {
      return res.status(400).json({ success: false, message: 'Your cart is empty or has too many line items' });
    }

    const normalized = normalizeCheckout(customerInfo, items, method);
    const email = normalized.customerInfo.email;
    const existing = await Order.findOne({ 'customerInfo.email': email, checkoutKey });
    if (existing) {
      if (existing.checkoutRequestHash !== normalized.requestHash) {
        return res.status(409).json({ success: false, message: 'This checkout key is already linked to different cart or payment details. Return to checkout to start a new session.' });
      }
      if (existing.status === 'CANCELLED' || existing.paymentStatus === 'REFUNDED') {
        return res.status(409).json({ success: false, message: 'This checkout was cancelled. Return to your cart to start a new order.' });
      }
      if (['CREATING', 'UNKNOWN'].includes(existing.paymentDetails.gatewayOrderCreationStatus)) {
        return res.status(409).json({ success: false, orderId: existing.orderId, message: `The payment session for order ${existing.orderId} is being reconciled. Do not submit another order; contact the store with this order ID.` });
      }
      if (existing.paymentDetails.gatewayOrderCreationStatus === 'NOT_STARTED') {
        const resumed = await ensureGatewayOrder(existing);
        return res.json({ success: true, reused: true, data: checkoutResponse(resumed) });
      }
      return res.json({ success: true, reused: true, data: checkoutResponse(existing) });
    }

    const orderId = UPIGenerator.generateOrderId();
    const mongoId = new mongoose.Types.ObjectId();
    let orderPayload = null;

    // Inventory deduction and pending order creation are one atomic database transaction.
    // The external Razorpay API call is deliberately outside this transaction.
    await mongoose.connection.transaction(async session => {
      let subtotalPaise = 0;
      const cleanItems = [];
      for (const item of normalized.items) {
        const product = await Inventory.findOne({ productId: item.productId, active: true }).session(session).lean();
        if (!product) throw Object.assign(new Error(`Product ${item.productId} is unavailable`), { status: 409 });
        const variant = (product.variants || []).find(v => String(v.size) === item.size && String(v.color) === item.color);
        if (!variant) throw Object.assign(new Error(`${product.name}: selected size or colour is unavailable`), { status: 409 });

        const updated = await Inventory.findOneAndUpdate(
          { productId: item.productId, active: true, variants: { $elemMatch: { size: item.size, color: item.color, stock: { $gte: item.quantity } } } },
          { $inc: { 'variants.$.stock': -item.quantity }, $set: { updatedAt: new Date() } },
          { new: true, session }
        );
        if (!updated) throw Object.assign(new Error(`Not enough stock for ${product.name}, size ${item.size} (${item.color}). Please update your cart.`), { status: 409 });

        const pricePaise = Math.round(Number(product.price) * 100);
        if (!Number.isSafeInteger(pricePaise) || pricePaise < 0) throw Object.assign(new Error(`${product.name} has an invalid price configuration`), { status: 500 });
        subtotalPaise += pricePaise * item.quantity;
        cleanItems.push({
          productId: item.productId,
          name: product.name,
          price: moneyFromPaise(pricePaise),
          quantity: item.quantity,
          size: item.size,
          color: item.color,
          image: product.image || ''
        });
      }

      const shippingPaise = subtotalPaise > 200000 ? 0 : 9900;
      const taxPaise = Math.round(subtotalPaise * 0.18);
      const totalPaise = subtotalPaise + shippingPaise + taxPaise;
      const onlineDuePaise = method === 'COD' ? shippingPaise : totalPaise;
      const codDuePaise = method === 'COD' ? subtotalPaise + taxPaise : 0;
      if (!Number.isSafeInteger(totalPaise) || totalPaise < 100) {
        throw Object.assign(new Error('The order total is below the minimum supported amount'), { status: 400 });
      }

      orderPayload = {
        _id: mongoId,
        orderId,
        checkoutKey,
        checkoutRequestHash: normalized.requestHash,
        customerInfo: normalized.customerInfo,
        items: cleanItems,
        subtotal: moneyFromPaise(subtotalPaise),
        shippingAmount: moneyFromPaise(shippingPaise),
        taxAmount: moneyFromPaise(taxPaise),
        totalAmount: moneyFromPaise(totalPaise),
        paymentBreakdown: {
          onlineAmountDue: moneyFromPaise(onlineDuePaise),
          onlineAmountPaid: 0,
          codAmountDue: moneyFromPaise(codDuePaise),
          codAmountCollected: 0
        },
        paymentDetails: {
          method,
          gateway: onlineDuePaise > 0 ? 'RAZORPAY' : 'MANUAL',
          gatewayOrderCreationStatus: onlineDuePaise > 0 ? 'NOT_STARTED' : 'NOT_REQUIRED'
        },
        status: method === 'COD' && onlineDuePaise === 0 ? 'CONFIRMED' : 'PENDING_PAYMENT',
        paymentStatus: method === 'COD' && onlineDuePaise === 0 ? 'COD_PENDING' : 'PENDING',
        inventoryReserved: true
      };
      await Order.create([orderPayload], { session });
    }, { readPreference: 'primary', writeConcern: { w: 'majority' }, readConcern: { level: 'snapshot' } });

    let order = await Order.findById(mongoId);
    if (!order) throw new Error('Order transaction completed but the new order could not be reloaded');
    if (Number(order.paymentBreakdown?.onlineAmountDue || 0) > 0) {
      order = await ensureGatewayOrder(order);
    }

    if (order.paymentDetails.method === 'COD' && order.status === 'CONFIRMED') {
      sendOrderNotice(order, {
        subject: `Order confirmed — IronSole order ${order.orderId}`,
        heading: 'Cash on Delivery order confirmed',
        message: 'Your order is confirmed. The full amount is due to the delivery agent when your parcel arrives.',
        tag: 'cod-order-confirmed'
      }).catch(error => console.error('COD order email failed:', error.message));
    }

    return res.status(201).json({ success: true, data: checkoutResponse(order) });
  } catch (error) {
    if (error.code === 11000) {
      try {
        const existing = await Order.findOne({ 'customerInfo.email': String(req.body?.customerInfo?.email || '').trim().toLowerCase(), checkoutKey: String(req.get('Idempotency-Key') || req.body?.checkoutKey || '').trim() });
        if (existing && existing.checkoutRequestHash === normalizeCheckout(req.body.customerInfo, req.body.items, String(req.body.paymentMethod || 'RAZORPAY').toUpperCase()).requestHash) {
          if (existing.status === 'CANCELLED' || existing.paymentStatus === 'REFUNDED') {
            return res.status(409).json({ success: false, message: 'This checkout was cancelled. Return to your cart to start a new order.' });
          }
          const creationState = existing.paymentDetails?.gatewayOrderCreationStatus;
          if (['CREATING', 'UNKNOWN'].includes(creationState)) {
            return res.status(409).json({ success: false, orderId: existing.orderId, message: `The payment session for order ${existing.orderId} is being reconciled. Do not submit another order.` });
          }
          const resumable = Number(existing.paymentBreakdown?.onlineAmountDue || 0) > 0 && creationState === 'NOT_STARTED'
            ? await ensureGatewayOrder(existing)
            : existing;
          return res.json({ success: true, reused: true, data: checkoutResponse(resumable) });
        }
      } catch (recoveryError) {
        if (recoveryError.status) {
          return res.status(recoveryError.status).json({ success: false, ...(recoveryError.orderId ? { orderId: recoveryError.orderId } : {}), message: recoveryError.message });
        }
      }
      return res.status(409).json({ success: false, message: 'This checkout has already been processed. Refresh the payment page to load its existing order.' });
    }
    if (error.status) return res.status(error.status).json({ success: false, ...(error.orderId ? { orderId: error.orderId } : {}), message: error.message });
    return next(error);
  }
});

router.post('/verify-checkout', requireCustomer, async (req, res, next) => {
  try {
    const { orderId, razorpay_order_id: razorpayOrderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body || {};
    if (![orderId, razorpayOrderId, paymentId, signature].every(value => typeof value === 'string' && value.length > 0)) {
      return res.status(400).json({ success: false, message: 'Missing Razorpay payment verification fields' });
    }

    const order = await Order.findOne({ orderId, 'paymentDetails.gateway': 'RAZORPAY' });
    if (!order || order.paymentDetails.razorpayOrderId !== razorpayOrderId) {
      return res.status(404).json({ success: false, message: 'Payment order does not match this IronSole order' });
    }
    if (String(order.customerInfo.email).toLowerCase() !== String(req.customer.sub).toLowerCase()) {
      return res.status(403).json({ success: false, message: 'You can only verify payments for your own account.' });
    }

    const { client, keySecret } = getRazorpay();
    const expected = crypto.createHmac('sha256', keySecret).update(`${razorpayOrderId}|${paymentId}`).digest('hex');
    if (!safeEqualHex(signature, expected)) {
      return res.status(400).json({ success: false, message: 'Razorpay Checkout signature verification failed' });
    }

    const payment = await client.payments.fetch(paymentId);
    const expectedAmount = Math.round(Number(order.paymentBreakdown?.onlineAmountDue ?? order.totalAmount) * 100);
    if (payment.order_id !== razorpayOrderId || Number(payment.amount) !== expectedAmount || payment.currency !== 'INR') {
      return res.status(409).json({ success: false, message: 'Payment details do not match the original IronSole amount due online' });
    }

    if (payment.status === 'captured') {
      const paidOrder = await recordCapturedPayment({ razorpayOrderId, paymentId, amount: payment.amount, currency: payment.currency, source: 'checkout' });
      return res.json({
        success: true,
        paymentStatus: paidOrder.paymentStatus,
        orderStatus: paidOrder.status,
        paymentBreakdown: paidOrder.paymentBreakdown,
        message: paidOrder.paymentStatus === 'PARTIALLY_PAID'
          ? 'Shipping payment verified. The remaining COD balance is payable at delivery.'
          : 'Payment verified successfully'
      });
    }

    return res.status(202).json({ success: true, paymentStatus: order.paymentStatus, orderStatus: order.status, message: 'Payment verification is pending capture. The order will update when Razorpay confirms capture.' });
  } catch (error) { next(error); }
});

router.get('/status/:orderId', requireCustomer, async (req, res, next) => {
  try {
    const order = await Order.findOne({ orderId: req.params.orderId }).select(
      'orderId customerInfo.email status paymentStatus totalAmount paymentBreakdown createdAt fulfilmentHold fulfilmentHoldReason paymentDetails.method paymentDetails.gateway paymentDetails.razorpayOrderId paymentDetails.razorpayPaymentId paymentDetails.gatewayOrderCreationStatus paymentDetails.gatewayPaymentStatus paymentDetails.lastFailureAt paymentDetails.lastFailureCode paymentDetails.lastFailureDescription paymentDetails.refundStatus'
    );
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (String(order.customerInfo.email).toLowerCase() !== String(req.customer.sub).toLowerCase()) {
      return res.status(403).json({ success: false, message: 'You can only view your own order status.' });
    }
    res.json({ success: true, data: order });
  } catch (error) { next(error); }
});

// Legacy manual UPI reference submission is intentionally disabled for new orders.
router.post('/submit-reference/:orderId', (req, res) => {
  res.status(410).json({ success: false, message: 'Manual UPI references are no longer accepted. Complete payment through the secure payment page.' });
});

module.exports = { router, recordCapturedPayment, checkoutResponse };
