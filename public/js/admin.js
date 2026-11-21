(() => {
  const $ = id => document.getElementById(id);
  let token = sessionStorage.getItem('sheoAdminToken') || '';
  let orders = [];
  let inventory = [];
  let adminEmail = '';

  const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const money = value => `₹${Number(value || 0).toLocaleString('en-IN')}`;
  const api = async (path, options = {}) => {
    const headers = { ...(options.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const response = await fetch(window.sheoApiUrl(path), { ...options, headers });
    const result = await response.json().catch(() => ({}));
    if (response.status === 401) { logout(); throw new Error('Your admin session expired. Sign in again.'); }
    if (!response.ok || result.success === false) throw new Error(result.message || `Request failed (${response.status})`);
    return result;
  };

  function toast(message, isError = false) {
    const el = $('toast'); el.textContent = message; el.style.display = 'block';
    el.style.background = isError ? '#51272b' : '#1f3e2c';
    clearTimeout(toast.timer); toast.timer = setTimeout(() => { el.style.display = 'none'; }, 3500);
  }

  function showApp(email) {
    adminEmail = email || '';
    $('admin-email').textContent = adminEmail;
    $('login-screen').style.display = 'none';
    $('admin-app').style.display = 'block';
    refreshAll().catch(error => toast(error.message, true));
  }

  function logout() {
    token = '';
    sessionStorage.removeItem('sheoAdminToken');
    $('admin-app').style.display = 'none';
    $('login-screen').style.display = 'grid';
  }

  async function sendOtp() {
    const email = $('login-email').value.trim().toLowerCase();
    const button = $('send-otp-button');
    $('login-error').textContent = '';
    if (!email) { $('login-error').textContent = 'Enter the configured admin email first.'; return; }
    button.disabled = true; button.textContent = 'Sending code…';
    try {
      const response = await fetch(window.sheoApiUrl('/auth/send-otp'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.message || 'Could not send sign-in code');
      $('otp-field').hidden = false;
      $('login-button').disabled = false;
      $('login-otp').focus();
      button.textContent = 'Code sent';
      setTimeout(() => { button.disabled = false; button.textContent = 'Resend email code'; }, 60000);
    } catch (error) {
      $('login-error').textContent = error.message;
      button.disabled = false; button.textContent = 'Send email code';
    }
  }

  async function login(event) {
    event.preventDefault();
    const button = $('login-button');
    button.disabled = true; button.textContent = 'Verifying…'; $('login-error').textContent = '';
    try {
      const response = await fetch(window.sheoApiUrl('/auth/verify-otp'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: $('login-email').value.trim(), otp: $('login-otp').value.trim() })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.message || 'Could not verify sign-in code');
      if (result.role !== 'admin') throw new Error('This email is not authorised for admin access.');
      token = result.token; adminEmail = result.email || '';
      sessionStorage.setItem('sheoAdminToken', token);
      $('login-otp').value = '';
      showApp(adminEmail);
    } catch (error) { $('login-error').textContent = error.message; }
    finally { button.disabled = false; button.textContent = 'Verify and sign in'; }
  }

  async function refreshAll() {
    await Promise.all([loadOrders(), loadInventory()]);
  }

  async function loadOrders() {
    const result = await api('/orders?limit=100');
    orders = result.data || [];
    renderOrders();
    $('stat-orders').textContent = String(orders.length);
    const collected = orders.reduce((sum, o) => {
      const legacyCollected = o.paymentStatus === 'PAID' && !o.paymentBreakdown ? Number(o.totalAmount || 0) : 0;
      const online = Number(o.paymentBreakdown?.onlineAmountPaid || legacyCollected);
      const cod = Number(o.paymentBreakdown?.codAmountCollected || 0);
      const internalRefund = o.paymentDetails?.refundStatus === 'PROCESSED' ? Number(o.paymentDetails?.refundAmount || 0) : 0;
      const externalRefund = Number(o.paymentDetails?.externalRefundAmount || 0);
      return sum + online + cod - internalRefund - externalRefund;
    }, 0);
    $('stat-revenue').textContent = money(collected);
  }

  async function loadInventory() {
    const result = await api('/inventory');
    inventory = result.data || [];
    const summary = result.summary || {};
    $('stat-stock').textContent = Number(summary.totalUnits || 0).toLocaleString('en-IN');
    $('stat-low-stock').textContent = Number(summary.lowStockVariants || 0).toLocaleString('en-IN');
    $('inventory-summary').textContent = `${summary.products || inventory.length} products · ${summary.totalUnits || 0} units available · ${summary.lowStockVariants || 0} variants at or below 5 units`;
    renderInventory();
  }

  function statusPill(status) {
    const good = ['PAID', 'PARTIALLY_PAID', 'DELIVERED', 'CONFIRMED'].includes(status);
    const warn = ['PENDING', 'COD_PENDING', 'PENDING_PAYMENT', 'PROCESSING', 'PACKED', 'OUT_FOR_DELIVERY', 'REFUND_PENDING'].includes(status);
    const cls = good ? 'good' : warn ? 'warn' : 'bad';
    return `<span class="pill ${cls}">${escapeHTML(status.replaceAll('_', ' '))}</span>`;
  }

  function renderOrders() {
    const filter = $('order-filter').value;
    const list = filter ? orders.filter(order => order.status === filter) : orders;
    if (!list.length) { $('orders-container').innerHTML = '<div class="empty">No matching orders yet.</div>'; return; }
    $('orders-container').innerHTML = `<table><thead><tr><th>Order</th><th>Customer</th><th>Items</th><th>Total</th><th>Payment</th><th>Fulfilment</th><th>Actions</th></tr></thead><tbody>${list.map(order => {
      const address = order.customerInfo?.address || {};
      const items = (order.items || []).map(item => `${escapeHTML(item.name)} · ${escapeHTML(item.size)} / ${escapeHTML(item.color)} × ${Number(item.quantity)}`).join('<br>');
      const isCod = order.paymentDetails?.method === 'COD';
      const isRazorpay = order.paymentDetails?.gateway === 'RAZORPAY';
      const tx = isRazorpay
        ? (order.paymentDetails?.razorpayPaymentId || order.paymentDetails?.razorpayOrderId || 'Awaiting gateway payment')
        : (order.paymentDetails?.transactionId || (isCod ? 'Cash on Delivery' : 'Not submitted'));
      const breakdown = order.paymentBreakdown || {};
      const onlinePaid = Number(breakdown.onlineAmountPaid || (order.paymentStatus === 'PAID' && !isCod ? order.totalAmount : 0));
      const codDue = Number(breakdown.codAmountDue || 0);
      const codCollected = Number(breakdown.codAmountCollected || 0);
      const paymentLabel = isCod
        ? `COD · Online collected ${money(onlinePaid)} · COD collected ${money(codCollected)} / ${money(codDue)}`
        : `${isRazorpay ? 'Razorpay' : 'Manual UPI'} · ${tx}`;
      const canMarkPaid = !isRazorpay && !isCod && order.paymentStatus !== 'PAID' && order.status === 'PENDING_PAYMENT';
      const transitions = {
        PENDING_PAYMENT: ['CANCELLED'], CONFIRMED: ['PROCESSING', 'CANCELLED'], PAID: ['PROCESSING', 'CANCELLED'],
        PROCESSING: ['PACKED', 'CANCELLED'], PACKED: ['OUT_FOR_DELIVERY', 'CANCELLED'],
        OUT_FOR_DELIVERY: [], DELIVERED: [], CANCELLED: [], REFUNDED: []
      };
      let next = transitions[order.status] || [];
      if (onlinePaid > 0 && !['OUT_FOR_DELIVERY', 'DELIVERED'].includes(order.status)) next = next.filter(s => s !== 'CANCELLED');
      const options = [order.status, ...next]
        .map(s => `<option value="${s}" ${order.status === s ? 'selected' : ''}>${s.replaceAll('_', ' ')}</option>`).join('');
      const hasExternalRefund = Number(order.paymentDetails?.externalRefundAmount || 0) > 0 || Boolean(order.paymentDetails?.externalRefundId);
      const canRefund = onlinePaid > 0 && !hasExternalRefund && !['OUT_FOR_DELIVERY','DELIVERED','REFUNDED'].includes(order.status) && ['NONE','REQUESTED','PROCESSING'].includes(order.paymentDetails?.refundStatus || 'NONE');
      const needsCodCollection = isCod && order.status === 'OUT_FOR_DELIVERY' && ['COD_PENDING','PARTIALLY_PAID'].includes(order.paymentStatus) && codDue > codCollected;
      return `<tr>
        <td><strong>${escapeHTML(order.orderId)}</strong><br><small class="muted">${new Date(order.createdAt).toLocaleString()}</small></td>
        <td><strong>${escapeHTML(order.customerInfo?.name)}</strong><br>${escapeHTML(order.customerInfo?.phone)}<br><small class="muted">${escapeHTML(order.customerInfo?.email)}</small><br><small class="muted">${escapeHTML([address.street,address.city,address.state,address.pincode].filter(Boolean).join(', '))}</small></td>
        <td class="order-items">${items}</td>
        <td><strong>${money(order.totalAmount)}</strong><br><small class="muted">${money(order.subtotal)} + ship ${money(order.shippingAmount)} + tax ${money(order.taxAmount)}</small></td>
        <td>${statusPill(order.paymentStatus)}<br><small class="muted">${escapeHTML(paymentLabel)}</small>${order.paymentDetails?.refundStatus && order.paymentDetails.refundStatus !== 'NONE' ? `<br><small class="muted">Refund: ${escapeHTML(order.paymentDetails.refundStatus)}${order.paymentDetails.refundFailureReason ? ` · ${escapeHTML(order.paymentDetails.refundFailureReason)}` : ''}</small>` : ''}${order.paymentDetails?.externalRefundId ? `<br><small class="muted">External refund: ${escapeHTML(order.paymentDetails.externalRefundId)} · ${money(order.paymentDetails.externalRefundAmount || 0)} · manual review</small>` : ''}${order.paymentDetails?.lastFailureDescription ? `<br><small class="muted">Last attempt: ${escapeHTML(order.paymentDetails.lastFailureDescription)}</small>` : ''}${order.fulfilmentHold ? `<br><span class="pill bad">Order hold</span><br><small class="muted">${escapeHTML(order.fulfilmentHoldReason)}</small>` : ''}</td>
        <td>${statusPill(order.status)}</td>
        <td><div class="actions">${canMarkPaid ? `<button class="primary" data-action="paid" data-id="${escapeHTML(order.orderId)}">Verify payment</button>` : ''}
          ${!['DELIVERED','CANCELLED','REFUNDED'].includes(order.status) ? `<select class="filter status-select" data-id="${escapeHTML(order.orderId)}" style="max-width:150px;padding:7px">${options}</select><button class="secondary" data-action="status" data-id="${escapeHTML(order.orderId)}">Update</button>` : ''}
          ${(order.paymentDetails?.gatewayOrderCreationStatus === 'UNKNOWN' || (order.paymentDetails?.gatewayOrderCreationStatus === 'CREATING' && order.paymentDetails?.gatewayOrderCreationStartedAt && Date.now() - new Date(order.paymentDetails.gatewayOrderCreationStartedAt).getTime() > 120000)) ? `<button class="secondary" data-action="reconcile-payment" data-id="${escapeHTML(order.orderId)}">Reconcile payment session</button>` : ''}
          ${canRefund ? `<button class="primary" data-action="refund" data-id="${escapeHTML(order.orderId)}">${['REQUESTED','PROCESSING'].includes(order.paymentDetails?.refundStatus) ? 'Retry / check refund' : 'Refund & cancel'}</button>` : ''}
          ${needsCodCollection ? `<button class="primary" data-action="cod-collect" data-id="${escapeHTML(order.orderId)}">Record COD ${money(codDue - codCollected)}</button>` : ''}
          ${order.fulfilmentHold && !order.inventoryReserved && ['PAID','PARTIALLY_PAID'].includes(order.paymentStatus) ? `<button class="primary" data-action="reconcile" data-id="${escapeHTML(order.orderId)}">Reconcile stock</button>` : ''}
          ${order.status === 'OUT_FOR_DELIVERY' ? `<button class="secondary" data-action="qr" data-id="${escapeHTML(order.orderId)}">Delivery QR</button>` : ''}
        </div></td>
      </tr>`;
    }).join('')}</tbody></table>`;
  }

  function renderInventory() {
    const query = $('inventory-search').value.trim().toLowerCase();
    const list = inventory.filter(p => !query || p.name.toLowerCase().includes(query) || p.productId.includes(query));
    if (!list.length) { $('inventory-container').innerHTML = '<div class="empty">No products found.</div>'; return; }
    $('inventory-container').innerHTML = list.map((product, index) => {
      const total = product.variants.reduce((sum, v) => sum + Number(v.stock || 0), 0);
      return `<details class="product-card" ${index === 0 && query ? 'open' : ''}><summary><span>${escapeHTML(product.name)} <small>· #${escapeHTML(product.productId)} · ${escapeHTML(product.category)}</small></span><span class="pill ${total <= 5 ? 'warn' : 'good'}">${total} units</span></summary>
        <div style="overflow:auto"><table class="variant-table"><thead><tr><th>Size</th><th>Colour</th><th>SKU</th><th>Available stock</th><th>Action</th></tr></thead><tbody>${product.variants.map((variant, vIndex) => `<tr><td>${escapeHTML(variant.size)}</td><td>${escapeHTML(variant.color)}</td><td><small class="muted">${escapeHTML(variant.sku || '—')}</small></td><td><input class="stock-input" type="number" min="0" max="100000" step="1" value="${Number(variant.stock || 0)}" data-product="${escapeHTML(product.productId)}" data-size="${escapeHTML(variant.size)}" data-color="${escapeHTML(variant.color)}"></td><td><button class="secondary" data-action="stock" data-product="${escapeHTML(product.productId)}" data-size="${escapeHTML(variant.size)}" data-color="${escapeHTML(variant.color)}">Save stock</button></td></tr>`).join('')}</tbody></table></div></details>`;
    }).join('');
  }

  async function markPaid(orderId) {
    const order = orders.find(o => o.orderId === orderId);
    const suggested = order?.paymentDetails?.transactionId || '';
    const transactionId = prompt(`Verify this payment in your UPI/bank account first. Enter the verified UTR/reference for ${orderId}:`, suggested);
    if (!transactionId) return;
    await api(`/orders/${encodeURIComponent(orderId)}/payment`, { method: 'PATCH', body: JSON.stringify({ transactionId: transactionId.trim() }) });
    toast('Payment verified and order updated.');
    await refreshAll();
  }

  async function updateStatus(orderId) {
    const select = document.querySelector(`.status-select[data-id="${CSS.escape(orderId)}"]`);
    if (!select) return;
    await api(`/orders/${encodeURIComponent(orderId)}/status`, { method: 'PATCH', body: JSON.stringify({ status: select.value }) });
    toast(`Order moved to ${select.value.replaceAll('_', ' ')}.`);
    await refreshAll();
  }


  async function reconcilePaymentSession(orderId) {
    const razorpayOrderId = (prompt(`Enter the Razorpay order ID for ${orderId}. First locate it in the merchant dashboard and confirm its receipt.`, '') || '').trim();
    if (!razorpayOrderId) return;
    const result = await api(`/orders/${encodeURIComponent(orderId)}/reconcile-payment-session`, {
      method: 'POST', body: JSON.stringify({ razorpayOrderId })
    });
    toast(result.message || 'Payment session reconciled.');
    await refreshAll();
  }

  async function refundAndCancel(orderId) {
    const order = orders.find(o => o.orderId === orderId);
    const onlineAmountPaid = Number(order?.paymentBreakdown?.onlineAmountPaid || 0);
    const legacyPrepaidAmount = order?.paymentDetails?.method !== 'COD' && order?.paymentStatus === 'PAID' ? Number(order?.totalAmount || 0) : 0;
    const online = onlineAmountPaid > 0 ? onlineAmountPaid : legacyPrepaidAmount;
    if (!confirm(`Request a provider refund of ${money(online)} for ${orderId}? The order will remain on hold until Razorpay confirms the refund.`)) return;
    const result = await api(`/orders/${encodeURIComponent(orderId)}/refund`, { method: 'POST', body: JSON.stringify({ reason: 'Order cancelled by store' }) });
    toast(result.message || 'Refund request submitted.');
    await refreshAll();
  }

  async function recordCodCollection(orderId) {
    const method = (prompt('How was the COD balance collected? Enter CASH, UPI, CARD or OTHER:', 'CASH') || '').trim().toUpperCase();
    if (!method) return;
    if (!['CASH','UPI','CARD','OTHER'].includes(method)) { toast('Choose CASH, UPI, CARD or OTHER.', true); return; }
    let reference = '';
    if (method === 'UPI' || method === 'CARD') {
      reference = (prompt('Enter the verified payment reference / UTR:', '') || '').trim();
      if (reference.length < 4) { toast('A valid payment reference is required.', true); return; }
    }
    if (!confirm(`Confirm that the full COD balance was actually collected by ${method}?`)) return;
    const result = await api(`/orders/${encodeURIComponent(orderId)}/cod-collection`, { method: 'POST', body: JSON.stringify({ method, reference }) });
    toast(result.message || 'COD collection recorded.');
    await refreshAll();
  }

  async function reconcileInventory(orderId) {
    if (!confirm(`Reserve current stock for late-paid order ${orderId}? Check the items and inventory first.`)) return;
    await api(`/orders/${encodeURIComponent(orderId)}/reconcile-inventory`, { method: 'POST', body: JSON.stringify({}) });
    toast('Stock reserved. The order can now be processed.');
    await refreshAll();
  }

  async function createDeliveryQR(orderId) {
    const result = await api(`/orders/${encodeURIComponent(orderId)}/delivery-qr`, { method: 'POST', body: JSON.stringify({}) });
    $('delivery-qr-image').src = result.data.qrCode;
    $('delivery-qr-order').textContent = `Order ${result.data.orderId}`;
    $('delivery-qr-expiry').textContent = `Valid until ${new Date(result.data.expiresAt).toLocaleString()}`;
    $('qr-modal').style.display = 'grid';
  }

  async function saveStock(button) {
    const productId = button.dataset.product;
    const size = button.dataset.size;
    const color = button.dataset.color;
    const input = document.querySelector(`.stock-input[data-product="${CSS.escape(productId)}"][data-size="${CSS.escape(size)}"][data-color="${CSS.escape(color)}"]`);
    const stock = Number(input?.value);
    if (!Number.isInteger(stock) || stock < 0 || stock > 100000) { toast('Enter a whole-number stock quantity from 0 to 100000.', true); return; }
    await api(`/inventory/${encodeURIComponent(productId)}/stock`, { method: 'PATCH', body: JSON.stringify({ size, color, stock }) });
    toast('Stock level saved.');
    await loadInventory();
  }

  function showTab(tab) {
    document.querySelectorAll('.nav-btn').forEach(button => button.classList.toggle('active', button.dataset.tab === tab));
    document.querySelectorAll('.tab-panel').forEach(panel => panel.classList.toggle('active', panel.id === `${tab}-panel`));
  }

  $('login-form').addEventListener('submit', login);
  $('send-otp-button').addEventListener('click', sendOtp);
  $('logout-button').addEventListener('click', logout);
  $('refresh-button').addEventListener('click', () => refreshAll().catch(e => toast(e.message, true)));
  $('orders-refresh').addEventListener('click', () => loadOrders().catch(e => toast(e.message, true)));
  $('inventory-refresh').addEventListener('click', () => loadInventory().catch(e => toast(e.message, true)));
  $('order-filter').addEventListener('change', renderOrders);
  $('inventory-search').addEventListener('input', renderInventory);
  document.querySelectorAll('.nav-btn').forEach(button => button.addEventListener('click', () => showTab(button.dataset.tab)));
  $('orders-container').addEventListener('click', async event => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    try {
      if (button.dataset.action === 'paid') await markPaid(button.dataset.id);
      if (button.dataset.action === 'cancel') {
        if (confirm(`Cancel order ${button.dataset.id}? Reserved stock will be returned if it has not been dispatched.`)) {
          await api(`/orders/${encodeURIComponent(button.dataset.id)}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'CANCELLED' }) });
          toast('Order cancelled.'); await refreshAll();
        }
      }
      if (button.dataset.action === 'status') await updateStatus(button.dataset.id);
      if (button.dataset.action === 'reconcile') await reconcileInventory(button.dataset.id);
      if (button.dataset.action === 'refund') await refundAndCancel(button.dataset.id);
      if (button.dataset.action === 'reconcile-payment') await reconcilePaymentSession(button.dataset.id);
      if (button.dataset.action === 'cod-collect') await recordCodCollection(button.dataset.id);
      if (button.dataset.action === 'qr') await createDeliveryQR(button.dataset.id);
    } catch (error) { toast(error.message, true); }
  });
  $('inventory-container').addEventListener('click', async event => {
    const button = event.target.closest('button[data-action="stock"]');
    if (!button) return;
    button.disabled = true;
    try { await saveStock(button); } catch (error) { toast(error.message, true); }
    finally { button.disabled = false; }
  });
  $('close-qr').addEventListener('click', () => $('qr-modal').style.display = 'none');
  $('qr-modal').addEventListener('click', event => { if (event.target === $('qr-modal')) $('qr-modal').style.display = 'none'; });
  $('print-qr').addEventListener('click', () => window.print());

  // Keep gateway-confirmed orders visible while the admin dashboard stays open.
  setInterval(() => {
    if (token && document.visibilityState === 'visible' && $('admin-app').style.display !== 'none') {
      loadOrders().catch(() => {});
    }
  }, 20000);

  if (token) {
    api('/auth/me').then(result => { if (result.role !== 'admin') throw new Error('Admin access required'); showApp(result.email); }).catch(() => logout());
  }
})();
