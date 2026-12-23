import { describe, expect, it } from 'vitest';
import {
  assessCandidateQuality,
  detectScript,
  inferLiveEntityIntent,
  looksLikeIdentifier,
  planSearch,
} from './queryPlan.js';

describe('query planning: classification', () => {
  it('detects scripts, including mixed Arabic/Latin input', () => {
    expect(detectScript('Amr Diab')).toBe('latin');
    expect(detectScript('عمرو دياب')).toBe('arabic');
    expect(detectScript('Amr Diab مكانك')).toBe('mixed');
    expect(detectScript('12345')).toBe('other');
  });

  it('recognises identifiers that must never be spell-corrected', () => {
    expect(looksLikeIdentifier('USUM71924612')).toBe(true);
    expect(looksLikeIdentifier('9f2c1c1e-2a4a-4a1e-8a6e-3b2d1c0f9e8d')).toBe(true);
    expect(looksLikeIdentifier('deezer:3135556')).toBe(true);
    expect(looksLikeIdentifier('Halo')).toBe(false);
    expect(looksLikeIdentifier('Blinding Lights')).toBe(false);
  });

  it('marks the trailing token as possibly incomplete only while typing', () => {
    expect(planSearch({ query: 'blinding lig', mode: 'live' }).likelyIncomplete).toBe(true);
    expect(planSearch({ query: 'blinding lig', mode: 'full' }).likelyIncomplete).toBe(false);
    expect(planSearch({ query: 'After Dark - Mr.Kitty', mode: 'live' }).likelyIncomplete).toBe(
      false
    );
  });
});

