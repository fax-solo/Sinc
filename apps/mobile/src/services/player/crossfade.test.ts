import { describe, expect, it } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import {
  continuesAlbum,
  CROSSFADE_STYLES,
  crossfadeGains,
  crossfadeLengthMs,
  normalizeCrossfade,
  useCrossfade,
} from './crossfade';

const song = (album: string | undefined, trackNumber?: number): CanonicalTrack =>
  ({ id: `${album}-${trackNumber}`, album: album && { id: album }, trackNumber }) as never;

describe('crossfade', () => {
  it('is off until it is chosen, and survives damaged settings', () => {
    expect(normalizeCrossfade(undefined)).toEqual({
      enabled: false,
      seconds: 6,
      style: 'smooth',
      keepAlbums: false,
    });
    expect(normalizeCrossfade({ enabled: 'yes', seconds: 99, style: 'x' })).toMatchObject({
      enabled: false,
      seconds: 12,
      style: 'smooth',
    });
    useCrossfade.getState().setSeconds(0);
    expect(useCrossfade.getState().seconds).toBe(1);
  });

  it('gives short songs a shorter overlap, and tiny ones none', () => {
    expect(crossfadeLengthMs(6_000, 200_000, 180_000)).toBe(6_000);
    expect(crossfadeLengthMs(12_000, 30_000)).toBe(10_000);
    expect(crossfadeLengthMs(12_000, 200_000, 15_000)).toBe(5_000);
    expect(crossfadeLengthMs(6_000, 2_000)).toBe(0);
    expect(crossfadeLengthMs(6_000, Number.NaN)).toBe(0);
  });

  it.each(CROSSFADE_STYLES.map((style) => style.id))('%s goes from one song to the other', (id) => {
    expect(crossfadeGains(id, 0)).toEqual({ outgoing: 1, incoming: 0 });
    const end = crossfadeGains(id, 1);
    expect(end.outgoing).toBeCloseTo(0);
    expect(end.incoming).toBeCloseTo(1);
  });

  it('recognizes songs that follow each other on an album', () => {
    expect(continuesAlbum(song('a', 3), song('a', 4))).toBe(true);
    expect(continuesAlbum(song('a'), song('a'))).toBe(true);
    expect(continuesAlbum(song('a', 3), song('a', 7))).toBe(false);
    expect(continuesAlbum(song('a', 3), song('b', 4))).toBe(false);
    expect(continuesAlbum(song(undefined), song(undefined))).toBe(false);
    expect(continuesAlbum(null, song('a', 1))).toBe(false);
  });
});
