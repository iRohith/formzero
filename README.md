<h1 align="center">FormZero</h1>

<div align="center">
  A free, open-source form backend for static sites, self-hosted on Cloudflare Workers + D1
</div>

<br/>

![FormZero Dashboard](media/screenshot.png)

Based on [BohdanPetryshyn/formzero](https://github.com/BohdanPetryshyn/formzero). This fork adds Gmail/SMTP/Resend notifications, spam protection (allowed websites, Turnstile, honeypot, rate limits), encrypted credentials and a single-account lock.

## Features

- **Submit HTML forms** - point a form's `action` at FormZero
- **Submit JSON** - send payloads with `fetch`
- **Unlimited forms and submissions**, dashboard with stats, CSV export
- **Email notifications** - through Gmail (app password), any SMTP server, or [Resend](https://resend.com)
- **Spam protection** - see [Spam protection](#spam-protection-%EF%B8%8F)

Everything fits within Cloudflare's free tier.

<br/>

## Deploy from the Cloudflare dashboard ⚡

Once set up, every push to `main` builds and deploys automatically, and new database migrations are applied as part of the deploy. Steps 1, 3 and 5 are needed only once.

### 1. Create the database

1. Cloudflare dashboard → **Storage & Databases → D1 SQL Database → Create**. Name it `formzero`.
2. Copy its **Database ID** and paste it as `database_id` in [`wrangler.jsonc`](wrangler.jsonc) (replacing the ID that's there).
3. Commit and push.

Or from a terminal: `pnpm exec wrangler d1 create formzero` prints the ID.

### 2. Connect the repository

**Workers & Pages → Create → Import a repository**, pick this repo, then:

| Setting | Value |
|---|---|
| Project name | `formzero` (must match `name` in `wrangler.jsonc`) |
| Root directory | leave empty (repo root) |
| Build command | leave empty |
| Deploy command | `pnpm run deploy` |
| Production branch | `main` |

`pnpm run deploy` builds the app, applies any new migrations to the remote D1 database, then runs `wrangler deploy`. Cloudflare installs dependencies itself, using the pnpm version pinned in `package.json`.

### 3. Let the build touch the database

Applying migrations needs **D1 Edit** permission, which the build's default API token doesn't have. Without it the first build fails at `wrangler d1 migrations apply` with an authentication error.

- **My Profile → API Tokens**, edit the token Workers Builds created (named after the project) and add **Account → D1 → Edit**, then **Retry build** in the Worker's Deployments tab.
- Or create a token from the **Edit Cloudflare Workers** template, add **D1 Edit**, and select it under the Worker's **Settings → Build → API token**.

### 4. Add the variables

Worker → **Settings → Variables and Secrets → Add**:

| Name | Type | Required | Value |
|---|---|---|---|
| `BETTER_AUTH_SECRET` | Secret | yes | A long random string: `openssl rand -hex 32`. Keep it safe: changing it later signs everyone out, invalidates all API keys and erases saved email credentials (you'd re-enter them). |
| `ALLOWED_ORIGINS` | Text | recommended | Websites allowed to submit, comma-separated, no trailing slash, e.g. `https://example.com,https://www.example.com`. Empty means any website. Include the `*.workers.dev` address of your site if you test from it. |
| `TURNSTILE_SECRET_KEY` | Secret | optional | Turnstile widget secret (see below). When set, every submission must carry a valid Turnstile token. |

These are **runtime** variables, not build variables, so they belong here and not under Settings → Build. `keep_vars` in `wrangler.jsonc` keeps them across deploys. Saving them redeploys the Worker; no rebuild is needed.

### 5. Create your account

Open the Worker's URL (`https://formzero.<your-subdomain>.workers.dev`, shown on the Worker's overview) and **sign up straight away**. Only one account can exist: the first signup becomes the admin and further signups are refused.

### 6. Set up a form

1. **Create a form.** Its ID is part of the endpoint: `https://formzero.<your-subdomain>.workers.dev/api/forms/<form-id>/submissions`.
2. Open **Settings** (sidebar, account menu) and **create an API key** under API Keys. Send it with each submission as an `api_key` field, an `X-API-Key` header or `Authorization: Bearer <key>`.
3. In the same Settings dialog, pick **Gmail, SMTP or Resend** for notifications, enter the details and press **Send test email**. The Gmail tab walks you through creating an app password.

The form's **Integration** page shows ready-to-copy HTML and `fetch` examples.

### Custom domain (optional)

Worker → **Settings → Domains & Routes → Add → Custom domain**, e.g. `forms.example.com` (the domain must be on your Cloudflare account). Use that address in your site's form endpoint.

<br/>

## Spam Protection 🛡️

- **Allowed websites** - Set `ALLOWED_ORIGINS` to your site's address (comma-separated for several, e.g. `https://example.com,https://www.example.com`). Submissions from other websites are refused.
- **Turnstile** - Dashboard → **Turnstile → Add widget**: add your site's hostnames and choose **Invisible** to hide it completely. Put the **secret key** in `TURNSTILE_SECRET_KEY` (step 4) and the **site key** in your website. Every submission then needs a valid token in `cf-turnstile-response`, which the [Turnstile widget](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/) adds to HTML forms by itself; for `fetch` submissions, send it as a field or a `CF-Turnstile-Response` header. When `ALLOWED_ORIGINS` is set, tokens must also come from those sites. Invisible mode requires mentioning Cloudflare's [Turnstile Privacy Addendum](https://www.cloudflare.com/turnstile-privacy-policy/) in your privacy policy.
- **Honeypot** - Add a hidden `_gotcha` field to your form. People leave it empty; bots fill it in, get a normal-looking success and nothing is stored.
- **Rate limits** - 60 submissions per minute per visitor IP, 10 login attempts per minute and 5 test emails per minute, using Cloudflare's rate limiting (see `wrangler.jsonc`). Each limiter's `namespace_id` must be unique in your Cloudflare account; change them if another Worker already uses 1001–1003.
- **Size limits** - Up to 100 fields and 64 KB per submission.

Saved SMTP passwords and Resend API keys are encrypted in the database and never sent back to the browser.

<br/>

## Local development

Needs Node 20+ and pnpm 10 (`corepack enable` picks the pinned version).

```bash
pnpm install
cp .dev.vars.example .dev.vars   # set BETTER_AUTH_SECRET to any random string
pnpm migrate                     # create the local D1 database
pnpm dev                         # http://localhost:5173
```

| Command | What it does |
|---|---|
| `pnpm dev` | Dev server with a local D1 database |
| `pnpm lint` | Oxlint |
| `pnpm run typecheck` | Generates types, then `tsc` |
| `pnpm build` | Production build |
| `pnpm run deploy` | Build, migrate the remote database, deploy (what Cloudflare runs on push) |

For Turnstile locally, use Cloudflare's test keys: secret `1x0000000000000000000000000000000AA` always passes, `2x0000000000000000000000000000000AA` always fails.

### Database changes

Add a new numbered file to `migrations/` (e.g. `0010_something.sql`); never edit one that has already been deployed. `pnpm migrate` applies it locally, and the next push applies it to production.

<br/>

## Troubleshooting

| Symptom | Fix |
|---|---|
| Build fails at `d1 migrations apply` with an authentication or permission error | The build token lacks D1 Edit (step 3). |
| Build fails with "Couldn't find a D1 DB" or a database ID error | `database_id` in `wrangler.jsonc` isn't the ID of a database in your account (step 1). |
| Build warns that the Worker name doesn't match | The project name must equal `name` in `wrangler.jsonc` (`formzero`). |
| Submissions fail with "Submission Not Allowed" / "Submissions from this website aren't allowed" (403) | Add the site's exact origin (scheme + host, no path or trailing slash) to `ALLOWED_ORIGINS`. |
| Submissions fail with "Verification Failed" (403) | The site key and `TURNSTILE_SECRET_KEY` belong to different widgets, or the site's hostname isn't listed on the widget. The reason is logged: Worker → Logs. |
| Saved email settings show as empty | `BETTER_AUTH_SECRET` changed; enter the credentials again. |
| "Only one account is allowed" on signup | An account already exists. To start over, delete the row in D1 → `formzero` → `user` table. |

<br/>

## Tech Stack 🛠️

- **[Cloudflare Workers](https://workers.cloudflare.com/)** + **[D1](https://developers.cloudflare.com/d1/)**
- **[React Router v7](https://reactrouter.com/)**
- **[Tailwind CSS](https://tailwindcss.com/)** + **[shadcn/ui](https://ui.shadcn.com/)**

<br/>

## License

MIT
