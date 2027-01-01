<p align="center">
  <img src="./App%20icon.png" width="112" height="112" alt="Sinc app icon" />
</p>

<h1 align="center">Sinc</h1>

<p align="center">
  <strong>Play what you love. Keep it as a real file.</strong><br />
  A music app for Android with instant search, word-by-word lyrics, moving covers<br />
  and downloads that belong to you.
</p>

<p align="center">
  <a href="https://github.com/fax-solo/Sinc/releases/latest"><img src="https://img.shields.io/github/v/release/fax-solo/Sinc?style=for-the-badge&label=Download&color=1ED760&logo=android&logoColor=white" alt="Download the latest release" /></a>
  <a href="https://github.com/fax-solo/Sinc/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/fax-solo/Sinc/ci.yml?branch=main&style=for-the-badge&label=Checks" alt="Status of the automatic checks" /></a>
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#install">Install</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#development">Development</a>
</p>

<table>
  <tr>
    <td align="center" width="25%"><img src="docs/screenshots/welcome.webp" alt="First launch with a wall of album covers and the words Play what you love" /><br /><sub><b>First launch</b></sub></td>
    <td align="center" width="25%"><img src="docs/screenshots/home.webp" alt="Home with a Favorites mix and more mixes made for the listener" /><br /><sub><b>Home</b></sub></td>
    <td align="center" width="25%"><img src="docs/screenshots/search.webp" alt="Search for blinding lights with the original song as the top result" /><br /><sub><b>Search</b></sub></td>
    <td align="center" width="25%"><img src="docs/screenshots/player.webp" alt="Player with a large album cover, controls, lyrics, queue and output" /><br /><sub><b>Player</b></sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/lyrics.webp" alt="Lyrics of Amazing Grace lighting up word by word" /><br /><sub><b>Lyrics</b></sub></td>
    <td align="center"><img src="docs/screenshots/artist.webp" alt="Artist page with Spotify and YouTube Music audience numbers and the newest release" /><br /><sub><b>Artist</b></sub></td>
    <td align="center"><img src="docs/screenshots/queue.webp" alt="Queue with a song being dragged to an earlier place" /><br /><sub><b>Queue</b></sub></td>
    <td align="center"><img src="docs/screenshots/crossfade.webp" alt="Crossfade settings with a picture of two songs blending, the length and three styles" /><br /><sub><b>Crossfade</b></sub></td>
  </tr>
</table>

## Features

### Find

- **Search that understands how you type.** The popular original comes before covers and
  remixes, also with typos, split words or extras like "lyrics" and "official video". Arabic
  typed with numbers works too ("nour el 3en"). Your own library is searched as well.
- **Artist pages** with top songs, albums, singles, videos, similar artists and audience
  numbers from Spotify, YouTube Music and Deezer, each under its own name.
- **Mixes made on your phone** from what you play, skip and like. Choose how familiar or
  adventurous they are, hide songs or artists, or start your taste over.
- **Spotify playlists** come in by pasting a public link. No Spotify login is needed.

### Listen

- **Lyrics, word by word** where they exist, otherwise line by line or as plain text.
  Tap a line to jump there, adjust the timing, or import your own TTML or LRC file.
- **Canvas**: a short silent loop from the official music video, or the album's moving cover
  when there is none. Sinc skips videos that say they only show lyrics. Pick another video or
  moment when you like a different one better.
- **A queue you can arrange.** Songs you add play next, in the order you added them. Hold a
  song and drag it to where you want it.
- **Crossfade** blends the end of one song into the next, for 1 to 12 seconds in three styles.
  Switch it on or off from the mini player, and leave albums as they are if you like.
- **Plays in the background** with controls in the notification and on the lock screen.
  Similar songs can carry on when the queue ends.
- **Dark and light themes**, six accent colors, and lighter effects on entry-level phones.

### Keep

- **Real audio files** in `Music/Sinc`, `Downloads/Sinc` or `Documents/Sinc`, with title,
  artist, album and cover inside. Any other music player can open them.
- **Lyrics and Canvas are saved with the song**, so they work offline.
- **Verify all songs** goes through your downloads, looks again for missing lyrics and
  Canvases, and repairs the song info that other players read.
- **Playlists with your own picture**, from your phone or from one of the songs.
- **Up to six downloads at once**, with pause, resume and retry. Sinc compares a download
  with the song you asked for and tells you when it could not be sure.
- **Backups** of your library, likes, playlists with their pictures, and settings that restore
  on a new phone.

### Share and sync (optional)

- **An account** needs only a username and password. It keeps playlists, likes, follows,
  profile and settings on every phone you use. Email is optional, for a forgotten password.
- **Links** to songs, albums, artists and your own playlists open in Sinc, or on a page
  with the cover and name for people without it.

## Install

