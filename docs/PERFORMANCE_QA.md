# Performance QA

How to measure Sinc's rendering instead of guessing. All commands run against a
debug build unless noted.

## Karaoke frame pacing

The active lyric line follows the playback clock on every animation frame
(`requestAnimationFrame`), so it runs at the display's cadence. In a debug build
the hook publishes a rolling snapshot:

```js
// JS inspector, with the lyrics screen open
globalThis.__SINC_FRAME_STATS__;
// { averageFrameMs, targetFrameMs, refreshRate, constrained }
```

- `averageFrameMs` is an exponential average of animation-frame intervals.
  Compare it with `targetFrameMs` (1000 / refresh rate) to see whether the device
  is keeping up.
- `constrained` is true in battery saver or on a low-RAM device. Updates then
  run every other frame; lyric timing is unchanged.

## Android frame stats

```bash
adb shell dumpsys display | grep -i "refresh\|mode"
adb shell dumpsys gfxinfo com.sinc.app framestats
adb shell dumpsys gfxinfo com.sinc.app reset
```

`gfxinfo framestats` prints per-frame timing. Look at the 90th/95th percentile
of Draw + Prepare + Process, not just the average. On a 120 Hz panel the budget
is ~8.3 ms per frame; on 60 Hz it is ~16.7 ms.

For a frame timeline, capture with Perfetto:

```bash
adb shell perfetto -o /data/misc/perfetto-traces/trace --txt -c - <<'CFG'
buffers: { size_kb: 63488 }
data_sources: {
  config { name: "android.surfaceflinger.frametimeline" }
}
data_sources: {
  config { name: "linux.ftrace" ftrace_config { ftrace_events: "sched/sched_switch" } }
}
duration_ms: 10000
CFG
adb pull /data/misc/perfetto-traces/trace
```

Open the trace in <https://ui.perfetto.dev> and check the app's frame timeline for
missed frames.

## Refresh rate

- `adb shell dumpsys display` lists the physical modes and the current one.
- Appearance → Refresh rate only appears when the panel reports more than one
  rate at the current resolution. "System default" never touches the mode.
- Sinc never asks for a rate the display does not report, and releases a forced
  mode while backgrounded, in battery saver, or when the thermal status is
  moderate or worse.

No app can make a 60 Hz panel render at 120 Hz. On a 60 Hz screen the karaoke
line runs at 60 updates/s at best.

## APK size

```bash
# Per-entry compressed/uncompressed sizes
unzip -l app-release.apk

# Or Android Studio's APK Analyzer / apkanalyzer
apkanalyzer apk summary app-release.apk
apkanalyzer files list app-release.apk
```

The bundled on-device media engine (`assets/bin/libs`) dominates the APK. Do not
"optimize" it by deleting libraries: the python/ffmpeg executables need their
full `DT_NEEDED` closure. See `scripts/build-mobile-media-binaries.sh`.

## Startup

```bash
adb shell am start -W -n com.sinc.app/.MainActivity
```

Read `TotalTime`/`WaitTime` a few times after a cold boot. The app defers
network/disk maintenance (update check, telemetry) until after the first
interactions; keep new synchronous work out of `App.tsx` and the store
initialisers.
