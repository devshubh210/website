# Shubh portfolio

A static portfolio site for Cloudflare Workers. **No database, no storage bucket, no secrets.** The admin page at `/admin` saves your tools, skills and settings straight into this GitHub repo, and Cloudflare publishes each change automatically.

## Put it online (one time)

1. Replace the files in your GitHub repo with the contents of this folder (the `public` folder, `wrangler.jsonc` and this file).
2. Cloudflare redeploys by itself. Your site is live.
   - `"name"` in `wrangler.jsonc` must match your Worker's name (it is `website`).
   - Build command: leave empty. Deploy command: `npx wrangler deploy`.

## Connect the admin (one time per browser)

1. Open `https://YOUR-SITE.workers.dev/admin`.
2. Create a GitHub token at <https://github.com/settings/personal-access-tokens/new>:
   - **Repository access**: Only select repositories, then pick this repo.
   - **Permissions > Repository permissions > Contents**: Read and write.
3. Back in the admin, enter `your-name/your-repo`, the branch (usually `main`) and the token, then press **Connect**.

The token stays in that browser only and can change this one repo and nothing else. **Disconnect** removes it.

## Adding tools

- **Upload a ZIP**: any static web tool (HTML, JS, CSS, images, wasm). It needs an `index.html`. A top-level folder is removed automatically, so a GitHub "Download ZIP" works as it is. Limits: 25 MB ZIP, 1000 files, 80 MB unpacked.
- **Import from a link**: a public GitHub repo link or a direct `.zip` link. The ZIP is downloaded in your browser, then saved into the repo. Some sites block that download; if so, save the ZIP and upload it.
- **External link**: for tools that live on another site. Optionally show it inside a frame on your site (works only if that site allows framing).

Each tool has a category, tags, optional thumbnail, **Live / Draft** switch and **Featured**. **Edit** changes details or replaces the files. **Delete** removes the files from the repo (they stay in GitHub history).

Everything is saved as a commit, so changes appear on the live site about a minute later, and any change can be undone from GitHub.

## Where things are stored

| Path | What it holds |
| --- | --- |
| `public/tools/<name>/` | Files of each uploaded tool |
| `public/thumbs/` | Tool thumbnails |
| `public/data/tools.json` | The tool list |
| `public/data/site.json` | Skills, GitHub and Telegram links, About text |
| `public/_headers` | Runs uploaded tools in a sandbox |

You can also edit these files by hand on GitHub.

## Safety

- Uploaded tools run in a sandbox (`Content-Security-Policy: sandbox`), so they cannot read your admin token or touch this site. Side effect: a sandboxed tool cannot use `localStorage` or cookies.
- Only static tools can be hosted (no Node, PHP or databases). Use an external link for those.
- Anyone can open `/admin`, but it does nothing without your token. Keep the token private; revoke it any time at github.com/settings/personal-access-tokens.
- The repo must be where Cloudflare deploys from; a private repo works fine.