describe('query planning: bounded variants', () => {
  it('always puts the literal query first', () => {
    const plan = planSearch({ query: 'Blinding Lights', vocabulary: ['Blinding Lights'] });
    expect(plan.queries[0]?.kind).toBe('literal');
    expect(plan.queries[0]?.query).toBe('Blinding Lights');
    expect(plan.queries[0]?.priority).toBe(0);
    expect(plan.queries[0]?.budget).toBeGreaterThan(0);
  });

  it('adds a verified Arabic alias for a Latin artist name', () => {
    const plan = planSearch({ query: 'Amr Diab' });
    const alias = plan.queries.find((entry) => entry.kind === 'alias');
    expect(alias?.query).toBe('عمرو دياب');
    expect(plan.intent).toBe('artist');
  });

  it('adds a Latin alias for an Arabic artist name', () => {
    const plan = planSearch({ query: 'ام كلثوم' });
    expect(
      plan.queries.some((entry) => entry.kind === 'alias' && /umm kulthum/i.test(entry.query))
    ).toBe(true);
  });

  it('never aggressively corrects short valid names', () => {
    for (const query of ['U2', 'ABBA', 'Halo']) {
      const plan = planSearch({ query, vocabulary: ['Hello', 'Abba Gold', 'U2'] });
      expect(plan.queries.some((entry) => entry.kind === 'corrected')).toBe(false);
    }
  });

  it('corrects a longer typo only from local vocabulary evidence', () => {
    const withoutEvidence = planSearch({ query: 'mamaztoa' });
    expect(withoutEvidence.queries.some((entry) => entry.kind === 'corrected')).toBe(false);
    const withEvidence = planSearch({ query: 'mamaztoa', vocabulary: ['Mamazota'] });
    const corrected = withEvidence.queries.find((entry) => entry.kind === 'corrected');
    expect(corrected?.query.toLowerCase()).toBe('mamazota');
  });

  it('separates structured Artist - Title queries', () => {
    const plan = planSearch({ query: 'After Dark - Mr.Kitty' });
    const structured = plan.queries.find((entry) => entry.kind === 'structured');
    expect(structured?.query).toBe('after dark');
    expect(plan.titleHint).toBe('after dark');
    expect(plan.artistHint).toBe('mr kitty');
  });

  it('keeps a version request but plans the base recording too', () => {
    const plan = planSearch({ query: 'Hotel California Live' });
    expect(plan.requestedVersion).toBe('live');
    expect(
      plan.queries.some((entry) => entry.kind === 'version' && entry.query === 'hotel california')
    ).toBe(true);
  });

  it('plans a prefix request for an incomplete multi-word query', () => {
    const plan = planSearch({ query: 'blinding lig', mode: 'live' });
    expect(
      plan.queries.some((entry) => entry.kind === 'prefix' && entry.query === 'blinding')
    ).toBe(true);
  });

  it('plans one generic fallback token for a multi-word query', () => {
    const plan = planSearch({ query: 'After Dark Extra' });
    const fallback = plan.queries.find((entry) => entry.kind === 'fallback');
    expect(fallback).toBeDefined();
    expect(['after', 'dark', 'extra']).toContain(fallback?.query);
  });

  it('bounds the number of variants and deduplicates them', () => {
    const plan = planSearch({
      query: 'After Dark - Mr.Kitty Live',
      vocabulary: ['After Dark Mr Kitty'],
      mode: 'live',
      maxVariants: 4,
    });
    expect(plan.queries.length).toBeLessThanOrEqual(4);
    const keys = plan.queries.map((entry) => entry.query.toLowerCase());
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('never plans a correction for an identifier', () => {
    const plan = planSearch({
      query: 'USUM71924612',
      vocabulary: ['USUM71924613'],
    });
    expect(plan.intent).toBe('identifier');
    expect(plan.queries.some((entry) => entry.kind === 'corrected')).toBe(false);
  });
});

describe('query planning: retrieval assessment', () => {
  it('classifies empty, weak and strong literal rounds', () => {
    expect(assessCandidateQuality({ scores: [] }).quality).toBe('empty');
    expect(assessCandidateQuality({ scores: [40, 12] }).quality).toBe('weak');
    expect(assessCandidateQuality({ scores: [130] }).quality).toBe('strong');
    expect(assessCandidateQuality({ scores: [40], exactMatches: 1 }).quality).toBe('strong');
  });

  it('stops on a strong exact match', () => {
    const assessment = assessCandidateQuality({ scores: [130], correction: 'mamazota' });
    expect(assessment.shouldExpand).toBe(false);
    expect(assessment.reason).toContain('strong');
  });

  it('expands a weak match only when a correction is supported', () => {
    expect(assessCandidateQuality({ scores: [20] }).shouldExpand).toBe(false);
    expect(assessCandidateQuality({ scores: [20], correction: 'mamazota' }).shouldExpand).toBe(
      true
    );
  });

  it('expands an empty result with a supported correction', () => {
    const assessment = assessCandidateQuality({ scores: [], correction: 'mamazota' });
    expect(assessment.quality).toBe('empty');
    expect(assessment.shouldExpand).toBe(true);
    expect(assessment.reason).toContain('correction');
  });

  it('allows one safe fallback for an empty result without a correction', () => {
    expect(assessCandidateQuality({ scores: [] }).shouldExpand).toBe(true);
  });

  it('does not treat a provider failure as an empty result', () => {
    const failed = assessCandidateQuality({ scores: [], hasProviderFailure: true });
    expect(failed.shouldExpand).toBe(false);
    expect(failed.reason).toContain('failed');
    // A correction is evidence of its own and may still be tried.
    expect(
      assessCandidateQuality({
        scores: [],
        correction: 'mamazota',
        hasProviderFailure: true,
      }).shouldExpand
    ).toBe(true);
  });

  it('infers a live artist entity only when artist evidence leads', () => {
    const plan = planSearch({ query: 'Adele', category: 'all', mode: 'live' });
    expect(inferLiveEntityIntent(plan, { artistScore: 2, titleScore: 0, albumScore: 0 })).toBe(
      'artist'
    );
    expect(
      inferLiveEntityIntent(plan, { artistScore: 0, titleScore: 2, albumScore: 0 })
    ).toBeNull();
  });
});
