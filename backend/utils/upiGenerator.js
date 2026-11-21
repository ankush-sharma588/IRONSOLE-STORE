const QRCode = require('qrcode');
const crypto = require('crypto');

class UPIGenerator {
  constructor() {
    this.merchantUPI = process.env.UPI_ID || '';
    this.merchantName = process.env.MERCHANT_NAME || 'IronSole';
    this.merchantCode = process.env.MERCHANT_CODE || '';
  }

  ensureConfigured() {
    if (!/^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/.test(this.merchantUPI)) {
      throw new Error('UPI_ID is missing or has an invalid format in backend environment variables');
    }
  }

  generateUPIString(amount, orderId, note = '') {
    this.ensureConfigured();
    const params = new URLSearchParams({
      pa: this.merchantUPI,
      pn: this.merchantName,
      am: Number(amount).toFixed(2),
      cu: 'INR',
      tn: note || `Payment for IronSole order ${orderId}`,
      tr: orderId
    });
    if (this.merchantCode) params.set('mc', this.merchantCode);
    return `upi://pay?${params.toString()}`;
  }

  async generateQRCode(value, width = 300) {
    return QRCode.toDataURL(value, {
      errorCorrectionLevel: 'M',
      type: 'image/png',
      margin: 2,
      width,
      color: { dark: '#111111', light: '#FFFFFF' }
    });
  }

  async generatePaymentQR(amount, orderId) {
    const upiString = this.generateUPIString(amount, orderId);
    const qrCode = await this.generateQRCode(upiString, 300);
    return { upiString, qrCode, merchantUPI: this.merchantUPI, merchantName: this.merchantName };
  }

  static generateOrderId() {
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    return `IronSole-${day}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  }

  static validateAmount(amount) {
    const value = Number(amount);
    return Number.isFinite(value) && value > 0 && value <= 1000000;
  }
}

module.exports = UPIGenerator;
