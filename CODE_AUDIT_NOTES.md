# IronSole code audit notes

Audit source: `IRONSOLE_AUDITED_CART_FIXES(1).zip` (uploaded 2026-11-21).

## Changes implemented in this revision

### Checkout and inventory
- Removed automatic 30-minute inventory reservation expiry from the model, server cleanup paths and customer checkout UI. A pending order's stock remains reserved until explicit cancellation/release; customers can cancel eligible unpaid orders from the payment page and admins can cancel them from the console. Existing `reservationExpiresAt` values in older MongoDB documents are ignored.
- Added a persisted frontend checkout key and a unique partial MongoDB index on customer email + checkout key. The backend hashes normalized customer/address/cart/payment-method details and rejects key reuse with different checkout content.
- Made stock deductions for every cart line and creation of the pending order part of one MongoDB transaction. Razorpay order creation remains outside the transaction, so a provider/network issue does not roll back the already committed order and reserved stock.
- Added gateway-order creation states (`NOT_STARTED`, `CREATING`, `CREATED`, `UNKNOWN`). The backend will not blindly create another Razorpay order after an uncertain provider response. The admin panel has a reconciliation action that verifies a dashboard-supplied Razorpay order ID against the provider's receipt/notes, amount, currency and linked payments before attaching it.
- Made inventory release atomic: the reservation claim and restoration of all variant quantities commit or roll back together. Late captured payments after cancellation or inventory release are held for stock reconciliation.
- Kept the server authoritative for product, variant, price, quantity, shipping, tax and stock validation. No unnecessary cart/checkout price redesign was introduced.

### COD
- Added `RAZORPAY` and `COD` checkout choices. For COD orders with a shipping charge, only the shipping fee is payable online; product subtotal plus tax remains due at delivery. When shipping is free, the entire product/tax balance is due on delivery and no Razorpay order is created.
- Added separate stored amounts for online due/paid and COD due/collected, plus collection method, reference, timestamp and admin actor.
- COD orders can proceed after any required shipping payment is confirmed. During delivery, staff/admin must record the exact COD balance as CASH, UPI, CARD or OTHER. UPI/card collection requires a payment reference.
- Delivery QR confirmation is blocked until COD collection is recorded; the existing one-time hashed token and expiry remain in place.
- Admin revenue totals include both online receipts and recorded COD collections, with completed provider refunds subtracted.

### Refunds and webhooks
- Added a Razorpay-backed pre-dispatch refund operation. It uses a persisted `X-Refund-Idempotency` key and unchanged amount/body across retries. Ambiguous provider responses remain in a retryable state rather than issuing a new refund.
- COD refund amounts are limited to online funds actually captured (normally the shipping fee); uncollected COD balance is never represented as a refund.
- The order stays on fulfilment hold until provider confirmation. Refund finalization changes refund/payment/order state and releases reserved stock in one MongoDB transaction. The route does not mark a refund `PROCESSED` before that transaction completes.
- Direct admin status changes cannot falsely mark an order refunded. Automatic refund/cancel is restricted to pre-dispatch orders.
- Added a durable Razorpay webhook inbox with unique provider event IDs, processing leases, attempt counts, retryable failure state and handlers for `payment.captured`, `payment.failed`, `refund.processed` and `refund.failed`.
- Captured payments are checked against the associated provider order, exact amount and currency. Existing manual fulfilment holds are preserved when a valid capture arrives.
- Refund webhooks received for a refund started through IronSole finalize the app workflow. A refund initiated directly in the gateway dashboard is recorded as an external refund and pauses fulfilment for manual review; it is not assumed to be a full refund or automatic cancellation.

## Operational constraints and remaining review items

- Stock reservations no longer expire automatically. Admins must explicitly cancel abandoned unpaid orders; leaving them open indefinitely will hold inventory.
- The admin reconciliation path for an `UNKNOWN` payment session requires locating the corresponding order in the eligible merchant's Razorpay dashboard. Do not create another gateway order as a workaround.
- Automatic refund/cancel is before dispatch only. Refunds or adjustments after dispatch/delivery require manual customer-service and accounting handling.
- COD collection is an admin attestation with actor and method/reference logging; it does not independently verify cash or a third-party UPI/card transfer. Staff must confirm the real collection before recording it. The API re-checks that the required online shipping amount has been captured before it accepts collection.
- MongoDB transactions require a replica set or sharded cluster. Atlas supports transaction-capable deployments, but the actual project's cluster and credentials were not integration-tested here.
- Existing records created before the new fields/indexes may need a one-time schema/index review during deployment. Ensure the unique checkout index is built successfully before opening checkout traffic.
- The 18% tax and free-shipping threshold of ₹2,000 are retained from the existing checkout rules; validate tax/shipping policy with the store's accountant before live trading.

## Verification performed on this revision

- Backend `npm run check`: passed.
- Additional `node --check` across all backend JavaScript files: passed.
- `node --check` across all `public/js/*.js` files: passed.
- Extracted and checked all 8 inline HTML scripts with Node: passed.
- ZIP archive integrity: passed on the final generated archive.

## Not verified

- No MongoDB Atlas connection or live transaction/concurrency integration test was run. A local dependency installation was attempted but did not complete in this environment, so runtime module loading was not verified.
- No Razorpay Test Mode payment, webhook replay, refund, payment-session reconciliation or settlement integration test was run.
- No Brevo email delivery test was run.
- No full browser/device checkout, COD collection, refund, or deployed Vercel/Render test was run.

### Deployment configuration added in the packaged revision
- Added a dependency-free root build script that copies `public/` to `dist/` and generates `dist/js/api-config.js` from `API_BASE_URL` at build time.
- Local builds read `API_BASE_URL` from the root `.env`; Vercel builds read the same variable from Vercel Project Settings → Environment Variables.
- Updated `vercel.json` to run `npm run build` and publish `dist/`. The generated API config receives a no-store response header.
- Added a root `.env.example` containing only the public API origin and updated `.gitignore` so real `.env` files, dependencies and `dist/` are not committed.
- The API base URL is public browser configuration. MongoDB, Brevo, Razorpay and signing secrets remain backend-only Render environment variables.

### Additional verification for the deployment update
- Root `npm run build` passed using the provided `.env.example` value; generated `dist/js/api-config.js` passed `node --check` and contained the expected Render API origin.
- Backend `npm run check` passed.
- All standalone frontend JavaScript files and all 8 inline HTML scripts passed Node syntax checks.
- No live Vercel deployment, Render CORS update, MongoDB connection, provider payment or email integration was performed as part of packaging.

## Follow-up storefront visibility and admin access fixes

- Removed `.products-grid` from the scroll-reveal target list so the product catalogue is never hidden pending an IntersectionObserver callback. Added a defensive CSS visibility rule for the grid if another script later adds the reveal class.
- Stopped `initializeAnimations()` from setting `.product-card` elements to `opacity: 0`; only non-catalogue feature cards use the delayed reveal animation now. Added an IntersectionObserver support check and unobserves feature cards after their entrance animation.
- Tightened admin session validation: every admin API request now compares the signed token identity with the current server-side `ADMIN_EMAILS`. Changing the configured administrator immediately invalidates the previous administrator's session.
- Added `ADMIN_SETUP.md` with the Render/Brevo setup and the steps to set real per-size/per-colour stock before accepting orders. No administrator email or secret is embedded in source code.
