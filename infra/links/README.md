# Sinc online

A small Cloudflare Worker (free plan) with a D1 database, `sinc-online`:

- the pages behind links people share from the app,
- playlists shared by link, and
- optional accounts that keep playlists, likes, follows, profile and settings.

## Pages

With Sinc installed, Android opens a link in the app. Without it, the page shows
the cover and name with a button to get Sinc.

| Path                                   | Page                                 |
| -------------------------------------- | ------------------------------------ |
| `/song/:id` `/album/:id` `/artist/:id` | Cover and name from Deezer or iTunes |
| `/playlist/:id`                        | The same for Deezer playlists        |
| `/playlist/shared:<id>`                | A playlist shared from Sinc          |
| `/search?query=`                       | A song that only a search can find   |
| `/.well-known/assetlinks.json`         | Lets Android open links in the app   |

`assetlinks.json` holds the fingerprint of the release signing key. If that key
ever changes, update it in `src/index.ts`.

## Accounts

- The phone turns the password into a key (PBKDF2, `accountKey.ts` in the app) and
  sends only that. The database holds a salted hash of the key.
- Every account gets a recovery code, shown once. A confirmed email is optional and
  can receive a six-digit code to set a new password.
- Data is saved as one document per playlist, plus likes, follows, profile and
  photo. A phone can only replace the version it last saw; otherwise it gets `409`,
  merges and tries again (`syncEngine.ts` in the app).
- Emails are readable by whoever can open the database, so treat it as private.
- A sign-in ends after 90 days without use. An account has at most 20; the oldest go
  first.
- Deleting an account also removes its name from the install list of
  `infra/telemetry` (the `INSTALLS` binding).

## Limits

- An account holds at most 2,000 documents; the oldest notes about deleted playlists
  make room.
- One address can save about 3,000 times or 30 MB a day.
- Nothing new is stored once the database reaches 450 MB of the free 500 MB
  (`account_full`). Signing in and reading go on.

## API

All under `/api/`, JSON in and out. Errors are `{ code, message }`.

| Method         | Path                                   | Needs             |
| -------------- | -------------------------------------- | ----------------- |
| GET            | `info`                                 | nothing           |
| POST           | `register` `login` `recover`           | nothing           |
| POST           | `reset/start` `reset/finish`           | nothing           |
| POST           | `links`                                | nothing           |
| GET            | `links/:id`                            | nothing           |
| PUT DELETE     | `links/:id`                            | `x-link-key`      |
| GET            | `me` `docs`                            | session           |
| POST           | `logout` `logout/others`               | session           |
| POST           | `email/confirm`                        | session           |
| POST           | `dashboard`                            | session, admin    |
| POST           | `email` `password` `recovery` `delete` | session, password |
| GET PUT DELETE | `docs/:key` (`x-base-rev` for changes) | session           |

`email` needs the password only to replace an address that is already confirmed.

## Set up and deploy

Deploy this **before** releasing an app version that uses it.

```bash
cd infra/links
npx wrangler login
npx wrangler d1 create sinc-online   # put the id into both wrangler.toml files
npx wrangler d1 execute sinc-online --file=schema.sql --remote
npx wrangler deploy
```

### Admins

An admin sees **Settings → Admin → Dashboard** in the app, which opens the dashboard
(`ADMIN_URL` in `wrangler.toml`) with a ticket that works once, for a minute. To
everyone else the route answers `404`. No request can make an admin; do it by hand,
with the username in small letters:

```bash
npx wrangler d1 execute sinc-online --remote --command "INSERT OR IGNORE INTO admins SELECT id, unixepoch() * 1000 FROM accounts WHERE username_key = 'name'"
```

To take it back, which also ends that admin's dashboard sessions:

```bash
npx wrangler d1 execute sinc-online --remote --command "DELETE FROM admins WHERE account_id = (SELECT id FROM accounts WHERE username_key = 'name')"
```

### Password emails (optional)

Mail goes out through a Gmail account, best one made only for this. Without these
two secrets the app hides everything about email and offers the recovery code.

1. Turn on 2-step verification for that Google account.
2. Create an app password at <https://myaccount.google.com/apppasswords>.
3. Store both:

```bash
npx wrangler secret put MAIL_USER
npx wrangler secret put MAIL_PASSWORD
```
