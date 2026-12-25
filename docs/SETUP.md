# Setup guide

**YOU** = something only you can do. Everything in the repository is already written; you edit two values.
"Terminal" means PowerShell on Windows or Terminal on macOS/Linux, on your own computer (not the Minecraft console).

## 0. Install tools (YOU)
1. Create accounts at github.com and dash.cloudflare.com (verify both emails).
2. Install **Node.js 24 LTS** (nodejs.org), **Git** (git-scm.com) and **GitHub CLI** (cli.github.com).
3. Unzip the project. In a terminal, `cd` into the `tickmc-analytics` folder.

Test: `node -v` shows v24 or newer, and `git --version` and `gh --version` print versions.

## 1. Test on your computer
```
cd worker
npm ci
node ../scripts/secrets.mjs key
node ../scripts/secrets.mjs hash
```
Save both outputs in a password manager. The first is your **API key**, the second your **password hash**.
Create a file `worker/.dev.vars` (never committed) containing, with your own values:
```
API_KEY=paste the key
DASHBOARD_PASSWORD_HASH=paste the hash
ALLOWED_ORIGINS=http://localhost:5500
```
Then:
```
npx wrangler d1 migrations apply tickmc-analytics --local
npx wrangler dev
```
Leave it running. In a second terminal, in `worker`:

PowerShell:
```
$env:API_URL="http://localhost:8787"; $env:API_KEY="your key"; $env:PASSWORD="your password"; npm run smoke
```
macOS/Linux:
```
API_URL=http://localhost:8787 API_KEY='your key' PASSWORD='your password' npm run smoke
```
**Pass:** `All checks passed`. To see the dashboard, in a third terminal in `frontend`: `npx --yes http-server -p 5500`, then open http://localhost:5500 and sign in. Stop servers with Ctrl+C.

## 2. Cloudflare (YOU)
In `worker`:
```
npx wrangler login
npx wrangler whoami
```
A browser opens: click **Allow**. Note the **Account ID** that `whoami` prints.
```
npx wrangler d1 create tickmc-analytics
```
If it offers to add the binding to your config, answer **No**. Copy the `database_id`.

**Edit `worker/wrangler.jsonc`** (the two `EDIT` lines):
- `database_id`: the value you copied.
- `ALLOWED_ORIGINS`: `https://yourname.github.io`, lowercase, no repository name, no final slash.

Create the tables and deploy:
```
npx wrangler d1 migrations apply tickmc-analytics --remote
npx wrangler deploy
```
Answer **yes** to prompts. On a first Worker you are asked to pick a `workers.dev` subdomain (or set it at dashboard > **Workers & Pages**). Copy the printed URL, `https://tickmc-analytics-api.SOMETHING.workers.dev`. That is your **Worker URL**.

Set the two secrets (paste at each prompt):
```
npx wrangler secret put API_KEY
npx wrangler secret put DASHBOARD_PASSWORD_HASH
```
Dashboard checks: **Workers & Pages > tickmc-analytics-api > Settings > Variables and Secrets** lists both secrets and `ALLOWED_ORIGINS`; **Bindings** lists D1 as `DB`. **Storage & Databases > D1 > tickmc-analytics** shows the tables. No other settings need changing.

**Test:** open `WORKER_URL/?api=health`. All three values must be `true` (allow a minute). Then run the smoke test from step 1 with `API_URL` set to the Worker URL. All checks must pass.

Remove the test data:
```
npx wrangler d1 execute tickmc-analytics --remote --command "DELETE FROM metrics WHERE server_id='smoke-test'; DELETE FROM rollup WHERE server_id='smoke-test'; DELETE FROM servers WHERE server_id='smoke-test'; DELETE FROM gaps WHERE server_id='smoke-test';"
```

## 3. GitHub repository and upload (YOU)
In the `tickmc-analytics` folder (`cd ..`):
```
gh auth login
```
Choose GitHub.com, HTTPS, Yes, Login with a web browser. If Git has never been used here:
```
git config --global user.name "Your Name"
git config --global user.email "you@example.com"
```
Then:
```
git init -b main
git add .
git status
```
**Check:** no `.dev.vars`, `.db` or `node_modules` in the list. Then:
```
git commit -m "Cloudflare and GitHub Pages version"
gh repo create tickmc-analytics --public --source . --remote origin
```
Do not push yet. GitHub Pages on a free account needs a public repository; it holds no secrets. This is a new repository, so an existing Pages site is not touched. (Use the commands, not web upload, which easily misses the `.github` folder.)

## 4. GitHub settings (YOU)
Create a Cloudflare token: Cloudflare dashboard > profile icon > **My Profile > API Tokens > Create Token** > template **Edit Cloudflare Workers** > **Use template**. Under Permissions click **+ Add more**: **Account | D1 | Edit**. Under Account Resources select your account. Under Zone Resources select **All zones from an account** and your account. **Continue to summary > Create Token**. Copy it (shown once).

On github.com, in the repository:
1. **Settings > Pages > Build and deployment > Source: GitHub Actions**.
2. **Settings > Secrets and variables > Actions > Secrets tab > New repository secret**, twice: `CLOUDFLARE_API_TOKEN` (the token) and `CLOUDFLARE_ACCOUNT_ID` (the Account ID).
3. Same page, **Variables tab > New repository variable**: `API_URL` = your Worker URL.

