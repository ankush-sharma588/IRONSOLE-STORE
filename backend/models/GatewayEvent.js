const mongoose = require('mongoose');

const gatewayEventSchema = new mongoose.Schema({
  eventId: { type: String, required: true, unique: true, index: true },
  eventType: { type: String, required: true },
  paymentId: { type: String, default: '' },
  razorpayOrderId: { type: String, default: '' },
  refundId: { type: String, default: '' },
  status: { type: String, enum: ['RECEIVED', 'PROCESSING', 'FAILED', 'PROCESSED'], default: 'RECEIVED', index: true },
  attempts: { type: Number, default: 0 },
  processingUntil: { type: Date, default: null },
  lastError: { type: String, default: '' },
  // TTL starts only after a successfully processed event; failed inbox entries remain recoverable.
  processedAt: { type: Date, default: null }
}, { versionKey: false });

gatewayEventSchema.index({ processedAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 90 });

module.exports = mongoose.model('GatewayEvent', gatewayEventSchema);