1. Open the [latest release](https://github.com/fax-solo/Sinc/releases/latest) on your phone
   and download the `sinc-….apk` file.
2. Open it. Android may ask you to allow installs from your browser or file manager first.
3. Start Sinc, pick a few favorites, and play.

Sinc is made for Android 8.0 and newer. It is not on Google Play. The app looks for a new version
about once a day, also while it is closed, and can tell you with a notification. The update
downloads in the background, continues where it stopped, and is checked before Android installs it.

> [!TIP]
> Some phones stop apps in the background to save battery. If long downloads stop, allow Sinc
> to run without battery limits in Android's app settings.

## Privacy

Music does not pass through a Sinc server. Your phone asks the music services directly, so
they see its requests like those of any other app.

| What                                                                   | Where it goes                                               |
| ---------------------------------------------------------------------- | ----------------------------------------------------------- |
| Listening history, taste, searches in the app, downloads               | Stay on your phone. History is in backups if you allow it   |
| Playlist pictures from your phone                                      | Stay on your phone and in its backups                       |
| Playlists, likes, follows, profile, settings                           | Online only with an account                                 |
| Playlists you share                                                    | Online, visible to anyone with the link                     |
| Random install id, app version, phone model, Android version, username | Sent to the developer when the app is opened. **Always on** |

- The install information lets the developer block misuse. The app says so at the start and
  under **Settings → Privacy and security**.
- The optional app lock keeps only a salted PBKDF2 hash of your PIN, and can use your
  fingerprint or face.
- Backups are plain files that are **not encrypted**. Anyone who can read the phone's storage
  can read them.

## How it works

```mermaid
flowchart LR
    App["Screens<br/>React Native"] --> Catalog["Catalog<br/>Deezer, iTunes, Audius,<br/>MusicBrainz, YouTube Music"]
    App --> Lyrics["Lyrics<br/>LRCLIB, AMLL, lrcmux"]
    App --> Player["Player<br/>Media3 / ExoPlayer"]
    App --> Downloads["Downloads<br/>Kotlin, yt-dlp, FFmpeg"]
    Audio["Audio sources<br/>YouTube Music, SoundCloud,<br/>Audius, Internet Archive"] --> Player
    Audio --> Downloads
    Downloads --> Files["Your files<br/>Music/Sinc"]
    App -. "optional account,<br/>shared links" .-> Worker["Cloudflare Workers + D1"]
```

1. **Catalog.** Several public sources are merged into one song, album or artist, and ranked by
   popularity and how well they match.
2. **Audio.** A fast lookup finds the same recording by title, artist and length. If it is
   unsure or slow, the bundled yt-dlp takes over on the phone.
3. **Downloads.** The file is checked, tagged and placed in the folder you chose.

More detail: [architecture](docs/ARCHITECTURE.md) · [providers](docs/PROVIDERS.md) ·
[lyrics](docs/LYRICS.md)

## Development

You need Node.js 20 or newer. For Android builds also JDK 17 and the Android SDK (platform 34,
build tools 34.0.0, NDK 26.1.10909125).

```bash
git clone https://github.com/fax-solo/Sinc.git
cd Sinc
npm ci
npm run build -w @sinc/shared
```

### In the browser

The quickest way to work on screens. It runs the real app at <http://localhost:5173> and reloads
as you type:

```bash
npm run web -w @sinc/mobile
```

Search, lyrics and playback work. Downloads, backups, notifications and fingerprint need a phone.
Accounts are off, and no install information is sent.

### On Android

The download engine is built once, on Linux or WSL. The script checks every file it fetches:

```bash
bash scripts/build-mobile-media-binaries.sh
npm run android
```

For a release APK, run `./gradlew :app:assembleRelease` in `apps/mobile/android`. Without the
release key it is signed with the debug key and cannot update an installed Sinc.

### Checks

```bash
npm run typecheck
npm run lint
npm run test -w @sinc/mobile
npm run format:check
```

The Android unit tests run with `./gradlew :app:testDebugUnitTest`.

### Project layout

| Path                                 | What it is                                                          |
| ------------------------------------ | ------------------------------------------------------------------- |
| `apps/mobile/src`                    | The app: screens, stores, search, recommendations, lyrics           |
| `apps/mobile/android`                | Kotlin modules for playback, downloads, Canvas and backups          |
| `packages/shared`                    | Types and matching rules used everywhere                            |
| [`infra/links`](infra/links)         | Worker for accounts, shared playlists and link pages                |
| [`infra/telemetry`](infra/telemetry) | Worker for install information and the admin dashboard              |
| `apps/server`                        | An older self-hosted server. The app does not need it               |
| `docs`                               | Design notes, test notes and the [release guide](docs/RELEASING.md) |

Contributions are welcome; start with the [contributing guide](CONTRIBUTING.md).

## Good to know

- Sinc is an independent project. It is not connected to Spotify, YouTube, Deezer, Apple or any
  other service named here, and it may stop working with one of them when that service changes.
- You are responsible for how you use it. Respect copyright, the terms of the services and the
  law where you live, and support the artists you love.
- Album covers and artist photos in the screenshots belong to their owners.

Built with [React Native](https://reactnative.dev/),
[AndroidX Media3](https://developer.android.com/media/media3),
[yt-dlp](https://github.com/yt-dlp/yt-dlp), [FFmpeg](https://ffmpeg.org/),
[MusicBrainz](https://musicbrainz.org/), [LRCLIB](https://lrclib.net/),
[Zustand](https://github.com/pmndrs/zustand) and [TanStack Query](https://tanstack.com/query).