## 5. Deploy with GitHub Actions
```
git push -u origin main
```
**Test:** in the **Actions** tab, "Deploy Worker" and "Deploy Pages" turn green. If one failed, open it to read the red step, fix, then **Re-run all jobs**.
Open `https://yourname.github.io/tickmc-analytics/`.
- Sign in; a wrong password says "Invalid password."
- With no data yet, cards show dashes and Status shows "No data".
- Log out returns to the login page.

"Cannot reach the API" means `API_URL` or `ALLOWED_ORIGINS` is wrong. After fixing `API_URL`, run Actions > Deploy Pages > **Run workflow**.

Later changes: `git add . && git commit -m "change" && git push` (PowerShell 5: run the three separately).

## 6. Import your history (optional, do before step 7)
1. YOU: from your web host, download the whole `infdupeanalytics/data/` folder (the `.db` plus any `-wal` and `-shm` files; they belong together). Put it in a new folder `old-data` **outside** the repository.
2. In the repository folder (use your real file name):
```
node scripts/export-sqlite.mjs ../old-data/infdupe-analytics.db
```
To import only recent history, add a number of days, for example `30`.
3. In `worker`, run once per file, in order:
```
npx wrangler d1 execute tickmc-analytics --remote --file ../import/part-0001.sql
```
Each sample costs about 8 row writes, so **Free allows about one 10,000-row file per day**. For a long history, import fewer days, spread it out, or use Workers Paid (from $5/month) for the import. Never run the same file twice.

**Test:**
```
npx wrangler d1 execute tickmc-analytics --remote --command "SELECT server_id, COUNT(*), MIN(recorded_at), MAX(recorded_at) FROM metrics GROUP BY server_id"
```
Compare with the old dashboard. Then delete the `import` folder.

## 7. Switch the Minecraft plugin (YOU)
Keep a copy of `plugins/InfDupeAnalytics/config.yml`. Change only:
```
api-url: "WORKER_URL/index.php"
api-key: "your API key"
```
Keep `server-id` the same as before. In the server console: `infdupe reload`. To see each send, set `debug: true`, reload, look for HTTP 201, then set it back.

**Test:** within two intervals the dashboard shows Online. Watch live logs with `npx wrangler tail` (in `worker`). Check D1 > Metrics after a day. The pause between export and switch will appear as one downtime entry.

The old database stops receiving data now. After 48 good hours, back up the PHP folder, then delete it from the host if you wish.

## 8. Custom domain later (YOU)
The plugin talks to the workers.dev URL, so adding a dashboard domain cannot interrupt it. Use a **new subdomain** such as `analytics.yourdomain.com`; do not change the root record, A records or SRV records your website or players use.
1. GitHub profile **Settings > Pages > Add a domain**, and add the TXT record it shows (protects against takeover).
2. Add `"https://analytics.yourdomain.com"` to `ALLOWED_ORIGINS`, comma-separated after the github.io origin. Commit, push, wait for green.
3. At your current DNS provider add: **CNAME**, name `analytics`, target `yourname.github.io`. On Cloudflare DNS set it to **DNS only**. No nameserver change is needed.
4. Repository **Settings > Pages > Custom domain**: enter the subdomain, Save, and when the check passes tick **Enforce HTTPS**.
5. Test sign-in on the new address.

If your `yourname.github.io` site already has its own custom domain, this project is served under that domain, so use that origin in `ALLOWED_ORIGINS`.

An `api.yourdomain.com` address is optional. It requires your domain's DNS to be on Cloudflare, which means moving nameservers and copying every record first (Minecraft records must be DNS only). If you do: Worker > **Settings > Domains & Routes > Add > Custom domain**, keep workers.dev enabled, change `API_URL`, redeploy Pages, and update the plugin last.

## Upkeep
- **New password:** run the `hash` command, then `npx wrangler secret put DASHBOARD_PASSWORD_HASH`, then `npx wrangler d1 execute tickmc-analytics --remote --command "DELETE FROM sessions"`.
- **New API key:** `npx wrangler secret put API_KEY`, update `config.yml`, `infdupe reload`.
- **Backup:** `npx wrangler d1 export tickmc-analytics --remote --output=backup.db.sql` (keep it out of the repository).

## Troubleshooting
| Symptom | Fix |
|---|---|
| Plugin logs 401 | `api-key` and the `API_KEY` secret differ |
| Plugin logs 503 | Secret missing or under 32 characters |
| Login shows server error, logs say CPU limit (1102) | Lower 50000 in `scripts/secrets.mjs` (e.g. 30000), make a new hash |
| Actions Worker job: authentication error | Check the token permissions and Account ID |
| Pages job: "Set the repository variable API_URL" | Add the variable (step 4) |

## Optional: show the Busiest hours bars
They are invisible in the PHP version too, because some CSS colours are never defined. To fix, add to `frontend/styles.css`:
```
:root { --accent: #ff7a00; --bg-card: #101010; --border: #242424; --border-strong: #2c2c2c; --text-muted: #8b8b8b; }
```
This also gives those panels their intended boxes.
