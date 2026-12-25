# Migration plan

## What the existing project is
| Part | What it does |
|---|---|
| `web/setup.php` | One-time installer. Writes `index.php` (the whole app), `index.html` and a SQLite file, then deletes itself. |
| `index.php` | Login page, dashboard, and API: `?api=ingest`, `live`, `stats`, `export`; `?logout=1`. |
| Database | SQLite, one table `metrics`, two indexes. No MySQL. |
| Accounts | A single dashboard password (bcrypt) with a PHP session. No usernames, no user table. |
| Plugin | `infdupe-analytics-1.1.1.jar` POSTs JSON over HTTPS with an `X-API-Key` header, adding `?api=ingest` to `api-url`. |

The upload is named InfDupe Analytics and is branded spudmc.com; nothing in it says TickMC. Names and design are kept exactly.

## Mapping
| PHP | New |
|---|---|
| HTML/CSS/JS inside `index.php` | `frontend/` (CSS copied verbatim) |
| API routes | `worker/src/index.js`, same query strings, JSON fields, status codes and error names |
| SQLite | D1, same `metrics` columns |
| Plugin | **Same JAR.** Only `config.yml` changes. |

## Changes that the new hosting forces
1. **Login token instead of cookie.** github.io and workers.dev are different sites, and browsers block such cookies. New routes: `?api=login`, `?api=logout`, `?api=health`. Sessions live in D1, end after 1 hour idle or 12 hours, and end when the tab closes.
2. **Password hash is PBKDF2 (50,000 iterations), not bcrypt.** bcrypt needs far more than the Free plan's 10 ms CPU per request. You can reuse the same password. This is weaker than current recommendations, so use a long one. 10 failures in 15 minutes from one address are blocked.
3. **Summary tables** (`servers`, `gaps`, `rollup`), kept up to date by a database trigger. A direct port would exceed D1 Free's 5 million rows read per day.
4. **CSV export downloads in pages** and the browser joins them into one file.
5. **Security headers.** Pages cannot set headers, so the content policy is a meta tag and framing is blocked by script.
6. **No default password.** Without the secret, login is refused.
7. 24h/7d/30d/all charts can differ very slightly at the edges of the window, and "All time" may pick a slightly different bucket size.

## Free plan limits (checked December 2026)
- Workers: 100,000 requests/day, 10 ms CPU each. One server plus one open dashboard uses roughly 15,000 requests/day.
- D1: 100,000 rows written/day, 5 million read/day, 500 MB per database. One server at 30 s intervals writes about 25,000 rows/day.
- Leaving "7 days" or "All time" open all day on a large history can use a lot of the read allowance. Check D1 metrics.

## Stages (the PHP site stays live until stage 6 passes)
1. Test locally. 2. Create D1 and deploy the Worker. 3. Deploy Pages. 4. Test the live stack.
5. Import history. 6. Point the plugin at the Worker and watch for 48 hours.
7. Only then retire the PHP files (keep a backup). 8. Custom domain, any time later.

**Rollback:** put the old `api-url` and `api-key` back in `config.yml` and run `/infdupe reload`.

## Already tested before delivery
In the local Workers runtime: 18 API checks; a side-by-side comparison with your PHP app on 25,522 generated rows (live data and outages matched, hourly averages within 0.02, CSV identical apart from row ids); login, ranges, CSV and logout in a headless browser.

**Not tested:** your real Cloudflare and GitHub accounts, your real database, and the JAR on a running server.
