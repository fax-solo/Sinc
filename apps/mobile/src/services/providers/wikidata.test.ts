import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as HttpModule from './http';

const { fetchJson } = vi.hoisted(() => ({ fetchJson: vi.fn() }));
vi.mock('./http', async (original) => ({
  ...(await original<typeof HttpModule>()),
  providerFetchJson: fetchJson,
}));

import { lookupArtistFacts, parseArtistFacts } from './wikidata';

const row = (values: Record<string, string>) =>
  Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
const answer = (...rows: Record<string, string>[]) => ({ results: { bindings: rows.map(row) } });

describe('wikidata', () => {
  beforeEach(() => fetchJson.mockReset().mockResolvedValue(answer()));

  it('reads the facts and puts the certain artist first', () => {
    const people = parseArtistFacts(
      answer(
        { certain: 'false', spotify: '56chSp36PsMhpQvUn1kdR3' },
        {
          certain: 'true',
          spotify: '1Xyo4u8uXC1ZmMpatF05PJ',
          born: '1990-02-16T00:00:00Z',
          start: 'http://www.wikidata.org/.well-known/genid/1',
          place: 'Toronto',
          home: 'Canada',
          genres: 'pop music|electropop',
          wiki: 'https://en.wikipedia.org/wiki/The_Weeknd',
        }
      )
    );
    expect(people.map((person) => person.certain)).toEqual([true, false]);
    expect(people[0]).toEqual({
      certain: true,
      spotifyId: '1Xyo4u8uXC1ZmMpatF05PJ',
      born: '1990-02-16',
      died: undefined,
      activeSince: undefined,
      hometown: 'Toronto',
      country: 'Canada',
      genres: ['electropop', 'pop music'],
      wikipediaUrl: 'https://en.wikipedia.org/wiki/The_Weeknd',
    });
  });

  it('takes the origin for bands, not for people', () => {
    const [band, person] = parseArtistFacts(
      answer({ origin: 'France' }, { origin: 'Somewhere', born: '1983-05-16T00:00:00Z' })
    );
    expect(band.country).toBe('France');
    expect(person.country).toBeUndefined();
    expect(parseArtistFacts(null)).toEqual([]);
  });

  it('asks for the id and the quoted name', async () => {
    await lookupArtistFacts('The "Kid"', '27');
    const asked = decodeURIComponent(fetchJson.mock.calls[0][0]);
    expect(asked).toContain('wdt:P2722 "27"');
    expect(asked).toContain('"The \\"Kid\\""@en');
    await lookupArtistFacts('Kid', '27" . DROP');
    expect(decodeURIComponent(fetchJson.mock.calls[1][0])).not.toContain('P2722');
  });
});
