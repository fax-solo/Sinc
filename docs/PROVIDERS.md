# Sinc Multi-Provider Metadata Architecture

Sinc decouples music discovery and metadata resolution from commercial streaming APIs. The application uses a unified, keyless multi-provider engine that queries open, legitimate public databases to construct a rich, accurate music graph without requiring paid subscriptions, proprietary SDKs, or developer API secrets.

---

## 1. Provider Roster & Responsibilities

| Provider                     | Purpose                                                                           | Authentication                        | Rate Limit Strategy                             | Fallback / Redundancy                                        |
| ---------------------------- | --------------------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------ |
| **Deezer Public API**        | Catalog search (tracks, artists, albums, real playlists), artist profiles, charts | None (Keyless Public API)             | Token-bucket client throttle (50 req / 5 s)     | Falls back to cached results or other catalog providers      |
| **iTunes Search API**        | Catalog search for songs, artists and albums; 30 s previews                       | None (Keyless Public API)             | Client-side spacing (~20 req/min documented)    | Other catalog providers keep working if it fails             |
| **Audius Public API**        | Independent catalog: track/artist/playlist search and trending                    | None for read-only (optional API key) | Conservative client throttle                    | Optional source; failures never break other providers        |
| **MusicBrainz WS/2**         | Recording/artist/release identity, MBID, ISRC, aliases, origin                    | None (meaningful User-Agent)          | Strict 1 req/sec shared queue + cache + backoff | Enrichment only; search never depends on it                  |
| **ListenBrainz**             | Discovery via the public similar-recordings dataset                               | None (public dataset)                 | 1 req/sec + User-Agent + 6 h cache              | Optional discovery; never mandatory for search               |
| **YouTube Data API**         | Optional music-video search (kept separate from audio tracks)                     | API key required                      | 24 h cache + local daily quota guard            | Disabled unless a key is configured                          |
| **LRCLIB**                   | Synchronized (.lrc) and unsynchronized lyrics with millisecond timestamps         | None (Public Open-Source API)         | Asynchronous non-blocking fetch                 | Unsynchronized text or graceful absence                      |
| **Spotify (oEmbed & links)** | Public playlist URL ingestion, metadata and deep links                            | None (Public oEmbed + importer)       | Best-effort HTTP with caching                   | Clear error reporting if playlist is private                 |
| **Last.fm** _(Optional)_     | Extended listener counts, global playcounts, community tags                       | Optional user-supplied API key        | Passive background query                        | Skipped if key is omitted; zero impact on core functionality |

Every provider adapter reports an explicit outcome (`SUCCESS_WITH_RESULTS`, `SUCCESS_EMPTY`, `RATE_LIMITED`, `TIMEOUT`, `NETWORK_ERROR`, `UNAVAILABLE`, `AUTH_REQUIRED`, `INVALID_RESPONSE`). Provider failures are never silently converted into empty result lists.

---

## 2. Search Pipeline

`apps/mobile/src/services/local/searchEngine.ts` orchestrates catalog search:

1. **Local library** matches immediately using the shared text normalization.
2. **Catalog providers** (iTunes, Deezer, Audius) run in parallel with per-provider timeouts, caching, request deduplication and caller-scoped cancellation.
3. **Ranking** uses the shared deterministic scorer (title tiers, artist identity, token coverage, album relevance, version awareness, identifier matches, provider confidence as a small tie-breaker).
4. **Deduplication** prefers valid ISRC, then MusicBrainz recording MBID, then provider IDs, then normalized title + artist + full version key. Duration is never proof of identity.
5. **Partial failures** are surfaced in the UI; if every provider fails the app shows an error state instead of "no results".

MusicBrainz enrichment, ListenBrainz discovery and YouTube video search run separately and are never required for basic search.

---

## 2. Artist Identity Normalization Engine

Different music providers represent artists with varying spelling conventions, regional transliterations, and metadata IDs. Sinc routes all incoming provider responses through `artistIdentity.ts`:

```mermaid
flowchart LR
    DeezerRaw["Deezer API Response"] --> Normalizer["Artist Identity Normalizer"]
    MBRaw["MusicBrainz WS/2 Response"] --> Normalizer
    LastFMRaw["Last.fm API (Optional)"] --> Normalizer

    Normalizer --> SincArtist["Unified Sinc Artist Model"]

    subgraph SincArtist ["Normalized Artist Entity"]
        id["Unified Canonical ID"]
        name["Standardized Display Name"]
        mbid["MusicBrainz MBID"]
        deezerId["Deezer ID"]
        fans["Fan Count & Listener Metrics"]
        discography["Albums, EPs, Compilations"]
        similar["Similar Artists Graph"]
        links["External Cross-Service Links"]
    end
```

### De-duplication and Matching Logic:

1. **Punctuation & Case Folding**: Normalizes casing, diacritics, and punctuation (e.g., `AC/DC` vs `AC-DC`).
2. **MBID Cross-Referencing**: When an MBID is returned by MusicBrainz, it serves as the immutable anchor across providers.
3. **Collaboration & Featured Artist Splitting**: Splits multi-artist strings (`feat.`, `ft.`, `&`, `,`) to map tracks to individual artist profiles.

---

## 3. Lyrics Synchronization & Linguistic Normalization

Lyrics are resolved via the open LRCLIB database using track title, artist name, and duration matching.

### Arabic & Multi-Lingual Script Support:

To ensure reliable lyrics retrieval for Arabic and Middle Eastern music, Sinc implements linguistic normalization:

- **Alef Normalization**: Folds `أ`, `إ`, `آ` to bare `ا`.
- **Yeh & Alef Maksura**: Folds `ى` to `ي`.
- **Teh Marbuta & Heh**: Normalizes `ة` to `ه`.
- **Diacritics (Tashkeel)**: Strips harakat (`َ ُ ِ ّ ْ ً ٌ ٍ`) before querying.

---

## 4. Spotify Playlist Import (Zero-Credential Pipeline)

Sinc allows users to paste public Spotify playlist links (`https://open.spotify.com/playlist/...`) directly:

1. **URL Parsing**: Validates and extracts the Spotify Playlist ID.
2. **Keyless Ingestion**: Queries Spotify's public oEmbed service and public web endpoints to resolve track names, artist names, and duration without requesting Spotify client IDs or secrets.
3. **Batch Audio Matching**: Ingests the resolved tracks into Sinc's download queue, matching each item against clean audio streams with strict fingerprint verification.
