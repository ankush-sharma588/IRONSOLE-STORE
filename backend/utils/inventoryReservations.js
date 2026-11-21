const mongoose = require('mongoose');
const Order = require('../models/Order');
const Inventory = require('../models/Inventory');

async function restoreItems(items, session) {
  for (const item of items) {
    const result = await Inventory.updateOne(
      { productId: item.productId, variants: { $elemMatch: { size: String(item.size), color: item.color } } },
      { $inc: { 'variants.$.stock': item.quantity }, $set: { updatedAt: new Date() } },
      { session }
    );
    if (!result.matchedCount) {
      throw new Error(`Could not restore reserved stock for ${item.productId}, size ${item.size}, colour ${item.color}`);
    }
  }
}

// This helper can be composed into a larger transaction (for example, refund finalization).
async function releaseOrderInventoryInSession(orderId, session) {
  const claimed = await Order.findOneAndUpdate(
    { _id: orderId, inventoryReserved: true, inventoryReleasedAt: null },
    { $set: { inventoryReserved: false, inventoryReleasedAt: new Date(), updatedAt: new Date() } },
    { new: true, session }
  );
  if (!claimed) return null;
  await restoreItems(claimed.items, session);
  return claimed;
}

async function releaseOrderInventory(order) {
  const session = await mongoose.startSession();
  let releasedOrder = null;
  try {
    await session.withTransaction(async () => {
      releasedOrder = await releaseOrderInventoryInSession(order._id, session);
    }, { readPreference: 'primary', writeConcern: { w: 'majority' }, readConcern: { level: 'snapshot' } });
    return releasedOrder;
  } finally {
    await session.endSession();
  }
}

module.exports = { releaseOrderInventory, releaseOrderInventoryInSession };
