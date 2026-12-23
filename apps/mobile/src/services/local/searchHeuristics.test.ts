import { describe, expect, it } from 'vitest';
import type { CanonicalTrack, ProviderOutcome } from '@sinc/shared';
import { fixtureTrack } from './searchFixtures';
import { trackProviderPositionOf } from './searchHeuristics';

function outcome(
  provider: 'itunes' | 'deezer' | 'audius',
  data: CanonicalTrack[],
  failed = false
): ProviderOutcome<CanonicalTrack[]> {
  return {
    provider,
    status: failed ? 'RATE_LIMITED' : data.length > 0 ? 'SUCCESS_WITH_RESULTS' : 'SUCCESS_EMPTY',
    data,
  };
}

describe('trackProviderPositionOf', () => {
  it('keeps the strongest position any provider gave a merged recording', () => {
    const target = fixtureTrack({ title: 'After Dark', artist: 'Mr.Kitty', providers: ['itunes'] });
    const sameRecording = fixtureTrack({
      title: 'After Dark',
      artist: 'Mr.Kitty',
      providers: ['deezer'],
    });
    const fillers = Array.from({ length: 5 }, (_, index) =>
      fixtureTrack({ title: `Filler ${index}`, artist: 'Nobody', providers: ['itunes'] })
    );
    const positionOf = trackProviderPositionOf([
      outcome('itunes', [...fillers, target]),
      outcome('deezer', [sameRecording]),
    ]);
    // iTunes put it at 5, Deezer at 0: the merged recording keeps 0.
    expect(positionOf(target)).toBe(0);
  });

  it('ignores failed provider outcomes', () => {
    const target = fixtureTrack({ title: 'After Dark', artist: 'Mr.Kitty', providers: ['itunes'] });
    const sameRecording = fixtureTrack({
      title: 'After Dark',
      artist: 'Mr.Kitty',
      providers: ['deezer'],
    });
    const fillers = Array.from({ length: 5 }, (_, index) =>
      fixtureTrack({ title: `Filler ${index}`, artist: 'Nobody', providers: ['itunes'] })
    );
    const positionOf = trackProviderPositionOf([
      outcome('deezer', [sameRecording], true),
      outcome('itunes', [...fillers, target]),
    ]);
    expect(positionOf(target)).toBe(5);
  });
});
