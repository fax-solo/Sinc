/**
 * Bounded, network-free autocomplete.
 *
 * Suggestions come from what the device already knows: recent searches, the
 * local library and the entities of the current (cached) search results. A
 * spelling correction is offered only when the local vocabulary supports one,
 * so typing never triggers extra provider requests.
 */
import { normalizeText, scoreEntityName, suggestSpelling } from '@sinc/shared';

export type SuggestionKind = 'recent' | 'artist' | 'track' | 'album' | 'playlist' | 'correction';

export interface SuggestionEntity {
  label: string;
  kind: Exclude<SuggestionKind, 'recent' | 'correction'>;
}

export interface SearchSuggestion {
  label: string;
  kind: SuggestionKind;
}

export interface SuggestionInput {
  query: string;
  recent?: string[];
  entities?: SuggestionEntity[];
  limit?: number;
}

export function buildSearchSuggestions(input: SuggestionInput): SearchSuggestion[] {
  const raw = input.query.trim();
  if (raw.length < 2) return [];
  const limit = Math.max(1, input.limit ?? 6);
  const norm = normalizeText(raw);
  if (!norm) return [];

  const collected: Array<{ suggestion: SearchSuggestion; score: number; priority: number }> = [];
  const seen = new Set<string>();
  const push = (label: string, kind: SuggestionKind, score: number, priority: number): void => {
    const trimmed = label.trim();
    const key = normalizeText(trimmed);
    if (!key || seen.has(key)) return;
    seen.add(key);
    collected.push({ suggestion: { label: trimmed, kind }, score, priority });
  };

  // Recents keep their recency order but only when the prefix actually matches.
  (input.recent ?? []).forEach((recent, index) => {
    const value = normalizeText(recent);
    if (!value) return;
    if (value.startsWith(norm)) {
      push(recent, 'recent', 100 - Math.min(20, index), 0);
    } else if (value.includes(norm)) {
      push(recent, 'recent', 70 - Math.min(20, index), 0);
    }
  });

  const entities = input.entities ?? [];
  for (const entity of entities) {
    const score = scoreEntityName(raw, entity.label);
    if (score > 0) push(entity.label, entity.kind, score, 1);
  }

  // A correction is the last resort: an entity that already matches the typed
  // text is a better suggestion than a different spelling of it. When the
  // corrected phrase is already listed, it is promoted to a correction entry
  // so the UI can say "did you mean" instead of showing it twice.
  const corrected = suggestSpelling(
    raw,
    entities.map((entity) => entity.label)
  );
  if (corrected && normalizeText(corrected) !== norm) {
    const key = normalizeText(corrected);
    const existingIndex = collected.findIndex(
      (entry) => normalizeText(entry.suggestion.label) === key
    );
    if (existingIndex >= 0) {
      seen.delete(key);
      collected.splice(existingIndex, 1);
    }
    push(corrected, 'correction', 50, 2);
  }

  return collected
    .sort(
      (a, b) =>
        a.priority - b.priority ||
        b.score - a.score ||
        a.suggestion.label.localeCompare(b.suggestion.label)
    )
    .slice(0, limit)
    .map((entry) => entry.suggestion);
}
