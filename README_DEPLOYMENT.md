# IronSole — Vercel storefront + Render API + Razorpay + Brevo email OTP

This package contains the storefront, server-side order/payment API, customer email sign-in, admin console, inventory management and one-time delivery verification. Vercel builds the static files from `public/` into `dist/` using the public `API_BASE_URL` environment variable; Render runs the Node API from `backend/`; MongoDB Atlas Free stores orders and stock. Vercel does not host this Express backend in this deployment design.

## Included

- Existing IronSole storefront and the 99-product catalogue with its image assets.
- Customer account at `/account.html`, using email OTP and showing orders that belong to the signed-in email.
- Checkout email verification before a Razorpay order can be created.
- Admin panel at `/admin.html`, protected by a one-time email code. Only the configured `ADMIN_EMAILS` receives the admin role.
- Brevo transactional email API integration over HTTPS for OTP sign-in, payment confirmation and order-status notifications. OTPs expire after 10 minutes, resend is throttled, incorrect attempts are limited, and OTPs are stored as keyed hashes rather than plaintext.
- Razorpay Standard Checkout, server-side order creation, signature verification and signed `payment.captured`, `payment.failed`, `refund.processed` and `refund.failed` webhooks.
- Durable webhook inbox with event-ID deduplication, processing leases and retry-safe business handlers.
- Checkout idempotency keys and a unique customer/checkout constraint to prevent duplicate orders and duplicate stock reservations after browser retries.
- MongoDB transactions covering every order's stock deductions plus order creation, and atomic stock release/reconciliation.
- Cash on Delivery: shipping is paid online when a shipping charge applies; the product/tax balance remains due at delivery. Staff record the actual COD collection before the customer's delivery QR can mark the order delivered.
- Provider-backed pre-dispatch Razorpay refunds with a stable refund idempotency key; COD refunds cover only money actually collected online.
- Admin order workflow, late-payment stock reconciliation and one-time delivery QR confirmation by the customer.
- No cron job, scheduled keep-alive, uptime ping or GitHub Actions workflow is included. Configure your own monitoring separately if you choose.

## Cost-conscious services

### MongoDB: use Atlas Free (M0)

The backend still uses Mongoose, but it does **not** require a paid MongoDB plan. Create an Atlas **Free** cluster and use its connection string as `MONGODB_URI`. Atlas Free has a hard storage cap (currently 0.5 GB) and operational limits. Monitor its usage; do not select a paid Flex or dedicated cluster if you want to stay on the free tier.

A local JSON/SQLite file is deliberately not used for orders or inventory: Render Free has an ephemeral filesystem, so local database files can be lost when the service restarts, sleeps or redeploys.

### Brevo email

Brevo Free currently includes 300 email sends per day and includes Brevo branding on sent emails. OTP messages count against this allowance. A recipient can use Gmail or another email provider. The **sender** must be registered/verified in Brevo; ideally authenticate your own sending domain for reliable delivery.

This project uses the Brevo API over HTTPS (port 443), not SMTP. Render Free blocks outbound SMTP ports, so do not configure Brevo SMTP credentials for this deployment.

### Render Free

The Render Blueprint explicitly selects the Free plan in the Singapore region (a sensible nearby region for visitors in India). No cron is configured by this project. Render Free web services can spin down after 15 minutes without inbound traffic and may take about a minute to wake on the next request; Render also describes Free services as unsuitable for production. Your own external monitoring/cron can be managed separately, but it is not required to build or deploy the project.

## 1. Configure MongoDB Atlas Free

1. Create an Atlas account and a new **Free (M0)** cluster.
2. Create a database user with access limited to the IronSole database.
3. Configure Network Access for the backend host. For a simple Render setup, configure the IP access policy that Render's outbound networking requires; avoid leaving database credentials in the repository.
4. Copy the connection string and replace the database username/password. URL-encode special characters in the password.
5. Keep the cluster on the Free tier. The connection string goes in Render as `MONGODB_URI`.

