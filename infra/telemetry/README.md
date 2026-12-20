# Sinc telemetry Worker

Zero-cost install diagnostics for the Sinc Android app: a Cloudflare Worker in
front of a D1 database, plus a small admin dashboard. No VPS, no server to
maintain.

The app is fully offline. It only talks to this Worker when **both**:

1. the user enables **Install diagnostics** in Settings, and
2. the app build has `config.telemetryEndpoint` set.

## What is collected

- a random installation id generated on device
- app version and event timestamps (`install`, `open`, `update`)
- the self-declared profile username (unverifiable, editable, optional)

Never collected: listening history, search text, downloaded file names, lyrics,
location, contacts or playback content.

Opting out deletes the queued events on the device. The dashboard can block an
install id; blocked apps show an "Access disabled" screen the next time they can
reach this Worker. Blocking is advisory for a sideloaded offline APK – it cannot
stop someone who stays offline or reinstalls.

## Deploy (free tier)

```bash
npm install -g wrangler
wrangler login

# 1. Create the database and copy the id into wrangler.toml
wrangler d1 create sinc-telemetry

# 2. Apply the schema
wrangler d1 execute sinc-telemetry --file=schema.sql --remote

# 3. Admin token for the dashboard (choose a long random value)
wrangler secret put ADMIN_TOKEN

# 4. Deploy
wrangler deploy
```

Then set the endpoint in the app:

```ts
// apps/mobile/src/app/config.ts
telemetryEndpoint: 'https://sinc-telemetry.<your-subdomain>.workers.dev',
```

Rebuild the APK. Nothing is sent until a user enables the toggle.

## Dashboard

Open `https://<worker-url>/admin`, paste the admin token, and you get:

- one row per install id: username, app version, last seen, blocked state
- **Block / Unblock** per install (the app re-checks at launch and on foreground)
- event counts per install

## API

| Method | Path                 | Auth              | Purpose                          |
| ------ | -------------------- | ----------------- | -------------------------------- |
| POST   | `/events`            | none (install id) | App sync batch                   |
| GET    | `/status?installId=` | none              | Blocklist verdict                |
| GET    | `/admin`             | none              | Dashboard page                   |
| GET    | `/admin/installs`    | Bearer            | List installs                    |
| POST   | `/admin/block`       | Bearer            | `{ installId, blocked, reason }` |
| GET    | `/health`            | none              | Health check                     |

## Free-tier notes

At a hobby app's scale this fits comfortably in Cloudflare's free Workers + D1
allowance. If it ever grows, add rate limiting (Workers KV / D1 counters) and a
retention job (`DELETE FROM events WHERE received_at < ...`).

## Limits worth knowing

- An install id changes after a full uninstall/reinstall or clearing app data.
- Usernames are self-declared and can be empty or fake.
- Devices that never connect stay invisible forever.
- A block cannot be enforced on an offline, already-installed APK.
