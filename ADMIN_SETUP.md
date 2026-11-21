# IronSole admin and inventory setup

The project includes a protected admin console at `/admin.html`. Admin identities are selected by the backend environment variable `ADMIN_EMAILS` (multiple addresses) or the legacy single-address `ADMIN_EMAIL`; there is no public admin sign-up and no hard-coded password.

## Configure the first administrator

1. Choose an email inbox that the store owner controls. Secure that mailbox with its own strong password and multi-factor authentication.
2. Open **Render → ironsole-store-api → Environment**. Add `ADMIN_EMAILS` with the approved addresses separated by commas (lowercase is recommended). For this setup, use the two addresses provided by the store owner, separated by one comma. Do not put this value in frontend JavaScript or commit a real `.env` file. Keep `ADMIN_EMAIL` unset to avoid ambiguity; it remains supported only for older single-admin deployments.
3. Confirm these backend variables are also configured in Render: `JWT_SECRET` (at least 32 random characters), `OTP_HASH_SECRET` (a different value, at least 32 random characters), `BREVO_API_KEY`, and `BREVO_SENDER_EMAIL` (a verified Brevo sender). Keep MongoDB, Brevo and payment secrets on the backend only.
4. Save the environment changes and let Render redeploy the API. Check `https://YOUR-API-HOST/api/health` returns `success: true`.
5. Open the deployed storefront's `/admin.html`. Enter either address listed in `ADMIN_EMAILS`, request the email code, and complete OTP verification. Only allowlisted addresses receive the admin role.

Removing an address from `ADMIN_EMAILS` revokes that administrator's access on their next API request. Each approved address must complete its own fresh OTP login.

## Set inventory before accepting orders

1. In the admin console, open **Inventory**.
2. Search for each product and expand its card.
3. Enter the real available quantity for each size/colour row and select **Save stock**.
4. Reload inventory and verify the total units and low-stock counts.
5. Do not accept orders until the actual stock quantities are entered. Newly seeded variants intentionally start at zero.

Inventory reads and writes are protected by the admin token. The backend remains authoritative and validates stock again when checkout reserves inventory.

## Important limits

- This package supports multiple administrators with equal admin permissions. `ADMIN_EMAILS` accepts comma-, semicolon-, or newline-separated addresses. Do not include spaces as separators; commas are recommended.
- Email OTP depends on a working Brevo API key and a verified sender. The API may be healthy while admin email delivery is not configured.
- This package only updates the project source/configuration. It does not know the owner's preferred admin email and does not change live Render/Vercel settings or deploy automatically.