## 2. Configure Brevo for Gmail-recipient OTP

1. Create a Brevo account on the Free plan.
2. Register and verify the sender address in Brevo. For best deliverability, authenticate your sending domain (DNS records such as DKIM as requested by Brevo).
3. Create a Brevo API key from the SMTP & API / API keys settings. Use the **API key**, not an SMTP key.
4. Add these values to the Render backend environment:

   | Variable | Value |
   |---|---|
   | `BREVO_API_KEY` | Your Brevo API key |
   | `BREVO_SENDER_EMAIL` | Exact verified sender email |
   | `BREVO_SENDER_NAME` | `IronSole` |

5. Customer Gmail addresses can receive the OTP. The sender address is the verified address configured above; do not spoof a Gmail sender address.

## 3. Deploy backend to Render

1. Push this folder to your Git repository. Do not commit `.env` files or real secrets.
2. Create a Render Blueprint from `render.yaml`, or create a Node web service with root directory `backend/`, build command `npm install --omit=dev`, and start command `npm start`.
3. Add these backend environment variables in Render:

   | Variable | Value |
   |---|---|
   | `MONGODB_URI` | Atlas Free connection string |
   | `JWT_SECRET` | At least 32 random characters |
   | `OTP_HASH_SECRET` | A different secret, at least 32 random characters |
   | `ADMIN_EMAILS` | Exact admin email address (must be an inbox you control) |
   | `BREVO_API_KEY` | Brevo API key |
   | `BREVO_SENDER_EMAIL` | Verified Brevo sender address |
   | `BREVO_SENDER_NAME` | `IronSole` |
   | `RAZORPAY_KEY_ID` | Test Key ID initially |
   | `RAZORPAY_KEY_SECRET` | Test Key Secret |
   | `RAZORPAY_WEBHOOK_SECRET` | Separate long random webhook secret |
   | `FRONTEND_URL` | Exact Vercel production origin, no trailing slash; comma-separated additional allowed origins if needed |
   | `NODE_ENV` | `production` |

4. Remove any old `ADMIN_PASSWORD` environment variable; admin access now uses OTP and `ADMIN_EMAILS`.
5. Deploy and check `https://YOUR_RENDER_SERVICE.onrender.com/api/health`.

## 4. Deploy the storefront to Vercel

This project is a plain static HTML/CSS/JavaScript site. The root build script copies `public/` into `dist/` and generates `dist/js/api-config.js` from `API_BASE_URL`. The Express API remains on Render. No frontend build dependencies are required; Node.js 18 or newer is sufficient.

### Configure the frontend environment variable

1. In the Vercel project, open **Settings → Environment Variables**.
2. Add `API_BASE_URL` with the value `https://ironsole-store-api-shs9.onrender.com` (or your actual Render API origin).
3. Select **Production**. Also select **Preview** only if you intend to build preview deployments; Render CORS must separately allow any preview origin you plan to use.
4. Save the variable. It is a public API base URL, not a secret. Never put Brevo, Razorpay, MongoDB or JWT secrets in Vercel frontend variables.

For local builds, copy `.env.example` to `.env`. The `.env` file is ignored by Git:

```bash
cp .env.example .env
npm run build
```

### Option A — Git deployment (recommended)

1. Push the complete project folder to a GitHub repository. Keep the repository private if it contains business data; never commit `.env`, API keys, database passwords or gateway secrets.
2. In Vercel, import the repository and set the **Root Directory** to the project root (the folder containing `vercel.json`, `package.json` and `render.yaml`). Do not set the Root Directory to `public`.
3. Set **Framework Preset** to **Other**. The repository `vercel.json` configures Build Command `npm run build` and Output Directory `dist`.
4. Confirm the `API_BASE_URL` Vercel environment variable is saved, then deploy. Vercel will provide a production URL such as `https://your-project.vercel.app`.

### Option B — Vercel CLI from the ZIP

