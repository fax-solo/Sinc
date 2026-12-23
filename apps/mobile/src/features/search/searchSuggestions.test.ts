import { describe, expect, it } from 'vitest';
import { buildSearchSuggestions } from './searchSuggestions';

describe('buildSearchSuggestions', () => {
  it('returns nothing for queries shorter than two characters', () => {
    expect(buildSearchSuggestions({ query: 'a', recent: ['After Dark'] })).toEqual([]);
  });

  it('prefers matching recents, then entities', () => {
    const suggestions = buildSearchSuggestions({
      query: 'af',
      recent: ['After Dark', 'Adele'],
      entities: [{ label: 'After Hours', kind: 'track' }],
    });
    expect(suggestions[0]).toEqual({ label: 'After Dark', kind: 'recent' });
    expect(suggestions.map((entry) => entry.label)).toContain('After Hours');
    expect(suggestions.map((entry) => entry.label)).not.toContain('Adele');
  });

  it('offers a correction only with supporting vocabulary', () => {
    const withEvidence = buildSearchSuggestions({
      query: 'blnding lghts',
      entities: [{ label: 'Blinding Lights', kind: 'track' }],
    });
    expect(withEvidence.some((entry) => entry.kind === 'correction')).toBe(true);
    const withoutEvidence = buildSearchSuggestions({ query: 'blnding lghts' });
    expect(withoutEvidence.some((entry) => entry.kind === 'correction')).toBe(false);
  });

  it('deduplicates by normalized label and respects the limit', () => {
    const suggestions = buildSearchSuggestions({
      query: 'after',
      recent: ['After Dark'],
      entities: [
        { label: 'after dark', kind: 'track' },
        { label: 'After Hours', kind: 'album' },
        { label: 'Afterlife', kind: 'artist' },
      ],
      limit: 2,
    });
    expect(suggestions).toHaveLength(2);
    const labels = suggestions.map((entry) => entry.label.toLowerCase());
    expect(new Set(labels).size).toBe(labels.length);
  });
});
