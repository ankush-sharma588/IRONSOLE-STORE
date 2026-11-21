# Apply the IronSole update and push `main`

This is the safest route when you want the entire audited source tree updated, rather than relying on a patch matching an unknown local checkout.

## 1. Before you start

- Make sure you have the correct GitHub repository cloned locally: `https://github.com/ankush-sharma588/IRONSOLE-STORE`.
- Open a terminal in the repository root (the directory containing `.git`).
- Save any uncommitted work elsewhere. The copy step below overwrites files with the updated package.
- Do not create or commit a real `.env` file. `.env` is ignored by `.gitignore`.

## 2. Update from the ZIP

### macOS / Linux / Git Bash

```bash
git switch main
git pull --ff-only origin main

# Extract the ZIP into a temporary folder.
mkdir -p /tmp/ironsole-update
unzip -o /path/to/IRONSOLE_STORE_ENV_BUILD_READY.zip -d /tmp/ironsole-update

# Overlay the project files onto the repository root.
cp -a /tmp/ironsole-update/IRONSOLE_STORE/. .

# Confirm no private environment file is staged.
git status --short
```

Replace `/path/to/IRONSOLE_STORE_ENV_BUILD_READY.zip` with the ZIP's actual location.

### Windows PowerShell

```powershell
git switch main
git pull --ff-only origin main

Expand-Archive -Force .\IRONSOLE_STORE_ENV_BUILD_READY.zip .\ironsole-update
Get-ChildItem -Force .\ironsole-update\IRONSOLE_STORE | Copy-Item -Destination . -Recurse -Force

git status --short
```

## 3. Configure Vercel before deployment

In Vercel → your `ironsole-store` project → **Settings → Environment Variables**, add:

- **Name:** `API_BASE_URL`
- **Value:** `https://ironsole-store-api-shs9.onrender.com`
- **Environment:** Production (add Preview only if you plan to deploy preview builds)

This URL is public browser configuration; it is not an API key. Keep MongoDB, Brevo, Razorpay and signing secrets in Render only.

For local build verification, create a local `.env` from `.env.example` and run `npm run build`. Do not stage `.env`.

## 4. Commit and push

```bash
git add -A
git status --short
git commit -m "Update IronSole audited checkout and env-based deployment"
git push origin main
```

Do not use `git push --force` to work around a rejected push. If Git reports that the remote has new commits, fetch/pull and resolve the history first. Vercel should build from the pushed `main` branch.

## 5. Apply the PATCH instead (optional)

`IRONSOLE_AUDITED_CART_AND_ENV_BUILD.patch` is a Git patch whose base is the earlier uploaded `IRONSOLE_AUDITED_CART_FIXES(1).zip` snapshot, with its `IRONSOLE_STORE/` folder contents copied to the repository root. It includes both the later audited cart/checkout changes from the FINAL archive and the environment-based frontend build wiring.

Only use it when your checked-out files match that baseline:

```bash
git apply --check /path/to/IRONSOLE_AUDITED_CART_AND_ENV_BUILD.patch
git apply /path/to/IRONSOLE_AUDITED_CART_AND_ENV_BUILD.patch
git status --short
```

Then run the commit/push commands in section 4. If `git apply --check` fails, stop and use the full ZIP overlay route above; do not force-apply the patch.
