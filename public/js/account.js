(() => {
  const $ = id => document.getElementById(id);
  let resendTimer = null;
  const token = () => localStorage.getItem('sheoCustomerToken') || '';
  const money = amount => `₹${Number(amount || 0).toLocaleString('en-IN')}`;
  const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  function setStatus(message, good = false) {
    $('account-status').textContent = message;
    $('account-status').style.color = good ? '#17683a' : '#6c747c';
  }

  async function api(path, options = {}) {
    const response = await fetch(window.sheoApiUrl(path), {
      ...options,
      headers: { ...(options.headers || {}), Authorization: `Bearer ${token()}` }
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) throw new Error(result.message || `Request failed (${response.status})`);
    return result;
  }

  async function sendCode() {
    const email = $('account-email').value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setStatus('Enter a valid email address.');
    const button = $('send-code');
    button.disabled = true; button.textContent = 'Sending…';
    try {
      const response = await fetch(window.sheoApiUrl('/auth/send-otp'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.message || 'Could not send code');
      $('otp-area').classList.remove('hidden');
      $('verify-code').classList.remove('hidden');
      $('account-otp').focus();
      setStatus('Code sent. Check your inbox and spam folder. The code expires in 10 minutes.', true);
      let seconds = 60;
      button.textContent = `Resend in ${seconds}s`;
      clearInterval(resendTimer);
      resendTimer = setInterval(() => {
        seconds -= 1;
        if (seconds <= 0) { clearInterval(resendTimer); button.disabled = false; button.textContent = 'Resend one-time code'; }
        else button.textContent = `Resend in ${seconds}s`;
      }, 1000);
    } catch (error) {
      setStatus(error.message);
      button.disabled = false; button.textContent = 'Send one-time code';
    }
  }

  async function verifyCode() {
    const email = $('account-email').value.trim().toLowerCase();
    const otp = $('account-otp').value.trim();
    const button = $('verify-code');
    button.disabled = true; button.textContent = 'Verifying…';
    try {
      const response = await fetch(window.sheoApiUrl('/auth/verify-otp'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, otp })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.message || 'Could not verify code');
      if (result.role !== 'customer') throw new Error('This email is assigned to the store admin. Use the admin sign-in page.');
      localStorage.setItem('sheoCustomerToken', result.token);
      localStorage.setItem('sheoCustomerEmail', result.email);
      await showAccount(result.email);
    } catch (error) { setStatus(error.message); }
    finally { button.disabled = false; button.textContent = 'Verify and sign in'; }
  }

  async function showAccount(email) {
    $('login-card').classList.add('hidden');
    $('account-panel').classList.remove('hidden');
    $('account-email-label').textContent = email;
    $('orders-list').innerHTML = '<div class="empty">Loading your orders…</div>';
    try {
      const result = await api('/account/orders');
      const orders = result.data || [];
      if (!orders.length) {
        $('orders-list').innerHTML = '<div class="empty">No orders yet. Your first IronSole order will appear here.</div>';
        return;
      }
      $('orders-list').innerHTML = orders.map(order => {
        const items = (order.items || []).map(item => `${escapeHTML(item.name)} · ${escapeHTML(item.size)} / ${escapeHTML(item.color)} × ${Number(item.quantity)}`).join('<br>');
        const paymentClass = order.paymentStatus === 'PAID' ? 'good' : 'warn';
        return `<article class="order"><div><strong>${escapeHTML(order.orderId)}</strong><div class="line">${new Date(order.createdAt).toLocaleString()}</div><div class="line">${items}</div><div class="line">Payment: <span class="pill ${paymentClass}">${escapeHTML(order.paymentStatus)}</span> · Order: <span class="pill">${escapeHTML(order.status)}</span></div></div><div><strong>${money(order.totalAmount)}</strong><div class="line">${escapeHTML(order.paymentDetails?.gateway || 'Payment')}</div></div></article>`;
      }).join('');
    } catch (error) {
      if (/sign in|session/i.test(error.message)) signOut();
      else $('orders-list').innerHTML = `<div class="empty">${escapeHTML(error.message)}</div>`;
    }
  }

  function signOut() {
    localStorage.removeItem('sheoCustomerToken');
    localStorage.removeItem('sheoCustomerEmail');
    $('account-panel').classList.add('hidden');
    $('login-card').classList.remove('hidden');
    setStatus('You have signed out.');
  }

  $('send-code').addEventListener('click', sendCode);
  $('verify-code').addEventListener('click', verifyCode);
  $('sign-out').addEventListener('click', signOut);
  $('account-email').value = localStorage.getItem('sheoCustomerEmail') || '';

  if (token()) {
    api('/auth/me').then(user => {
      if (user.role !== 'customer') throw new Error('Not a customer session');
      showAccount(user.email);
    }).catch(() => signOut());
  }
})();
