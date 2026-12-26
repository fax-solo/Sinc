# Sinc share links

A small Cloudflare Worker (free plan, no database) behind the links people share
from the app. It stores nothing.

- With Sinc installed, Android opens the link in the app.
- Without it, the page shows the cover and name with a button to get Sinc.

| Path                                   | Page                                 |
| -------------------------------------- | ------------------------------------ |
| `/song/:id` `/album/:id` `/artist/:id` | Cover and name from Deezer or iTunes |
| `/playlist/:id`                        | The same for Deezer playlists        |
| `/search?query=`                       | A song that only a search can find   |
| `/.well-known/assetlinks.json`         | Lets Android open links in the app   |

`assetlinks.json` holds the fingerprint of the release signing key. If that key
ever changes, update it in `src/index.ts`.

## Deploy

Deploy this **before** releasing an app version that creates these links.

```bash
cd infra/links
npx wrangler login
npx wrangler deploy
```
