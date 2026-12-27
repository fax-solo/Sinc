# Sinc telemetry Worker

Zero-cost install diagnostics for the Sinc Android app: a Cloudflare Worker in
front of a D1 database, plus a small admin dashboard. No VPS, no server to
maintain.

Every online install reports here when the build has `config.telemetryEndpoint`
set. It cannot be switched off, so any install can be blocked. The app says this
in a one-time notice and in Settings > Security.

## What is collected

- a random installation id generated on device
- app version and event timestamps (`install`, `open`, `update`)
- the self-declared profile username (unverifiable, editable, optional)

Never collected: listening history, search text, downloaded file names, lyrics,
location, contacts or playback content.

The dashboard can block an install id. A blocked app shows "You have been blocked"
at its next check: when it is opened or brought back, at most once an hour. Blocking is advisory for a sideloaded offline APK – it cannot
stop someone who stays offline or reinstalls.

## Deploy (free tier)

```bash
npm install -g wrangler
wrangler login

# 1. Create the database and copy the id into wrangler.toml
wrangler d1 create sinc-telemetry

# 2. Apply the schema
wrangler d1 execute sinc-telemetry --file=schema.sql --remote

# 3. Admin token for the dashboard (long and random, e.g. from a password manager)
wrangler secret put ADMIN_TOKEN

# 4. Deploy
wrangler deploy
```

Then set the endpoint in the app:

```ts
// apps/mobile/src/app/config.ts
telemetryEndpoint: 'https://sinc-telemetry.<your-subdomain>.workers.dev',
```

Rebuild the APK.

## Dashboard

Open `https://<worker-url>/admin` and sign in with the admin token. It becomes a
7-day cookie that page scripts cannot read; the token itself is never stored in
the browser. Five wrong tries lock that address out for 15 minutes. To sign out
every device, change the token with `wrangler secret put ADMIN_TOKEN`.

You get:

- one row per install id: username, app version, last seen, blocked state
- **Block / Unblock** per install (the app re-checks at launch and on foreground)
- event counts per install
- accounts and shared playlists (from `infra/links`), with **Block**, **Delete** and
  **Remove**. Blocking an account also blocks the phones signed in to it. What an
  account saved is never shown.

## API

| Method | Path                 | Auth              | Purpose                          |
| ------ | -------------------- | ----------------- | -------------------------------- |
| POST   | `/events`            | none (install id) | App sync batch                   |
| GET    | `/status?installId=` | none              | Blocklist verdict                |
| GET    | `/admin`             | none              | Dashboard page                   |
| POST   | `/admin/login`       | admin token       | Start a session                  |
| POST   | `/admin/logout`      | none              | End it                           |
| GET    | `/admin/installs`    | session           | List installs                    |
| GET    | `/admin/stats`       | session           | Totals and charts                |
| POST   | `/admin/block`       | session           | `{ installId, blocked, reason }` |
| GET    | `/admin/online`      | session           | Accounts and shared playlists    |
| POST   | `/admin/account/*`   | session           | `block` or `delete`, `{ id }`    |
| POST   | `/admin/link/delete` | session           | `{ id }`                         |
| GET    | `/health`            | none              | Health check                     |

## Free-tier notes

At a hobby app's scale this fits comfortably in Cloudflare's free Workers + D1
allowance. If it ever grows, add rate limiting (Workers KV / D1 counters) and a
retention job (`DELETE FROM events WHERE received_at < ...`).

## Updating an existing deployment

Apply the schema first (it only adds what is missing), then deploy:

```bash
npx wrangler d1 execute sinc-telemetry --file=schema.sql --remote
npx wrangler deploy
```

## Limits worth knowing

- An install id changes after a full uninstall/reinstall or clearing app data, which
  also gets around a block, unless the person signs in to a blocked account.
- Usernames are self-declared and can be empty or fake.
- Devices that never connect stay invisible forever.
- A block cannot be enforced on an offline, already-installed APK.