1. Extract this ZIP and open a terminal in `IRONSOLE_STORE/` (the directory containing `vercel.json` and `package.json`).
2. Copy `.env.example` to `.env` and check `API_BASE_URL`; install/sign in to the Vercel CLI with `npm i -g vercel` and `vercel login`.
3. Run `vercel` for a preview deployment, then `vercel --prod` for production. The `vercel.json` file runs the build command automatically. For Git-connected deployments, also set `API_BASE_URL` in the Vercel dashboard as described above.

### Connect Vercel to the Render API

1. The frontend build injects `API_BASE_URL` into generated browser configuration. Do not edit `public/js/api-config.js` for normal deployments.
2. In Render, set `FRONTEND_URL` to the exact Vercel production origin, for example `https://your-project.vercel.app` (no trailing slash). Preserve any other explicitly required origins as comma-separated values. Avoid allowing every origin.
3. Confirm `https://ironsole-store-api-shs9.onrender.com/api/health` returns JSON with `success: true`, then test customer OTP from the Vercel production site. A deployment build alone does not verify live MongoDB, Razorpay or Brevo integrations.

`netlify.toml` is retained only as an optional Netlify configuration; it is not used by Vercel.

## 5. Configure Razorpay Test Mode

The merchant account, KYC, agreement and settlement details must belong to an eligible adult business owner or parent/guardian who knowingly manages the merchant account. Do not bypass payment-provider age, identity or merchant checks.

1. Start in Razorpay Test Mode and generate the Test Key ID and Key Secret.
2. Add the test keys to Render as `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`.
3. In Razorpay Test Mode, create a webhook:
   - URL: `https://YOUR_RENDER_SERVICE.onrender.com/api/webhooks/razorpay`
   - Secret: the same value as `RAZORPAY_WEBHOOK_SECRET` on Render
   - Events: `payment.captured`, `payment.failed`, `refund.processed` and `refund.failed`
4. Test a prepaid order and verify that a captured payment updates MongoDB automatically. Replay the same webhook and confirm it does not duplicate payment or stock changes.
5. Test COD with a shipping charge: only the shipping amount should be charged through Razorpay; the product/tax balance must remain COD due. Also test a free-shipping COD order, where no online charge is created.
6. Move a COD test order to out-for-delivery. Confirm the delivery QR cannot complete delivery until an admin records the exact COD collection and method/reference.
7. Test a pre-dispatch refund in Test Mode and verify the order is cancelled and stock is released only after Razorpay confirms the refund. Replay the refund webhook and verify the result is idempotent.
8. Keep Test Mode enabled until OTP, inventory, online checkout, COD, refunds, admin and delivery flows have been exercised.

## 6. How login works

See [ADMIN_SETUP.md](ADMIN_SETUP.md) for the first-admin setup, Render variables, OTP login and inventory initialization checklist. The administrator email is not hard-coded: set `ADMIN_EMAILS` to an inbox controlled by the store owner in Render.


- **Customer:** `/account.html` sends a code to the entered email. `/checkout.html` also prompts for email OTP and will not continue to payment until that exact email is verified. Customers can only view their own order history.
- **Admin:** `/admin.html` sends a code to the single email configured as `ADMIN_EMAILS`. Only a verified OTP for that address receives an admin token and can access inventory/order-management endpoints.
- OTP lifetime is 10 minutes, the resend interval is 60 seconds, and each code allows at most five incorrect attempts. API rate limits also apply.
- Customer sign-in tokens last 30 days; admin tokens last 12 hours. Sign out to clear the browser session.

## 7. First store setup

1. Open `/admin.html` and request an OTP at the configured admin email.
2. Enter the emailed code to open the control panel.
3. Go to Inventory and enter real stock for every product/size/colour variant. All new inventory variants start at zero.
4. Test `/account.html` with a customer email and verify the order history is empty before the first purchase.
5. Place a Test Mode order through checkout. Confirm the customer must verify their email before Razorpay Checkout opens.
6. Confirm Razorpay payment capture, webhook delivery, admin order status, COD collection gating (where applicable), and one-time delivery QR confirmation.

