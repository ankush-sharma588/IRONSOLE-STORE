function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

async function sendBrevoEmail({ to, subject, textContent, htmlContent, tags = ['IronSole', 'transactional'] }) {
  const apiKey = String(process.env.BREVO_API_KEY || '').trim();
  const senderEmail = String(process.env.BREVO_SENDER_EMAIL || '').trim();
  const senderName = String(process.env.BREVO_SENDER_NAME || 'IronSole').trim();
  if (!apiKey || !senderEmail) return { sent: false, skipped: true };

  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { accept: 'application/json', 'api-key': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({
      sender: { name: senderName, email: senderEmail },
      to: [{ email: String(to).trim().toLowerCase() }],
      subject,
      textContent,
      htmlContent,
      tags
    })
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(`Brevo email failed: ${String(body.message || body.code || response.statusText).slice(0, 220)}`);
  }
  return { sent: true };
}

function sendOrderNotice(order, { subject, heading, message, tag }) {
  const email = String(order?.customerInfo?.email || '').trim().toLowerCase();
  if (!email) return Promise.resolve({ sent: false, skipped: true });
  const name = escapeHTML(order.customerInfo?.name || 'Customer');
  const orderId = escapeHTML(order.orderId || '');
  const total = `₹${Number(order.totalAmount || 0).toLocaleString('en-IN')}`;
  const safeHeading = escapeHTML(heading);
  const safeMessage = escapeHTML(message);
  const textContent = `Hello ${order.customerInfo?.name || 'Customer'},\n\n${message}\nOrder: ${order.orderId}\nTotal: ${total}\n\nThank you, IronSole`;
  const htmlContent = `<!doctype html><html><body style="margin:0;background:#f5f6f8;font-family:Arial,sans-serif;color:#17212b;padding:28px"><div style="max-width:520px;margin:auto;background:#fff;border:1px solid #e6e9ed;border-radius:16px;padding:30px"><p style="letter-spacing:4px;font-weight:800;color:#b66a32">IronSole</p><h2>${safeHeading}</h2><p>Hello ${name},</p><p>${safeMessage}</p><div style="padding:15px;background:#f4f5f6;border-radius:10px"><strong>Order ${orderId}</strong><br><span>Total: ${escapeHTML(total)}</span></div><p style="color:#68737f">Thank you for shopping with IronSole.</p></div></body></html>`;
  return sendBrevoEmail({ to: email, subject, textContent, htmlContent, tags: ['IronSole', 'order-update', tag].filter(Boolean) });
}

module.exports = { sendBrevoEmail, sendOrderNotice };
