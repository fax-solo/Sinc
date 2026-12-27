# Lyrics

Word-synced lyrics with line and static fallbacks. Everything runs on-device:
providers are queried from the app, results are cached in MMKV, and no lyric
file is uploaded anywhere.

## Pipeline

```
CanonicalTrack
   -> lyricsResolver (provider chain, per-provider timeout)
   -> TrackLyrics { lines[], words[], plain? }
   -> lyricsStore (sanitize, cache, negative cache, per-track offset)
   -> LyricsScreen (active line + word fill) / notification line
```

`resolveLyrics()` is the only entry point used by the store. Each provider is
an independent module returning `{ lyrics, answered }`; a provider with nothing
never stops the next one from running.

## Data model (`packages/shared`)

`TrackLyrics` holds `provider`, `synced`, `lines`, optional `plain`, plus
optional `attribution`, `license`, `confidence` and `language`.

`LyricLine` holds `timeMs`, `text`, optional `endMs`, `words`, `background`,
`translation`, `romanization`, `speaker` and `instrumental`.

`LyricWord` is one timed unit (a TTML span can be a syllable): `timeMs`,
optional `endMs`, `text`, `speaker`, `romanization`, `background`.

Every addition is optional, so lyrics cached by older versions still parse.
`lyricsStore.sanitizeLyrics()` validates entries on read, drops corrupt rows
and keeps the rest.

## Parsing

`importLyrics.ts` handles TTML and LRC:

- TTML `<span>` text is concatenated exactly as written - spaces matter and are
  never inserted into Japanese/Chinese lines.
- Nested spans inherit `x-bg`, `x-translation` and `x-roman` roles; background
  syllables never leak into the lead track.
- A timed span that only wraps timed children is not emitted twice.
- Missing word ends are filled from the next word start or the line end.
- If untimed text cannot be attached to a timed unit without losing words, the
  line keeps line syncing instead of showing a partial word track.
- Enhanced LRC keeps `<mm:ss.xx>` word stamps, every line stamp on a row, and
  `[offset:...]`.
- TTML is never flattened to LRC on this path.

## Synchronization

`lyricSync.ts` is pure math shared by the screen, the notification and tests:

- `activeLineIndex()` - binary search of the line at a position.
- `wordStateAt()` - current word + 0..1 fraction. Overlapping timestamps always
  move forward to the last started word; a word without an end holds at 1.
- `lineWindow()` / `lineProgressAt()` - explicit end, next line start, or a
  bounded estimate for line-only LRC.
- `estimatePlaybackRate()` / `extrapolatePosition()` - the player reports
  position every ~500 ms; the rate is estimated from consecutive samples
  (handles playback speed changes), seeks reset it, and extrapolation is
  clamped so a stalled tick cannot overshoot.
- `synchronizationLevel()` - `word` only when at least half of the sung lines
  carry at least two timed words; otherwise `line` or `static`. Line-synced
  lyrics are never labelled word-synced.

The manual offset is applied as `position + offset` for display and
`line.timeMs - offset` when seeking, so both stay consistent.

## Providers

| Provider            | Timing           | Access                     | Notes                                                           |
| ------------------- | ---------------- | -------------------------- | --------------------------------------------------------------- |
| LRCLIB              | line, plain      | free, no key               | Enhanced LRC word stamps are preserved when present.            |
| lrcmux              | word, line       | free, no key               | Combines several sources; needs a User-Agent naming the app.    |
| AMLL TTML DB        | word (TTML)      | free, no key               | Exact Spotify/Apple Music id; CC0 community database.           |
| Spicy Lyrics        | word/line/static | user's own API key         | Optional; attribution (provider, uploader, maker) is displayed. |
| NetEase Cloud Music | line             | unofficial public endpoint | Kept as a synced fallback.                                      |
| lyrics.ovh          | plain            | free, no key               | Last resort.                                                    |

Resolution prefers word timing, then synced lines, then plain text. AMLL,
lrcmux, LRCLIB and Spicy are asked together. Their timings are compared with
each other: the odd one out is dropped, and a less trusted one is moved to match.
NetEase is asked only when none of them has timing, lyrics.ovh only when nothing
was found.

### AMLL TTML DB

`https://raw.githubusercontent.com/amll-dev/amll-ttml-db/refs/heads/main/<folder>/<id>.ttml`

Folders: `spotify-lyrics`, `am-lyrics` (Apple Music), plus NetEase/QQ folders
that Sinc tracks do not currently carry ids for. Files are addressed by exact
platform id, not fuzzy search. A duration sanity check rejects a file that is
wildly shorter or longer than the track.

### Spicy Lyrics

`GET https://api.spicylyrics.org/v1/lyrics/{id}` with
`Authorization: Bearer <user key>`. Ids may be a Spotify id, ISRC or Apple Music
id. Access is by approved application; Sinc ships no key. Keys are stored only
on the device (excluded from backups) and the provider is skipped entirely when
none is configured. 401/403 responses and 429 rate limits fail quietly; a 429
sets a one-minute cooldown.

Attribution is a condition of the API terms: the lyrics screen always shows
the provider and, for community syncs, the uploader and maker links.

## Caching

- Resolved lyrics persist in `sinc.lyrics` (MMKV) and are available offline.
- Misses are negative-cached for 7 days; a transport failure is never cached.
- Plain-only lyrics are **not** treated as a miss, so a later synced result can
  upgrade them.
- At most 400 tracks are kept; entries are capped at 2000 lines and 500 timed
  units per line.
- Per-track sync offsets persist in `sinc.lyricsOffsets`.
- Imported user files replace the cached entry for that track only.

## UI

`LyricsScreen` supports word-synced karaoke, line-synced and static modes and
shows which one is active. The active line is the only component that follows
the playback clock; other rows are memoized. Features: tap a line to seek,
long-press to share, auto-follow with manual-scroll override and a "current
line" button, per-track offset slider, import, focus mode.

Background modes: blurred artwork, artwork gradient, solid, animated (one
native-driven loop). Appearance settings live in `lyricsPreferences.ts`
(font size/family, spacing, alignment, word animation, highlight style,
intensity, background mode/blur, translation/romanization visibility,
auto-scroll, focus mode).

## Tests

`npm test -w @sinc/mobile -- src/services/lyrics src/services/providers/amll.test.ts src/services/providers/spicyLyrics.test.ts src/ui/screens/lyrics`

Parsing, synchronization, matching, caching, provider payloads and the pure
view decisions are covered. The screen itself has no React Native renderer in
the Node test environment; its logic is tested through `lyricSync.ts` and
`lyricsView.ts`.

## Known limitations

- The player has no speed control today; rate estimation already handles one.
- Server-side lyrics (`apps/server/src/lib/lyrics.ts`) remain LRC-only. The
  mobile app resolves lyrics on-device, so TTML never passes through it.
- Spicy Lyrics requires an approved key; it is off until the user adds one.
- Artwork blur uses React Native's `blurRadius`; on very old devices the solid
  or gradient background is cheaper.
