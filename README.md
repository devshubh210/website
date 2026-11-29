# Shubh portfolio (Cloudflare Workers)

A portfolio site with a real admin panel. You can add tools by **uploading a ZIP**, **importing a ZIP or GitHub repo from a link**, or **linking to a tool hosted elsewhere**. Everything on the Tools, Skills, About and Contact pages comes from a database, so nothing is fake or hard-coded.

## What is where

| Path | What it does |
| --- | --- |
| `public/` | The website (HTML, CSS, JS). Served as static assets. |
| `src/worker.js` | Backend: API, login, ZIP unpacking, serving uploaded tools. No dependencies. |
| `wrangler.jsonc` | Worker config. Binds a **D1** database (`DB`) and an **R2** bucket (`BUCKET`). |
| `test/` | `npm test` runs 40 checks against the backend with in-memory D1 and R2. |

## Deploy (Git-connected Workers)

1. Push this folder to your GitHub repo (replace the old files) and let Workers Builds redeploy. The build command is empty and the deploy command is `npx wrangler deploy`.
2. Wrangler (4.45 or newer) creates the **D1 database** and **R2 bucket** from `wrangler.jsonc` on the first deploy. If your build log says it could not, create them yourself:
   - Cloudflare dashboard > Storage & databases > **D1** > Create database, name it `shubh-portfolio-db`, then add its `"database_id": "..."` to the `d1_databases` entry.
   - Storage & databases > **R2** > Create bucket named `shubh-portfolio-files`.
   - R2 needs to be enabled on your account once (it has a free tier).
3. Open your Worker > **Settings > Variables and Secrets** > add a **Secret** named `ADMIN_PASSWORD` with a long password. Optional: add `SESSION_SECRET` (any long random text) so changing the password does not matter for signing.
4. Redeploy, then open `https://YOUR-WORKER.workers.dev/admin` and log in.

Database tables are created automatically on the first request.

## Using the admin panel (`/admin`)

- **Add tool > Upload a ZIP**: any static web tool (HTML, JS, CSS, images, wasm). The ZIP must contain an `index.html`. A top-level folder is stripped automatically, so a GitHub "Download ZIP" works as is. Limits: 25 MB ZIP, 1000 files, 80 MB unpacked.
- **Add tool > Import from a link**: paste a public GitHub repo link (`https://github.com/you/repo`, or a `/tree/branch` link) or any direct `.zip` URL. It is downloaded once and hosted from your R2 bucket.
- **Add tool > External link**: for tools living on another site. Tick "Show inside my site" to open it in a frame (only works if that site allows framing).
- Each tool has a category, tags, optional thumbnail, **Live / Draft** switch, **Featured**, and a real open counter.
- **Edit** lets you change details or replace the files with a new ZIP. **Delete** removes the files from R2 too.
- **Skills**, **Settings** (GitHub link, Telegram link, About text, Contact intro) and **Backup** (JSON export) are in the other tabs.

Hosted tools open at `/t/<tool-name>/` and in a viewer at `/tool?t=<tool-name>`.

## Security notes

- Login uses a signed, `HttpOnly`, `Secure`, `SameSite=Strict` cookie that lasts 7 days. Write requests from other sites are rejected. Failed logins are slowed and limited.
- Uploaded tools are treated as untrusted code. They are served with a CSP `sandbox` header, so they cannot read your cookies or call the admin API. The side effect: sandboxed tools cannot use `localStorage` or cookies. For code you wrote yourself, tick **Trusted tool** when editing it.
- For extra protection add a Cloudflare **Access** policy or a rate limiting rule for `/admin` and `/api/login`.
- Not supported: password-protected ZIPs and ZIP64 archives. Tools that need a server (Node, PHP, a database) cannot be hosted here, only static ones. Link to those with an external link.

## Run locally

```
npm install
npx wrangler dev          # real local D1 and R2; create .dev.vars with ADMIN_PASSWORD=your-password
npm test                  # backend checks, no install needed beyond Node 22
node --no-warnings test/dev-server.mjs   # quick preview with in-memory data, password: s3cret-pass
```
