const mongoose = require('mongoose');

const variantSchema = new mongoose.Schema({
  size: { type: String, required: true },
  color: { type: String, required: true },
  stock: { type: Number, min: 0, default: 0 },
  sku: { type: String, default: '' }
}, { _id: false });

const inventorySchema = new mongoose.Schema({
  productId: { type: String, required: true, unique: true, index: true },
  name: { type: String, required: true, trim: true },
  category: { type: String, default: 'General' },
  description: { type: String, default: '' },
  price: { type: Number, required: true, min: 0 },
  image: { type: String, default: '' },
  variants: { type: [variantSchema], default: [] },
  active: { type: Boolean, default: true },
  updatedAt: { type: Date, default: Date.now }
});

inventorySchema.pre('save', function updateTimestamp(next) {
  this.updatedAt = new Date();
  next();
});

module.exports = mongoose.model('Inventory', inventorySchema);
