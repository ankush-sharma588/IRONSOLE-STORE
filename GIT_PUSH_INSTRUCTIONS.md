# Apply the IronSole complete update

This update fixes the disappearing catalogue, supports multiple allowlisted admin emails, tightens admin-session checks, and documents first-admin/inventory setup. The project ZIP contains the complete source tree; the separate `.patch` contains only the changes relative to the exact ZIP supplied as the baseline.

## Recommended: update from the complete ZIP

1. Clone or open `https://github.com/ankush-sharma588/IRONSOLE-STORE` and make sure you are in the repository root.
2. Back up any uncommitted changes.
3. Extract `IRONSOLE_STORE_FIXED_COMPLETE.zip`.
4. Overlay the contents of its `IRONSOLE_STORE/` folder onto the repository root.
5. Check `git status --short` and ensure no real `.env` file or credentials are staged.
6. Run the checks below, then commit and push normally.

### macOS / Linux / Git Bash

```bash
git switch main
git pull --ff-only origin main
mkdir -p /tmp/ironsole-fixed
unzip -o /path/to/IRONSOLE_STORE_FIXED_COMPLETE.zip -d /tmp/ironsole-fixed
cp -a /tmp/ironsole-fixed/IRONSOLE_STORE/. .
git status --short
node --check public/js/sheo-experience.js
node --check public/js/utils.js
(cd backend && npm run check)
```

### Windows PowerShell

```powershell
git switch main
git pull --ff-only origin main
Expand-Archive -Force .\IRONSOLE_STORE_FIXED_COMPLETE.zip .\ironsole-fixed
Get-ChildItem -Force .\ironsole-fixed\IRONSOLE_STORE | Copy-Item -Destination . -Recurse -Force
git status --short
node --check .\public\js\sheo-experience.js
node --check .\public\js\utils.js
Set-Location backend; npm run check; Set-Location ..
```

## Optional: apply the separate PATCH

Use the patch only if your current Git working tree exactly matches the contents of the uploaded `IRONSOLE_STORE_ENV_BUILD_READY(1).zip` archive, with the `IRONSOLE_STORE/` contents at the repository root. Copy `IRONSOLE_STORE_FIXED_UPDATE.patch` to the repository root, then run:

```bash
git apply --check IRONSOLE_STORE_FIXED_UPDATE.patch
git apply IRONSOLE_STORE_FIXED_UPDATE.patch
git status --short
```

If `git apply --check` fails, stop and use the complete ZIP overlay instead. Do not force-apply the patch.

## Build and deploy

The root build expects `API_BASE_URL` in Vercel Project Settings → Environment Variables. The existing Vercel build command is `npm run build`, output directory `dist`. Run `npm run build` locally after copying `.env.example` to `.env` and setting `API_BASE_URL`; never commit `.env`.

The backend runs from `backend/` on Render. See `ADMIN_SETUP.md` and `README_DEPLOYMENT.md` for Render environment setup. **Set `ADMIN_EMAILS` to the comma-separated approved administrator addresses in Render** and ensure Brevo OTP delivery is configured. The project source supports multiple approved administrators; the value belongs only in the Render backend service environment, not in frontend code or Git.

After verification:

```bash
git add -A
git status --short
git commit -m "Fix IronSole catalogue visibility and admin setup"
git push origin main
```

Do not use `git push --force` to bypass a rejected push. This package does not push code or change live Vercel/Render settings automatically.
