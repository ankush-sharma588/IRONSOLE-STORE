require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const fs = require('fs');
const path = require('path');

const connectDB = require('./config/database');
const Inventory = require('./models/Inventory');
const authRoutes = require('./routes/auth');
const orderRoutes = require('./routes/orders');
const inventoryRoutes = require('./routes/inventory');
const paymentRoutes = require('./routes/payment').router;
const webhookRoutes = require('./routes/webhooks');
const deliveryRoutes = require('./routes/delivery');
const accountRoutes = require('./routes/account');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));

const allowedOrigins = String(process.env.FRONTEND_URL || '')
  .split(',').map(value => value.trim()).filter(Boolean);
if (process.env.NODE_ENV !== 'production') {
  allowedOrigins.push('http://localhost:8080', 'http://127.0.0.1:8080', 'http://localhost:5500');
}
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error('Origin is not allowed by CORS'));
  },
  methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key']
}));
app.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));
app.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
// Razorpay signature verification requires the untouched request bytes. Mount this before express.json().
app.use('/api/webhooks', webhookRoutes);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

const otpSendLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: 'draft-7', legacyHeaders: false, message: { success: false, message: 'Too many code requests. Please try again later.' } });
const otpVerifyLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false, message: { success: false, message: 'Too many verification attempts. Please try again later.' } });
app.use('/api/auth/send-otp', otpSendLimiter);
app.use('/api/auth/verify-otp', otpVerifyLimiter);
app.use('/api/auth', authRoutes);
app.use('/api/payment', paymentRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/delivery', deliveryRoutes);
app.use('/api/account', accountRoutes);

app.get('/api/health', (req, res) => res.json({ success: true, status: 'ok', service: 'IronSole API', timestamp: new Date().toISOString() }));

app.use((req, res) => res.status(404).json({ success: false, message: 'API route not found' }));
app.use((error, req, res, next) => {
  const status = Number.isInteger(error.status) ? error.status : 500;
  if (status >= 500) console.error(error);
  res.status(status).json({
    success: false,
    message: status >= 500 ? 'Server error. Please try again.' : error.message
  });
});

async function seedInventory() {
  const file = path.join(__dirname, 'data', 'catalog.json');
  const catalog = JSON.parse(fs.readFileSync(file, 'utf8'));
  const operations = catalog.map(product => {
    const variants = [];
    for (const size of product.sizes || []) {
      for (const color of product.colors || ['Default']) {
        variants.push({
          size: String(size), color: String(color), stock: 0,
          sku: `SH-${product.productId}-${String(size).replace(/[^a-zA-Z0-9]/g, '')}-${String(color).replace(/[^a-zA-Z0-9]/g, '').slice(0, 8)}`
        });
      }
    }
    return {
      updateOne: {
        filter: { productId: product.productId },
        update: {
          $set: { name: product.name, category: product.category, description: product.description, price: product.price, image: product.image, active: true },
          $setOnInsert: { productId: product.productId, variants }
        },
        upsert: true
      }
    };
  });
  if (operations.length) await Inventory.bulkWrite(operations, { ordered: false });
  console.log(`Inventory catalog ready (${catalog.length} products; initial stock is 0 until configured in admin)`);
}

const PORT = Number(process.env.PORT) || 3000;
async function start() {
  await connectDB();
  await seedInventory();
  // Pending orders keep their stock reservation until an explicit verified cancellation/release.
  app.listen(PORT, () => console.log(`IronSole API listening on port ${PORT}`));
}

start().catch(error => {
  console.error('API startup failed:', error.message);
  process.exit(1);
});