## 8. Live mode

Only after the adult merchant account holder has completed provider onboarding and all Test Mode flows pass:

1. Generate Razorpay Live keys and store them only in Render environment variables.
2. Create the corresponding Live webhook in Razorpay with the live webhook secret.
3. Confirm that the live payment is captured and appears in the merchant dashboard/settlement account before fulfilling orders.

Never mix Test and Live keys or webhook configurations.

## Local development

```bash
# From the project root: configure the public frontend API URL.
cp .env.example .env
npm run build

# Configure the backend separately; this file contains private service secrets.
cd backend
cp .env.example .env
# Fill in Atlas Free, JWT/OTP secrets, Brevo, Razorpay TEST and FRONTEND_URL values
npm install
npm run check
npm start
```

Serve the generated `dist/` directory with a local static web server. To call a local backend, set `API_BASE_URL=http://localhost:3000` in the project-root `.env` before running `npm run build`; the build script permits HTTP only for localhost. Add the corresponding local frontend origin to backend CORS while developing. Razorpay webhook testing requires a publicly reachable backend URL.

## Security and operational notes

- Brevo API keys, Razorpay secrets, JWT secret, OTP hash secret and webhook secret must remain in Render environment variables. Never put them in public JavaScript, Vercel-published files or Git.
- Email OTP is an email inbox check, not a substitute for stronger controls for sensitive administrative actions. Keep `ADMIN_EMAILS` private and enable account security on the mailbox.
- The customer token is sent as a Bearer token to the API. Keep the storefront free of untrusted scripts and third-party code; a production-hardening pass should consider HttpOnly secure cookies and CSRF protections.
- Razorpay webhooks are verified against the untouched raw request body before JSON parsing. `payment.captured` is the event that confirms online funds; `payment.failed` does not mark an order paid. Webhook event IDs are stored uniquely and business handlers are designed for provider retries.
- A checkout idempotency key binds a customer's cart/payment details to one order. Reusing the same key with different checkout details is rejected.
- Stock deductions and order creation run in one MongoDB transaction. MongoDB Atlas must support replica-set transactions; test this against the actual Atlas deployment before accepting real orders.
- Stock reservations do not automatically expire. Abandoned unpaid orders must be explicitly cancelled from the payment page or admin panel so stock is released; do not leave old unpaid orders open indefinitely.
- If Razorpay order creation has an ambiguous network result, the backend marks the payment session `UNKNOWN` rather than blindly creating a second gateway order. Admin can reconcile it by entering the matching Razorpay order ID from the merchant dashboard; the API verifies the receipt, notes, amount, currency and linked payment records before attaching it.
- The automatic refund flow is limited to pre-dispatch orders. For COD, it refunds only the shipping fee already captured online; the undelivered COD balance was not collected. Refund completion and stock release occur only after provider confirmation. Initiate refunds from the IronSole admin panel; a refund made manually in the Razorpay dashboard is recorded as an external refund and places the order on manual-review hold rather than assuming a full order cancellation.
- The COD collection action records the collection method, payment reference (for UPI/card), timestamp and admin account. It is an operational attestation, not independent proof of receipt; verify the cash or third-party payment before recording collection. Do not share admin credentials with delivery staff.
- Atlas Free storage is limited. Export/backup and migration planning should be done before the store outgrows the free tier.
- This source package can be syntax-checked locally, but live Brevo delivery, Razorpay settlement, MongoDB connectivity and deployed Vercel/Render behaviour require your own service credentials and deployment.

## IronSole Signature Experience
The storefront now includes a branded IronSole Fit Code selector, animated editorial marquee, scroll progress indicator, staggered reveal motion, GSAP hero entrance/parallax and subtle pointer tilt on product/feature cards. Motion respects `prefers-reduced-motion`; the site remains usable if the GSAP CDN is unavailable. GSAP and ScrollTrigger are loaded from jsDelivr on public storefront pages. The Fit Code is a style-direction helper, not a medical or biomechanical shoe-fit assessment.
