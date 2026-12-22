# Lyrics and karaoke device acceptance

Manual gate for the Arabic-shaping and synchronization fixes. The automated
suite covers the text-processing policy (`karaokeText.test.ts`,
`lyricSync.test.ts`); the items below need real glyph shaping and a real
playback clock on an Android device.

Run the automated gates first:

```bash
npm run test -w @sinc/mobile -- src/ui/screens/lyrics src/services/lyrics
npm run typecheck -w @sinc/mobile
```

## Arabic shaping

For each line, watch the **active, animated** line (not just the dim upcoming
rows). Letters must stay joined for the whole animation; a space between
letters (`ب ش و ف`) is a failure.

- [ ] `بشوف شيء`
- [ ] `أنا بحبك`
- [ ] `يا حبيبي`
- [ ] `كلمات الأغنية`
- [ ] `السَّلَامُ عَلَيْكُمْ` (diacritics stay attached to their letters)
- [ ] Arabic and English in the same line (`habibi يا حبيبي`)
- [ ] Arabic with digits and punctuation (`شارع ٥، ٢٠٢٦!`)
- [ ] A long Arabic line that wraps onto several rows
- [ ] The same lines with word timestamps and with line-only (LRC) timing
- [ ] Classical and Spicy-inspired layouts, all three glow intensities

Pass criteria: no disconnected letters, no manually reversed text, no inserted
spaces, correct right-to-left reading order, punctuation at the correct edge.
Letter spacing is skipped for these lines by design.

## Synchronization

Use a track whose lyrics are word-synced (the pill reads `WORD SYNC`) and one
that is line-synced (`LINE SYNC`).

- [ ] A word starts brightening at its timestamp and is fully lit at its end.
- [ ] Completed words stay lit; future words stay dim.
- [ ] A fast line followed by a long silence stops animating during the silence
      (the ten-second-gap case: line ends at 2 s, next starts at 12 s).
- [ ] A long instrumental gap shows the gap indicator, not a slowly filling
      line.
- [ ] Background/harmony vocals light independently of the lead.
- [ ] Overlapping vocal timestamps never make the highlight jump backwards.
- [ ] Seek forward and backward: the highlight re-anchors immediately.
- [ ] Pause and resume: no animation continues while paused.
- [ ] Buffering: no animation continues while stalled.
- [ ] Track change: no stale highlight from the previous song.
- [ ] Positive and negative sync offsets shift the highlight in the right
      direction; the offset survives a restart.
- [ ] Line-only lyrics use the restrained fallback and are never labelled
      `WORD SYNC`.
- [ ] Plain lyrics show no karaoke fill.
- [ ] Imported lyrics are kept and still render after a provider refresh.
- [ ] Offline playback of cached lyrics behaves like online playback.
- [ ] Reduced-motion mode disables the fill animation but keeps the text
      readable and correctly shaped.
