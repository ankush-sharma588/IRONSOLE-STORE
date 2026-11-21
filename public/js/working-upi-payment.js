class WorkingUPIPayment {
  constructor() {
    this.savedCheckout = this.readJSON('ironSoleCurrentOrder', null);
    this.cart = this.readJSON('ironSoleCart', []);
    if ((!Array.isArray(this.cart) || !this.cart.length) && this.savedCheckout?.data?.items?.length) {
      this.cart = this.savedCheckout.data.items;
    }
    this.customer = this.readJSON('ironSoleOrderData', null);
    this.paymentMethod = String(this.customer?.paymentMethod || localStorage.getItem('ironSolePaymentMethod') || this.savedCheckout?.paymentMethod || 'RAZORPAY').toUpperCase();
    this.currentOrder = null;
    this.paymentStatus = 'PENDING';
    this.orderStatus = 'PENDING_PAYMENT';
    this.statusPoll = null;
    this.init();
  }

  readJSON(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
    catch { return fallback; }
  }

  async init() {
    this.preparePaymentUI();
    this.renderCartSummary();
    if (!this.cart.length || !this.customer) {
      this.setStatus('Your checkout details are missing. Return to checkout and try again.', 'error');
      return;
    }
    try {
      const token = localStorage.getItem('sheoCustomerToken') || '';
      if (!token) throw new Error('Your email session is missing. Return to checkout and sign in again.');
      const authResponse = await fetch(window.sheoApiUrl('/auth/me'), { headers: { Authorization: `Bearer ${token}` } });
      const authResult = await authResponse.json().catch(() => ({}));
      if (!authResponse.ok || authResult.role !== 'customer' || String(authResult.email).toLowerCase() !== String(this.customer.email).toLowerCase()) {
        throw new Error('Your email session has expired or does not match this checkout. Return to checkout and sign in again.');
      }
      await this.createOrRestoreOrder();
      const amountDueNowPaise = Number(this.currentOrder.amountDueNowPaise ?? this.currentOrder.amountPaise ?? 0);
      if (amountDueNowPaise > 0 && typeof window.Razorpay !== 'function') {
        throw new Error('Razorpay Checkout could not be loaded. Check your connection and reload this page.');
      }
      this.showOrderPayment();
      if (this.paymentStatus === 'PENDING' && this.orderStatus === 'PENDING_PAYMENT') this.startStatusPolling();
      if (this.paymentMethod === 'COD' && amountDueNowPaise === 0) this.clearCartAfterOrder();
    } catch (error) {
      this.setStatus(error.message || 'Could not connect to the payment service. Please try again later.', 'error');
    }
  }

  preparePaymentUI() {
    document.querySelectorAll('.payment-method[data-method="card"], .payment-method[data-method="wallet"]').forEach(el => el.style.display = 'none');
    const upiTab = document.querySelector('.payment-method[data-method="upi"]');
    if (upiTab) upiTab.classList.add('active');
    const cardForm = document.getElementById('card-form');
    const walletForm = document.getElementById('wallet-form');
    if (cardForm) cardForm.style.display = 'none';
    if (walletForm) walletForm.style.display = 'none';
    const upiForm = document.getElementById('upi-form');
    if (upiForm) upiForm.classList.add('active');
  }

  async createOrRestoreOrder() {
    const cartKey = JSON.stringify(this.cart.map(item => ({
      productId: String(item.productId || item.id || ''),
      size: String(item.size || ''),
      color: String(item.color || ''),
      quantity: Number(item.quantity || 1)
    })).sort((a, b) => `${a.productId}|${a.size}|${a.color}`.localeCompare(`${b.productId}|${b.size}|${b.color}`)));
    const saved = this.readJSON('ironSoleCurrentOrder', null);

    if (saved && saved.cartKey === cartKey && saved.data?.orderId) {
      if (saved.paymentMethod && saved.paymentMethod !== this.paymentMethod) {
        throw new Error('A checkout already exists for this cart with a different payment method. Continue that checkout or cancel it with the store before starting another.');
      }
      try {
        const response = await fetch(window.sheoApiUrl(`/payment/status/${encodeURIComponent(saved.data.orderId)}`), {
          headers: { Authorization: `Bearer ${localStorage.getItem('sheoCustomerToken') || ''}` },
          cache: 'no-store'
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok && response.status !== 404) throw new Error('Saved order status is temporarily unavailable');
        if (response.ok && result.success) {
          const state = result.data;
          if (['CANCELLED', 'REFUNDED'].includes(state.status) || state.paymentStatus === 'REFUNDED') {
            localStorage.removeItem('ironSoleCurrentOrder');
            localStorage.removeItem('ironSoleCheckoutIdentity');
            throw new Error('This checkout is cancelled or refunded. Return to your cart to start a new order.');
          }
          this.currentOrder = { ...saved.data, paymentBreakdown: state.paymentBreakdown || saved.data.paymentBreakdown };
          this.paymentStatus = state.paymentStatus;
          this.orderStatus = state.status;
          this.currentOrder.amountDueNowPaise = Math.max(0, Math.round((Number(state.paymentBreakdown?.onlineAmountDue || 0) - Number(state.paymentBreakdown?.onlineAmountPaid || 0)) * 100));
          this.currentOrder.amountDueNow = this.currentOrder.amountDueNowPaise / 100;
          if (this.currentOrder.amountDueNowPaise > 0 && state.paymentDetails?.razorpayOrderId) {
            this.currentOrder.razorpayOrderId = state.paymentDetails.razorpayOrderId;
          }
          return;
        }
      } catch (error) {
        if (/cancelled or refunded/.test(error.message)) throw error;
        // Keep the existing order on transient API wake-up errors; never create a second reservation.
        this.currentOrder = saved.data;
        this.paymentStatus = saved.data.paymentStatus || 'PENDING';
        this.orderStatus = saved.data.orderStatus || 'PENDING_PAYMENT';
        return;
      }
      this.currentOrder = saved.data;
      this.paymentStatus = saved.data.paymentStatus || 'PENDING';
      this.orderStatus = saved.data.orderStatus || 'PENDING_PAYMENT';
      return;
    }

    const customerInfo = {
      name: `${this.customer.firstName || ''} ${this.customer.lastName || ''}`.trim(),
      email: this.customer.email,
      phone: this.customer.phone,
      address: {
        street: this.customer.address,
        city: this.customer.city,
        state: this.customer.state,
        pincode: this.customer.zipCode,
        country: this.customer.country || 'India'
      }
    };
    const items = this.cart.map(item => ({
      productId: String(item.productId || item.product_id || item.id || ''),
      size: String(item.size || ''),
      color: String(item.color || ''),
      quantity: Number(item.quantity || 1)
    }));
    const token = localStorage.getItem('sheoCustomerToken') || '';
    if (!token) throw new Error('Please verify your email before starting checkout.');

    const identityFingerprint = `${String(this.customer.email).toLowerCase()}|${cartKey}`;
    let identity = this.readJSON('ironSoleCheckoutIdentity', null);
    if (!identity || identity.fingerprint !== identityFingerprint || !identity.key) {
      const key = window.crypto?.randomUUID
        ? window.crypto.randomUUID().replaceAll('-', '')
        : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
      identity = { fingerprint: identityFingerprint, key };
      localStorage.setItem('ironSoleCheckoutIdentity', JSON.stringify(identity));
    }

    const response = await fetch(window.sheoApiUrl('/payment/create-order'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': identity.key
      },
      body: JSON.stringify({ customerInfo, items, checkoutKey: identity.key, paymentMethod: this.paymentMethod })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) throw new Error(result.message || 'Unable to create your IronSole order');
    this.currentOrder = result.data;
    this.paymentStatus = result.data.paymentStatus || 'PENDING';
    this.orderStatus = result.data.orderStatus || 'PENDING_PAYMENT';
    localStorage.setItem('ironSoleCurrentOrder', JSON.stringify({ cartKey, paymentMethod: this.paymentMethod, checkoutKey: identity.key, data: result.data }));
  }

  renderCartSummary() {
    const container = document.getElementById('payment-items');
    if (!container) return;
    container.innerHTML = this.cart.map(item => `
      <div class="summary-item">
        <img src="${this.escapeHTML(item.image || '')}" alt="${this.escapeHTML(item.name || 'Product')}" class="item-image">
        <div class="item-details"><div class="item-name">${this.escapeHTML(item.name || 'Product')}</div>
        <div class="item-options">Size: ${this.escapeHTML(item.size || '-')} · Qty: ${Number(item.quantity || 1)}</div></div>
      </div>`).join('');
  }

  showOrderPayment() {
    const order = this.currentOrder;
    if (!order) return;
    this.updateTotals(order);
    const title = document.querySelector('.payment-form h3');
    const container = document.getElementById('qr-code-container');
    const payButton = document.getElementById('pay-now-button');
    const cancelButton = document.getElementById('cancel-order-button');
    const orderLine = document.getElementById('payment-order-line');
    const amount = document.getElementById('qr-amount');
    const upiForm = document.getElementById('upi-form');
    const codPanel = document.getElementById('cod-payment-panel');
    const isCod = order.paymentMethod === 'COD' || this.paymentMethod === 'COD';
    const breakdown = order.paymentBreakdown || {};
    const codDue = Number(breakdown.codAmountDue || 0);
    const codCollected = Number(breakdown.codAmountCollected || 0);
    const amountDueNow = Number(order.amountDueNowPaise ?? order.amountPaise ?? 0) / 100;
    const fullyPaid = this.paymentStatus === 'PAID';
    const canCancelUnpaid = ['PENDING', 'COD_PENDING'].includes(this.paymentStatus) &&
      ['PENDING_PAYMENT', 'CONFIRMED'].includes(this.orderStatus) && Number(breakdown.onlineAmountPaid || 0) === 0;
    if (cancelButton) {
      cancelButton.style.display = canCancelUnpaid ? 'block' : 'none';
      cancelButton.disabled = false;
      cancelButton.onclick = () => this.cancelUnpaidOrder();
    }

    if (orderLine) orderLine.textContent = `IronSole order ${order.orderId}`;
    if (amount) amount.textContent = `₹${amountDueNow.toLocaleString('en-IN')}`;

    if (this.orderStatus === 'CANCELLED' || ['REFUNDED', 'REFUND_PENDING'].includes(this.paymentStatus)) {
      if (payButton) payButton.style.display = 'none';
      if (cancelButton) cancelButton.style.display = 'none';
      if (upiForm) upiForm.style.display = 'none';
      if (codPanel) codPanel.style.display = 'none';
      if (container) container.innerHTML = '<div style="padding:24px;text-align:center;color:#7a2d2d"><i class="fas fa-info-circle" style="font-size:38px"></i><p>This order is cancelled or under refund review. Do not make another payment on this order.</p></div>';
      this.setStatus(this.paymentStatus === 'REFUNDED' ? 'This order has been refunded.' : this.paymentStatus === 'REFUND_PENDING' ? 'A refund is being reviewed. The store has paused fulfilment.' : 'This order has been cancelled. Contact the store if a payment was captured after cancellation.', 'error');
      return;
    }

    if (isCod) {
      if (title) title.textContent = 'Cash on Delivery';
      if (codPanel) codPanel.style.display = 'block';
      const codAmount = document.getElementById('cod-payment-amount');
      const codMessage = document.getElementById('cod-payment-message');
      if (codAmount) codAmount.textContent = `₹${Math.max(0, codDue - codCollected).toLocaleString('en-IN')}`;
      if (codMessage) {
        if (fullyPaid && codCollected >= codDue) codMessage.textContent = 'The delivery balance has been recorded as collected. Thank you!';
        else if (amountDueNow > 0) codMessage.textContent = `Pay the shipping fee of ₹${amountDueNow.toLocaleString('en-IN')} online now. The remaining ₹${codDue.toLocaleString('en-IN')} is due to the delivery agent.`;
        else codMessage.textContent = 'Your order is confirmed. Pay the full balance to the delivery agent when your parcel arrives.';
      }
      if (amountDueNow > 0 && this.paymentStatus === 'PENDING') {
        if (upiForm) upiForm.style.display = 'block';
        if (container) container.innerHTML = '<div style="padding:22px;text-align:center;color:#444"><i class="fas fa-lock" style="font-size:34px;color:#167647"></i><p>Secure online payment for shipping only</p><p style="font-size:13px;color:#777">The remaining product and tax amount stays payable on delivery.</p></div>';
        if (payButton) {
          payButton.style.display = 'block';
          payButton.disabled = false;
          payButton.textContent = `Pay shipping fee ₹${amountDueNow.toLocaleString('en-IN')} online`;
          payButton.onclick = () => this.openCheckout();
        }
        this.setStatus('Your stock is reserved. Complete the shipping payment to confirm dispatch processing.', 'pending');
      } else {
        if (upiForm) upiForm.style.display = 'none';
        if (payButton) payButton.style.display = 'none';
        this.setStatus(fullyPaid ? 'Your COD balance has been collected.' : 'COD order confirmed. Your balance is payable at delivery.', 'success');
      }
    } else {
      if (title) title.textContent = 'Pay securely with Razorpay';
      if (codPanel) codPanel.style.display = 'none';
      if (this.paymentStatus === 'PAID') {
        if (container) container.innerHTML = '<div style="padding:24px;text-align:center;color:#176b3a"><i class="fas fa-check-circle" style="font-size:40px"></i><p>Payment verified successfully.</p></div>';
        if (payButton) payButton.style.display = 'none';
        this.setStatus('Payment confirmed. Thank you for your order!', 'success');
      } else if (this.currentOrder.razorpayOrderId) {
        if (container) container.innerHTML = '<div style="padding:24px;text-align:center;color:#444"><i class="fas fa-lock" style="font-size:36px;color:#167647"></i><p>Razorpay secure checkout</p><p style="font-size:13px;color:#777">UPI, cards and other payment methods enabled for the merchant account will appear at checkout.</p></div>';
        if (payButton) {
          payButton.style.display = 'block';
          payButton.disabled = false;
          payButton.textContent = 'Pay securely with Razorpay';
          payButton.onclick = () => this.openCheckout();
        }
        this.setStatus('Your stock is reserved while this order is pending. Complete payment or contact the store if you need to cancel.', 'pending');
      }
    }
    const timer = document.getElementById('payment-timer');
    if (timer) timer.style.display = 'none';
  }

  openCheckout() {
    if (!this.currentOrder || ['PAID', 'PARTIALLY_PAID'].includes(this.paymentStatus) && this.paymentMethod === 'COD') return;
    const order = this.currentOrder;
    const button = document.getElementById('pay-now-button');
    const amount = Number(order.amountDueNowPaise ?? order.amountPaise ?? 0);
    if (!amount || !order.razorpayOrderId) {
      this.setStatus('There is no online amount due for this order.', 'success');
      return;
    }
    if (button) { button.disabled = true; button.textContent = 'Opening secure checkout…'; }
    const options = {
      key: order.razorpayKeyId,
      amount,
      currency: order.currency || 'INR',
      name: 'IronSole',
      description: this.paymentMethod === 'COD' ? `Shipping fee for IronSole order ${order.orderId}` : `Payment for IronSole order ${order.orderId}`,
      order_id: order.razorpayOrderId,
      prefill: order.customerPrefill || {},
      notes: { ironsoleOrderId: order.orderId },
      theme: { color: '#d97736' },
      handler: response => this.verifyCheckout(response),
      modal: {
        ondismiss: () => {
          if (button) { button.disabled = false; button.textContent = this.paymentMethod === 'COD' ? 'Try shipping payment again' : 'Try payment again'; }
          this.setStatus('Checkout closed. Your order is still awaiting payment.', 'pending');
        }
      }
    };
    try {
      const checkout = new window.Razorpay(options);
      checkout.on('payment.failed', response => {
        const detail = response?.error?.description || 'Payment attempt failed. You can try again.';
        this.setStatus(detail, 'error');
        if (button) { button.disabled = false; button.textContent = this.paymentMethod === 'COD' ? 'Try shipping payment again' : 'Try payment again'; }
      });
      checkout.open();
    } catch (error) {
      if (button) { button.disabled = false; button.textContent = 'Pay securely'; }
      this.setStatus(error.message || 'Could not open Razorpay Checkout.', 'error');
    }
  }

  async verifyCheckout(response) {
    const button = document.getElementById('pay-now-button');
    if (button) { button.disabled = true; button.textContent = 'Verifying payment…'; }
    this.setStatus('Payment submitted. Verifying directly with Razorpay…', 'pending');
    try {
      const token = localStorage.getItem('sheoCustomerToken') || '';
      const apiResponse = await fetch(window.sheoApiUrl('/payment/verify-checkout'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ orderId: this.currentOrder.orderId, ...response })
      });
      const result = await apiResponse.json().catch(() => ({}));
      if (!apiResponse.ok && apiResponse.status !== 202) throw new Error(result.message || 'Payment verification failed');
      if (['PAID', 'PARTIALLY_PAID'].includes(result.paymentStatus)) {
        this.paymentStatus = result.paymentStatus;
        this.orderStatus = result.orderStatus || (result.paymentStatus === 'PAID' ? 'PAID' : 'CONFIRMED');
        this.currentOrder.paymentStatus = this.paymentStatus;
        this.currentOrder.orderStatus = this.orderStatus;
        this.currentOrder.paymentBreakdown = result.paymentBreakdown || this.currentOrder.paymentBreakdown;
        this.currentOrder.amountDueNowPaise = 0;
        this.showOrderPayment();
        if (this.paymentMethod === 'COD') this.clearCartAfterOrder();
        else this.clearCompletedCheckout();
        return;
      }
      this.setStatus(result.message || 'Payment is awaiting capture confirmation. This page will update automatically.', 'pending');
      if (button) { button.disabled = true; button.textContent = 'Waiting for confirmation…'; }
      this.startStatusPolling();
    } catch (error) {
      this.setStatus(`${error.message}. Keep this order ID and refresh this page to check payment status.`, 'error');
      if (button) { button.disabled = false; button.textContent = 'Check payment / try again'; }
      this.startStatusPolling();
    }
  }

  startStatusPolling() {
    this.stopStatusPolling();
    let attempts = 0;
    this.statusPoll = setInterval(async () => {
      attempts += 1;
      try {
        const response = await fetch(window.sheoApiUrl(`/payment/status/${encodeURIComponent(this.currentOrder.orderId)}`), {
          headers: { Authorization: `Bearer ${localStorage.getItem('sheoCustomerToken') || ''}` },
          cache: 'no-store'
        });
        const result = await response.json();
        if (!response.ok || !result.success) return;
        this.paymentStatus = result.data.paymentStatus;
        this.orderStatus = result.data.status;
        this.currentOrder.paymentBreakdown = result.data.paymentBreakdown || this.currentOrder.paymentBreakdown;
        this.currentOrder.amountDueNowPaise = Math.max(0, Math.round((Number(result.data.paymentBreakdown?.onlineAmountDue || 0) - Number(result.data.paymentBreakdown?.onlineAmountPaid || 0)) * 100));
        this.currentOrder.amountDueNow = this.currentOrder.amountDueNowPaise / 100;
        this.showOrderPayment();
        if (['PAID', 'PARTIALLY_PAID'].includes(this.paymentStatus) || this.orderStatus !== 'PENDING_PAYMENT') {
          if (this.paymentMethod === 'COD') this.clearCartAfterOrder();
          else if (this.paymentStatus === 'PAID') this.clearCompletedCheckout();
          this.stopStatusPolling();
        }
      } catch { /* retry on the next poll */ }
      if (attempts >= 90) this.stopStatusPolling();
    }, 5000);
  }

  stopStatusPolling() {
    if (this.statusPoll) clearInterval(this.statusPoll);
    this.statusPoll = null;
  }

  async cancelUnpaidOrder() {
    if (!this.currentOrder?.orderId) return;
    if (!confirm('Cancel this unpaid order and release its reserved stock?')) return;
    const button = document.getElementById('cancel-order-button');
    if (button) { button.disabled = true; button.textContent = 'Cancelling…'; }
    try {
      const response = await fetch(window.sheoApiUrl(`/payment/cancel/${encodeURIComponent(this.currentOrder.orderId)}`), {
        method: 'POST',
        headers: { Authorization: `Bearer ${localStorage.getItem('sheoCustomerToken') || ''}` }
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.message || 'Could not cancel this order');

      // COD orders with free shipping clear the cart as soon as they are accepted.
      // Rebuild that cart from the saved order so the customer can edit and check out again.
      const existingCart = this.readJSON('ironSoleCart', []);
      if (!Array.isArray(existingCart) || existingCart.length === 0) {
        const restored = (this.currentOrder.items || []).map(item => ({
          id: `${item.productId}-${item.size}-${item.color}`,
          productId: item.productId,
          name: item.name,
          price: Number(item.price),
          image: item.image || '',
          size: item.size,
          color: item.color,
          quantity: Number(item.quantity || 1)
        }));
        localStorage.setItem('ironSoleCart', JSON.stringify(restored));
      }
      this.stopStatusPolling();
      localStorage.removeItem('ironSoleCurrentOrder');
      localStorage.removeItem('ironSoleCheckoutIdentity');
      localStorage.removeItem('ironSolePaymentMethod');
      localStorage.removeItem('ironSoleOrderData');
      window.location.href = '/cart.html';
    } catch (error) {
      this.setStatus(error.message || 'Could not cancel this order.', 'error');
      if (button) { button.disabled = false; button.textContent = 'Cancel unpaid order'; }
    }
  }

  clearCartAfterOrder() {
    localStorage.setItem('ironSoleLastOrder', JSON.stringify({ orderId: this.currentOrder?.orderId, createdAt: new Date().toISOString() }));
    localStorage.removeItem('ironSoleCart');
  }

  clearCompletedCheckout() {
    localStorage.setItem('ironSoleLastPaidOrder', JSON.stringify({ orderId: this.currentOrder?.orderId, paidAt: new Date().toISOString() }));
    localStorage.removeItem('ironSoleCart');
    localStorage.removeItem('ironSoleCurrentOrder');
    localStorage.removeItem('ironSoleCheckoutIdentity');
  }

  updateTotals(order) {
    const put = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
    put('subtotal', `₹${Number(order.subtotal).toLocaleString('en-IN')}`);
    put('shipping', Number(order.shippingAmount) === 0 ? 'Free' : `₹${Number(order.shippingAmount).toLocaleString('en-IN')}`);
    put('tax', `₹${Number(order.taxAmount).toLocaleString('en-IN')}`);
    put('total', `₹${Number(order.totalAmount).toLocaleString('en-IN')}`);
  }

  setStatus(message, kind) {
    const status = document.getElementById('qr-status');
    if (status) {
      status.textContent = message;
      status.style.color = kind === 'error' ? '#b42318' : kind === 'pending' ? '#8a5a00' : '#167647';
    }
  }

  escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }
}

function redirectToHome() { window.location.href = '/index.html'; }
document.addEventListener('DOMContentLoaded', () => { window.upiPayment = new WorkingUPIPayment(); });
