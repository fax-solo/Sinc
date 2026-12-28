/**
 * Facts about an artist from Wikidata (free, CC0): birthday, home town, first
 * year, and above all which Spotify page belongs to which Deezer artist.
 */
import { providerFetchJson } from './http';

const TIMEOUT_MS = 9_000;

export interface ArtistFacts {
  /** Filed under the Deezer id. Otherwise only the name is the same. */
  certain: boolean;
  spotifyId?: string;
  /** Dates as `YYYY-MM-DD`. */
  born?: string;
  died?: string;
  activeSince?: string;
  hometown?: string;
  country?: string;
  genres: string[];
  wikipediaUrl?: string;
}

const label = (item: string, name: string): string =>
  `?${item} rdfs:label ?${name} FILTER(LANG(?${name}) = "en")`;

const questionFor = (name: string, deezerId?: string): string => `
SELECT ?a ?certain (SAMPLE(?s) AS ?spotify) (MIN(?b) AS ?born) (SAMPLE(?d) AS ?died)
  (MIN(?f) AS ?start) (MIN(?placeName) AS ?place) (MIN(?homeName) AS ?home)
  (MIN(?originName) AS ?origin) (SAMPLE(?article) AS ?wiki)
  (GROUP_CONCAT(DISTINCT ?genreName; separator="|") AS ?genres)
WHERE {
  ${deezerId ? `{ ?a wdt:P2722 "${deezerId}" . BIND(true AS ?certain) } UNION` : ''}
  { ?a rdfs:label ${JSON.stringify(name)}@en ; wdt:P1902 [] . BIND(false AS ?certain) }
  OPTIONAL { ?a wdt:P1902 ?s }
  OPTIONAL { ?a wdt:P569 ?b }
  OPTIONAL { ?a wdt:P570 ?d }
  OPTIONAL { ?a wdt:P2031|wdt:P571 ?f }
  OPTIONAL { ?a wdt:P19|wdt:P740 ?p . ${label('p', 'placeName')} }
  OPTIONAL { ?a wdt:P27 ?h . ${label('h', 'homeName')} }
  OPTIONAL { ?a wdt:P495 ?o . ${label('o', 'originName')} }
  OPTIONAL { ?a wdt:P136 ?g . ${label('g', 'genreName')} }
  OPTIONAL { ?article schema:about ?a ; schema:isPartOf <https://en.wikipedia.org/> }
} GROUP BY ?a ?certain LIMIT 6`;

type Binding = Record<string, { value?: string } | undefined>;

export function parseArtistFacts(response: unknown): ArtistFacts[] {
  const rows = (response as { results?: { bindings?: Binding[] } } | null)?.results?.bindings ?? [];
  const facts = rows.map((row): ArtistFacts => {
    const text = (key: string) => row[key]?.value?.trim() || undefined;
    // An unknown date is an address instead.
    const date = (key: string) => /^\d{4}-\d{2}-\d{2}/.exec(text(key) ?? '')?.[0];
    const spotifyId = text('spotify');
    const wikipediaUrl = text('wiki');
    return {
      certain: text('certain') === 'true',
      spotifyId: /^[A-Za-z0-9]{22}$/.test(spotifyId ?? '') ? spotifyId : undefined,
      born: date('born'),
      died: date('died'),
      activeSince: date('start'),
      hometown: text('place'),
      // People carry the origin of some of their works as well, bands their own.
      country: text('home') ?? (text('born') ? undefined : text('origin')),
      // Wikidata lists them in another order every time.
      genres: (text('genres') ?? '').split('|').filter(Boolean).sort(),
      wikipediaUrl: wikipediaUrl?.startsWith('https://en.wikipedia.org/')
        ? wikipediaUrl
        : undefined,
    };
  });
  return facts.sort((a, b) => Number(b.certain) - Number(a.certain));
}

/** Everyone it could be, the certain one first. */
export async function lookupArtistFacts(
  name: string,
  deezerId?: string,
  signal?: AbortSignal
): Promise<ArtistFacts[]> {
  const question = questionFor(name, /^\d+$/.test(deezerId ?? '') ? deezerId : undefined);
  const response = await providerFetchJson<unknown>(
    `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(
      question.replace(/\s+/g, ' ').trim()
    )}`,
    { headers: { Accept: 'application/sparql-results+json' }, signal },
    TIMEOUT_MS
  );
  return parseArtistFacts(response);
}
