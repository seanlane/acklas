# frontend

React + Vite + MapLibre chart for Acklas. Polls the CDN snapshot (`unified-state.json`) and uses the Go API for Territory / Faction score pages.

## Local

```bash
npm install
npm start
```

Copy `.env.example` to `.env.development` for local Vite. Staging and production pins live in `.env.staging` and `.env.production` (`VITE_*` public URLs only).

## Cloudflare Pages

Project: `acklas`. Leave its dashboard environment variables empty; they override the `.env.*` files.

| Setting | Value |
| --- | --- |
| Root directory | `frontend` |
| Build command | `if [ "$CF_PAGES_BRANCH" = main ]; then npm run build; else npm run build:staging; fi` |
| Build output directory | `dist` |
| Production branch | `main` |
| Preview branches | `staging` |
| Node | see repo-root `.node-version` |

| Env | Origin |
| --- | --- |
| Production | `https://acklas.com` |
| Staging | `https://dev.acklas.com` |

`/claim*` on both origins is a claim-worker route and never reaches Pages.

### Direct upload

```bash
npm run deploy           # --branch main → production
npm run deploy:staging   # --branch staging
```

Omitting `--branch` aliases the current git branch as a Pages preview, not Production.
