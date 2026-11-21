const mongoose = require('mongoose');

const orderItemSchema = new mongoose.Schema({
  productId: { type: String, required: true },
  name: { type: String, required: true },
  price: { type: Number, required: true, min: 0 },
  quantity: { type: Number, required: true, min: 1 },
  size: { type: String, required: true },
  color: { type: String, default: '' },
  image: { type: String, default: '' }
}, { _id: false });

const paymentBreakdownSchema = new mongoose.Schema({
  // Values are stored in INR. Razorpay requests use paise after conversion.
  onlineAmountDue: { type: Number, default: 0, min: 0 },
  onlineAmountPaid: { type: Number, default: 0, min: 0 },
  codAmountDue: { type: Number, default: 0, min: 0 },
  codAmountCollected: { type: Number, default: 0, min: 0 },
  codCollectionMethod: { type: String, enum: ['CASH', 'UPI', 'CARD', 'OTHER', ''], default: '' },
  codCollectionReference: { type: String, default: '' },
  codCollectedAt: { type: Date, default: null },
  codCollectedBy: { type: String, default: '' }
}, { _id: false });

const orderSchema = new mongoose.Schema({
  orderId: { type: String, required: true, unique: true, index: true },
  // A customer+checkout key makes a browser retry resolve to the same order.
  checkoutKey: { type: String, default: undefined },
  checkoutRequestHash: { type: String, default: '' },
  customerInfo: {
    name: { type: String, required: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    phone: { type: String, required: true },
    address: {
      street: { type: String, required: true },
      city: { type: String, required: true },
      state: { type: String, required: true },
      pincode: { type: String, required: true },
      country: { type: String, default: 'India' }
    }
  },
  items: { type: [orderItemSchema], required: true },
  subtotal: { type: Number, required: true, min: 0 },
  shippingAmount: { type: Number, default: 0, min: 0 },
  taxAmount: { type: Number, default: 0, min: 0 },
  totalAmount: { type: Number, required: true, min: 0 },
  paymentBreakdown: { type: paymentBreakdownSchema, default: () => ({}) },
  paymentDetails: {
    method: { type: String, enum: ['RAZORPAY', 'COD'], default: 'RAZORPAY' },
    transactionId: { type: String, default: '' },
    referenceSubmittedAt: { type: Date, default: null },
    upiId: { type: String, default: '' },
    qrCode: { type: String, default: '' },
    gateway: { type: String, enum: ['MANUAL', 'RAZORPAY'], default: 'MANUAL', index: true },
    razorpayOrderId: { type: String, default: '', index: true },
    razorpayPaymentId: { type: String, default: '' },
    gatewayOrderCreationStatus: { type: String, enum: ['NOT_REQUIRED', 'NOT_STARTED', 'CREATING', 'CREATED', 'UNKNOWN'], default: 'NOT_REQUIRED' },
    gatewayOrderCreationStartedAt: { type: Date, default: null },
    gatewayPaymentStatus: { type: String, default: '' },
    lastFailureAt: { type: Date, default: null },
    lastFailureCode: { type: String, default: '' },
    lastFailureDescription: { type: String, default: '' },
    checkoutSignatureVerifiedAt: { type: Date, default: null },
    paymentCapturedAt: { type: Date, default: null },
    verifiedAt: { type: Date, default: null },
    verifiedBy: { type: String, default: '' },
    refundStatus: { type: String, enum: ['NONE', 'REQUESTED', 'PROCESSING', 'PROCESSED', 'FAILED'], default: 'NONE', index: true },
    refundId: { type: String, default: '' },
    refundIdempotencyKey: { type: String, default: '' },
    refundAmount: { type: Number, default: 0, min: 0 },
    refundRequestedAt: { type: Date, default: null },
    refundProcessedAt: { type: Date, default: null },
    refundFailureReason: { type: String, default: '' },
    refundReason: { type: String, default: '' },
    refundPriorFulfilmentHold: { type: Boolean, default: false },
    refundPriorHoldReason: { type: String, default: '' },
    // Refunds started outside IronSole are recorded for reconciliation, never auto-finalized.
    externalRefundId: { type: String, default: '' },
    externalRefundAmount: { type: Number, default: 0, min: 0 },
    externalRefundDetectedAt: { type: Date, default: null }
  },
  paymentStatus: { type: String, enum: ['PENDING', 'COD_PENDING', 'PARTIALLY_PAID', 'PAID', 'FAILED', 'REFUND_PENDING', 'REFUNDED'], default: 'PENDING', index: true },
  status: {
    type: String,
    enum: ['PENDING_PAYMENT', 'CONFIRMED', 'PAID', 'PROCESSING', 'PACKED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED', 'REFUNDED'],
    default: 'PENDING_PAYMENT', index: true
  },
  inventoryReserved: { type: Boolean, default: true },
  inventoryReleasedAt: { type: Date, default: null },
  // Late payment after cancellation or stock release must be reconciled before fulfilment.
  fulfilmentHold: { type: Boolean, default: false, index: true },
  fulfilmentHoldReason: { type: String, default: '' },
  deliveryTokenHash: { type: String, default: '' },
  deliveryTokenExpiresAt: { type: Date, default: null },
  deliveryTokenUsedAt: { type: Date, default: null },
  deliveredAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now, index: true },
  updatedAt: { type: Date, default: Date.now }
});

orderSchema.index(
  { 'customerInfo.email': 1, checkoutKey: 1 },
  { unique: true, partialFilterExpression: { checkoutKey: { $type: 'string' } } }
);

orderSchema.pre('save', function updateTimestamp(next) {
  this.updatedAt = new Date();
  next();
});

module.exports = mongoose.model('Order', orderSchema);
