const express = require('express');
const Inventory = require('../models/Inventory');
const { requireAdmin } = require('../middleware/requireAdmin');

const router = express.Router();
router.use(requireAdmin);

router.get('/', async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    const filter = q ? { $or: [
      { name: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } },
      { productId: q }
    ] } : {};
    const products = await Inventory.find(filter).sort({ name: 1 }).lean();
    const summary = products.reduce((acc, product) => {
      for (const variant of product.variants) {
        acc.totalUnits += variant.stock;
        if (variant.stock <= 5) acc.lowStockVariants += 1;
      }
      return acc;
    }, { products: products.length, totalUnits: 0, lowStockVariants: 0 });
    res.json({ success: true, data: products, summary });
  } catch (error) { next(error); }
});

router.patch('/:productId/stock', async (req, res, next) => {
  try {
    const size = String(req.body.size || '').trim();
    const color = String(req.body.color || '').trim();
    const stock = Number(req.body.stock);
    if (!size || !color || !Number.isInteger(stock) || stock < 0 || stock > 100000) {
      return res.status(400).json({ success: false, message: 'Provide a valid size, color and stock quantity (0–100000)' });
    }
    const product = await Inventory.findOneAndUpdate(
      { productId: req.params.productId, variants: { $elemMatch: { size, color } } },
      { $set: { 'variants.$.stock': stock, updatedAt: new Date() } },
      { new: true, runValidators: true }
    );
    if (!product) return res.status(404).json({ success: false, message: 'Product variant not found' });
    res.json({ success: true, message: 'Stock updated', data: product });
  } catch (error) { next(error); }
});

module.exports = router;
