import { describe, expect, it } from 'vitest';
import {
  artistMatches,
  evaluateDownloadCandidate,
  rankDownloadCandidates,
  type DownloadCandidateIdentity,
  type DownloadRequestIdentity,
} from './downloadCandidate';

const request: DownloadRequestIdentity = {
  title: 'Daylight',
  artist: 'Ariana Grande',
  durationMs: 210_000,
};

function candidate(overrides: Partial<DownloadCandidateIdentity> = {}): DownloadCandidateIdentity {
  return {
    title: 'Daylight',
    artist: 'Ariana Grande',
    durationMs: 210_000,
    provider: 'archive',
    mimeType: 'audio/mpeg',
    reliability: 0.7,
    qualityRank: 8,
    permission: { state: 'verified_permitted' },
    ...overrides,
  };
}

describe('artistMatches', () => {
  it('accepts the requested artist, a collab credit and a Topic channel', () => {
    expect(artistMatches('Ariana Grande', 'Ariana Grande - Topic')).toBe(true);
    expect(artistMatches('Tyla, Gunna & Skillibeng', 'Gunna')).toBe(true);
    expect(artistMatches('Ariana Grande', 'Totally Different Band')).toBe(false);
  });
});

describe('evaluateDownloadCandidate', () => {
  it('accepts an exact artist/title/duration match', () => {
    const result = evaluateDownloadCandidate(request, candidate());
    expect(result.accepted).toBe(true);
    expect(result.score).toBeGreaterThan(0);
  });

  it('rejects the same title by a different artist', () => {
    const result = evaluateDownloadCandidate(
      request,
      candidate({ artist: 'All Star Trio and their Orchestra', durationMs: 198_000 })
    );
    expect(result.accepted).toBe(false);
    expect(result.rejection).toBe('wrong_artist');
  });

  it('accepts a featured artist when any credit is evidenced', () => {
    const result = evaluateDownloadCandidate(
      { ...request, artist: 'Ariana Grande feat. Nicki Minaj' },
      candidate({ artist: 'Nicki Minaj' })
    );
    expect(result.accepted).toBe(true);
  });

  it('matches Arabic titles across script/diacritic variations with a near-exact length', () => {
    const result = evaluateDownloadCandidate(
      { title: 'الولا حمو جه', artist: 'حمو المرشدى', durationMs: 203_000 },
      candidate({
        title: 'الولا حمو جه',
        artist: 'Hamo ELMorshdy',
        durationMs: 203_800,
      })
    );
    expect(result.accepted).toBe(true);
  });

  it('rejects a similar title with the wrong artist', () => {
    const result = evaluateDownloadCandidate(
      request,
      candidate({ title: 'Daylight Baby', artist: 'Some Other Band', durationMs: 205_000 })
    );
    expect(result.accepted).toBe(false);
    expect(['title_mismatch', 'wrong_artist']).toContain(result.rejection);
  });

  it('rejects the same artist with a different song', () => {
    const result = evaluateDownloadCandidate(
      request,
      candidate({ title: 'We Can Fly', artist: 'Ariana Grande', durationMs: 210_000 })
    );
    expect(result.accepted).toBe(false);
    expect(result.rejection).toBe('title_mismatch');
  });

  it('rejects the correct duration but the wrong variant', () => {
    const result = evaluateDownloadCandidate(
      request,
      candidate({ title: 'Daylight (Slowed + Reverb)', durationMs: 209_000 })
    );
    expect(result.accepted).toBe(false);
    expect(result.rejection).toBe('wrong_variant');
  });

  it('rejects the correct variant but the wrong duration', () => {
    const result = evaluateDownloadCandidate(
      { ...request, title: 'Daylight (Live)' },
      candidate({ title: 'Daylight (Live)', durationMs: 60_000 })
    );
    expect(result.accepted).toBe(false);
    expect(result.rejection).toBe('incomplete_recording');
  });

  it('rejects a preview, a non-audio MIME and a source without permission', () => {
    expect(
      evaluateDownloadCandidate(request, candidate({ title: 'Daylight (preview)' })).rejection
    ).toBe('preview_or_sample');
    expect(evaluateDownloadCandidate(request, candidate({ mimeType: 'video/mp4' })).rejection).toBe(
      'non_audio'
    );
    expect(evaluateDownloadCandidate(request, candidate({ permission: undefined })).rejection).toBe(
      'permission_unknown'
    );
    expect(
      evaluateDownloadCandidate(
        request,
        candidate({ permission: { state: 'verified_restricted', reason: 'ND' } })
      ).rejection
    ).toBe('permission_restricted');
    expect(
      evaluateDownloadCandidate(request, candidate({ permission: { state: 'not_permitted' } }))
        .rejection
    ).toBe('not_permitted');
  });

  it('does not fully trust a candidate with no duration unless title and artist agree', () => {
    const exact = evaluateDownloadCandidate(request, candidate({ durationMs: 0 }));
    expect(exact.accepted).toBe(true);
    expect(exact.evidence.durationKnown).toBe(false);
    // Same title but a different artist and no duration: nothing corroborates it.
    const fuzzy = evaluateDownloadCandidate(
      request,
      candidate({ title: 'Daylight Baby', artist: 'Some Other Band', durationMs: 0 })
    );
    expect(fuzzy.accepted).toBe(false);
  });

  it('prefers a candidate with a known duration over an otherwise equal unknown one', () => {
    const ranked = rankDownloadCandidates(request, [
      candidate({ durationMs: 0, url: 'unknown-duration' }),
      candidate({ durationMs: 209_000, url: 'known-duration' }),
    ]);
    expect(ranked[0].candidate.url).toBe('known-duration');
  });

  it('ranks an exact variant above a remaster and a remaster above a mismatch', () => {
    const ranked = rankDownloadCandidates(request, [
      candidate({ title: 'Daylight (Remaster)', url: 'remaster' }),
      candidate({ title: 'Daylight', url: 'exact' }),
      candidate({ title: 'Daylight (Remix)', url: 'remix' }),
    ]);
    expect(ranked.map((entry) => entry.candidate.url)).toEqual(['exact', 'remaster']);
  });

  it('returns nothing when every candidate is rejected', () => {
    expect(
      rankDownloadCandidates(request, [
        candidate({ artist: 'Wrong Artist' }),
        candidate({ title: 'Daylight (Nightcore)' }),
      ])
    ).toEqual([]);
  });
});
