# Playback latency & memory QA

Reproducible on-device procedure for the streaming path. The metrics come from
`PlaybackMetrics` in the Android player and use monotonic timestamps
(`SystemClock.elapsedRealtime`), so wall-clock changes/network time sync cannot
skew them.

> This document is a procedure, not a result. Device numbers must be measured
> on hardware; the repository does not ship device measurements.

## What the metrics mean

Each `SincPlayer: metrics ...` line describes one load (last line per track wins):

| field           | meaning                                                                 |
| --------------- | ----------------------------------------------------------------------- |
| `prepareMs`     | load request -> player `STATE_READY`                                    |
| `playMs`        | load request -> first `isPlaying=true` (renderer consuming)             |
| `audibleMs`     | load request -> audio output position actually advancing                |
| `preloadLeadMs` | how long the item was prepared before the load request (native preload) |
| `rebufferCount` | number of real stalls after audio had started                           |
| `rebufferMs`    | total stall duration (final value is emitted when the stall ends)       |

`audibleMs` is the honest time-to-first-audible-audio. `playMs` alone is not
audible playback: the player can report playing before samples reach the
output. On a gapless transition the audio output never stops, so `audibleMs`
may be absent; use `preloadLeadMs`/`playMs` for those and say so.

## Prerequisites

- A physical Android device (an emulator is not representative for audio
  latency or memory), USB debugging enabled.
- The app installed: `npm run android -w @sinc/mobile` or a release APK.
- `adb` on PATH.
- Node 20 for `scripts/playback-metrics.mjs`.

## Capture

```bash
adb logcat -c
adb logcat -v brief -s SincPlayer:I SincPreload:I > cold.log
# ... run one scenario, then stop logcat with Ctrl+C ...
```

PowerShell equivalent:

```powershell
adb logcat -c
adb logcat -v brief -s SincPlayer:I SincPreload:I | Tee-Object -FilePath cold.log
```

Keep **one log per scenario** so the aggregation is meaningful.

## Scenarios

Run each 5–10 times (10 for skip/auto) and keep the log files.

### 1. Cold time-to-first-audible-audio

1. Force-stop the app: `adb shell am force-stop com.sinc.app`.
2. Clear only the stream caches: in the app, clear playback cache (or install
   fresh). Do not delete downloads.
3. Start logcat, open the app, play a track that has never been played.
4. Stop after audio starts.
5. Record `audibleMs` (and `prepareMs`/`playMs`).

### 2. Warm / cached time-to-first-audible-audio

1. Play the same track fully once so the shared 100 MB cache holds it.
2. Force-stop, reopen, play the same track again.
3. Record `audibleMs`.

### 3. Manual skip latency

1. Play a queue of at least 3 tracks, wait until the first is audible.
2. Tap next; after audio starts, tap next again. Repeat for 10 skips.
3. Record `audibleMs`/`playMs` and `preloaded=true` entries (a prepared skip
   should report `preloaded=true`).

### 4. Automatic transition gap

1. Play a queue of 3+ tracks and let each finish naturally.
2. For each transition record the next track's `playMs` (and `audibleMs` when
   present). The gap is bounded by the JS completion round trip, not by
   buffering, when `preloaded=true`.

### 5. Rebuffer count and duration

1. Start a track, wait until audible.
2. Disable the network for ~10 s (`adb shell svc wifi disable` and
   `svc data disable`, or airplane mode), then restore it.
3. After playback resumes, record the final `rebufferCount` and `rebufferMs`
   of that track (the end-of-rebuffer event carries the final duration).

### 6. Memory during playback and preloading

```bash
adb shell dumpsys meminfo com.sinc.app
```

Capture three snapshots and note `TOTAL PSS` + `Java Heap`:

1. App idle after start.
2. During playback with the next track prepared.
3. During a byte warm (skip twice so a second-upcoming track warms).

Repeat 3 times; report median/p95 PSS.

## Aggregate

```bash
node scripts/playback-metrics.mjs cold.log
node scripts/playback-metrics.mjs warm.log
node scripts/playback-metrics.mjs skip.log
node scripts/playback-metrics.mjs auto.log
node scripts/playback-metrics.mjs rebuffer.log
```

The script prints count/min/median/p95/max per field. With fewer than ~5
samples, p95 is just the max; report the sample size with every number.

## Reporting template

```
device:            <model, Android version, RAM class>
build:             <commit, debug/release>
scenario          n   median   p95
cold audibleMs    ..  ..       ..
warm audibleMs    ..  ..       ..
skip playMs       ..  ..       ..
auto playMs       ..  ..       ..
rebufferCount     ..  ..       ..
rebufferMs        ..  ..       ..
PSS during play   ..  ..       ..
```

## Limitations

- No measurements are committed to the repo; results from a single device are
  not general.
- HLS and progressive streams have different cache behaviour: HLS segments are
  not byte-warmed (only Media3's own preload helps), so measure them separately.
- A gapless automatic transition can have no `audibleMs`; do not fabricate it.
- Emulators give meaningless audio/memory numbers.
