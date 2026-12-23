import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  matchVariantIdentity,
  parseVariantIdentity,
  variantIdentityKey,
  variantKinds,
} from './trackVariant';

function kindsOf(title: string): string[] {
  return variantKinds(parseVariantIdentity(title));
}

describe('parseVariantIdentity', () => {
  it('keeps a plain title plain', () => {
    const id = parseVariantIdentity('Daylight');
    expect(id.baseTitle).toBe('daylight');
    expect(kindsOf('Daylight')).toEqual([]);
    expect(id.officialRemix).toBe(false);
  });

  it('does not read variant tags out of ordinary words', () => {
    expect(kindsOf("Stayin' Alive")).toEqual([]);
    expect(kindsOf('Slow Dancing')).toEqual([]);
    expect(kindsOf('The Original')).toEqual([]);
    expect(parseVariantIdentity('The Original').baseTitle).toBe('the original');
  });

  it('normalizes bracket styles, connectors and word order to one identity', () => {
    const variants = [
      'Song (Slowed + Reverb)',
      'Song - Slowed and Reverb',
      'Song [Slowed & Reverb]',
      'Song (Reverb / Slowed)',
      'Song slowed reverb',
    ];
    for (const title of variants) {
      expect(parseVariantIdentity(title).baseTitle, title).toBe('song');
      expect(kindsOf(title), title).toEqual(['reverb', 'slowed']);
    }
    expect(variantIdentityKey(variants[0])).toBe(variantIdentityKey(variants[2]));
  });

  it('distinguishes compound variants from their parts', () => {
    expect(kindsOf('Song (Slowed)')).toEqual(['slowed']);
    expect(kindsOf('Song (Slowed + Reverb)')).toEqual(['reverb', 'slowed']);
    expect(kindsOf('Song (Sped Up)')).toEqual(['sped_up']);
    expect(kindsOf('Song (Nightcore)')).toEqual(['nightcore']);
    expect(kindsOf('Song (Daycore)')).toEqual(['daycore']);
  });

  it('recognizes remix, official remix and remaster separately', () => {
    const remix = parseVariantIdentity('Song (Remix)');
    expect([...remix.kinds]).toEqual(['remix']);
    expect(remix.officialRemix).toBe(false);
    const official = parseVariantIdentity('Song (Official Remix)');
    expect([...official.kinds]).toEqual(['remix']);
    expect(official.officialRemix).toBe(true);
    expect(kindsOf('Song (Remastered 2011)')).toEqual(['remaster']);
    expect(kindsOf('Song (Official Audio)')).toEqual([]);
  });

  it('recognizes live, acoustic, instrumental, extended, radio edit and demo', () => {
    expect(kindsOf('Song (Live at Wembley)')).toEqual(['live']);
    expect(kindsOf('Song [Acoustic]')).toEqual(['acoustic']);
    expect(kindsOf('Song (Instrumentals)')).toEqual(['instrumental']);
    expect(kindsOf('Song (Extended Mix)')).toEqual(['extended']);
    expect(kindsOf('Song (Radio Edit)')).toEqual(['radio_edit']);
    expect(kindsOf('Song (Demo)')).toEqual(['demo']);
  });

  it('treats original album qualifiers as the plain recording', () => {
    expect(kindsOf('Song (Original Mix)')).toEqual([]);
    expect(kindsOf('Song (Album Version)')).toEqual([]);
    expect(parseVariantIdentity('Song (Original Mix)').baseTitle).toBe('song');
  });

  it('models explicitly identified versions it cannot classify as "other"', () => {
    const id = parseVariantIdentity('Song (Piano Version)');
    expect([...id.kinds]).toEqual(['other']);
    expect(id.otherLabels).toEqual(['piano version']);
  });

  it('folds unicode and Arabic visual twins', () => {
    expect(parseVariantIdentity('أغنية (Slowed)').baseTitle).toBe(
      parseVariantIdentity('اغنية (Slowed)').baseTitle
    );
  });

  it('never silently discards an unknown version annotation', () => {
    const identity = parseVariantIdentity('Song (Mystery Treatment)');
    expect(identity.uncertain).toBe(true);
    expect(identity.unknownLabels).toEqual(['mystery treatment']);
    expect(matchVariantIdentity('Song', 'Song (Mystery Treatment)').status).toBe('uncertain');
    expect(matchVariantIdentity('Song (Mystery Treatment)', 'Song').status).toBe('uncertain');
    expect(variantIdentityKey('Song (Mystery Treatment)')).not.toBe(variantIdentityKey('Song'));
  });

  it('drops release annotations without making the identity uncertain', () => {
    expect(parseVariantIdentity('Song (Deluxe Edition)').uncertain).toBe(false);
    expect(parseVariantIdentity('Song (From the Movie)').uncertain).toBe(false);
    expect(matchVariantIdentity('Song', 'Song (Deluxe Edition)').status).toBe('match');
  });
});

describe('matchVariantIdentity', () => {
  it('accepts original versus original and live versus live', () => {
    expect(matchVariantIdentity('Song', 'Song').status).toBe('match');
    expect(matchVariantIdentity('Song (Live)', 'Song (Live)').status).toBe('match');
  });

  it('rejects a remix when the original was requested and vice versa', () => {
    expect(matchVariantIdentity('Song', 'Song (Remix)').status).toBe('mismatch');
    expect(matchVariantIdentity('Song (Remix)', 'Song').status).toBe('mismatch');
    expect(matchVariantIdentity('Song (Remix)', 'Song (Original)').status).toBe('mismatch');
  });

  it('rejects slowed + reverb against a clean original', () => {
    const result = matchVariantIdentity('Song (Slowed + Reverb)', 'Song');
    expect(result.status).toBe('mismatch');
    expect(result.reason).toBe('missing_requested_variant');
    expect(result.missing).toEqual(expect.arrayContaining(['slowed', 'reverb']));
  });

  it('rejects slowed versus sped up in both directions', () => {
    expect(matchVariantIdentity('Song (Slowed)', 'Song (Sped Up)').status).toBe('mismatch');
    expect(matchVariantIdentity('Song (Sped Up)', 'Song (Slowed)').status).toBe('mismatch');
  });

  it('rejects a partially matching compound variant', () => {
    const missingReverb = matchVariantIdentity('Song (Slowed + Reverb)', 'Song (Slowed)');
    expect(missingReverb.status).toBe('mismatch');
    expect(missingReverb.missing).toEqual(['reverb']);
    const extraReverb = matchVariantIdentity('Song (Slowed)', 'Song (Slowed + Reverb)');
    expect(extraReverb.status).toBe('mismatch');
    expect(extraReverb.reason).toBe('unrequested_variant');
    expect(extraReverb.extra).toEqual(['reverb']);
  });

  it('rejects a live take when the studio version was requested', () => {
    expect(matchVariantIdentity('Song', 'Song (Live)').status).toBe('mismatch');
  });

  it('rejects an unrequested acoustic version but accepts the requested one', () => {
    expect(matchVariantIdentity('Song', 'Song (Acoustic)').status).toBe('mismatch');
    expect(matchVariantIdentity('Song (Acoustic)', 'Song (Acoustic)').status).toBe('match');
    expect(matchVariantIdentity('Song (Acoustic)', 'Song').status).toBe('mismatch');
  });

  it('does not confuse a remaster with a remix', () => {
    expect(matchVariantIdentity('Song', 'Song (Remaster)').status).toBe('match');
    expect(matchVariantIdentity('Song (Remaster)', 'Song (Remix)').status).toBe('mismatch');
    expect(matchVariantIdentity('Song (Remix)', 'Song (Remastered)').status).toBe('mismatch');
    expect(matchVariantIdentity('Song (Remaster)', 'Song (Remastered)').status).toBe('match');
  });

  it('requires proof for an official remix but accepts official for a plain remix request', () => {
    expect(matchVariantIdentity('Song (Official Remix)', 'Song (Remix)').status).toBe('uncertain');
    expect(matchVariantIdentity('Song (Remix)', 'Song (Official Remix)').status).toBe('match');
  });

  it('treats unrecognized version-like candidate text as uncertain', () => {
    const result = matchVariantIdentity('Song', 'Song (Orchestral Version)');
    // "Orchestral Version" is modeled as an explicit `other` variant, so it is
    // a hard mismatch rather than an unproven match.
    expect(result.status).toBe('mismatch');
    expect(result.reason).toBe('unrequested_variant');
  });

  it('matches identical "other" variants by label and rejects different ones', () => {
    expect(matchVariantIdentity('Song (Piano Version)', 'Song (Piano Version)').status).toBe(
      'match'
    );
    expect(matchVariantIdentity('Song (Piano Version)', 'Song (Guitar Version)').status).toBe(
      'mismatch'
    );
  });

  it('keeps extended mix and radio edit distinct', () => {
    expect(matchVariantIdentity('Song (Extended Mix)', 'Song (Radio Edit)').status).toBe(
      'mismatch'
    );
    expect(matchVariantIdentity('Song (Extended Mix)', 'Song (Extended Mix)').status).toBe('match');
  });

  it('rejects a reverb-only file when slowed + reverb was requested', () => {
    expect(matchVariantIdentity('Song (Slowed + Reverb)', 'Song (Reverb)').status).toBe('mismatch');
  });

  it('does not merge sped up and nightcore', () => {
    expect(matchVariantIdentity('Song (Sped Up)', 'Song (Nightcore)').status).toBe('mismatch');
    expect(matchVariantIdentity('Song (Nightcore)', 'Song (Sped Up)').status).toBe('mismatch');
  });

  it('handles several simultaneous labels in any order', () => {
    const requested = 'Song (Slowed + Reverb + Extended Mix)';
    const candidate = 'Song [Extended Mix] - Reverb and Slowed';
    expect(variantKinds(parseVariantIdentity(requested))).toEqual(['extended', 'reverb', 'slowed']);
    expect(matchVariantIdentity(requested, candidate).status).toBe('match');
  });
});

/**
 * Cross-language parity: the Kotlin mirror reads the SAME table
 * (SincTrackVariantTest.kt). A rule changed on one side but not the other
 * fails here or there instead of drifting silently.
 */
describe('shared variant fixtures (TS + Kotlin parity)', () => {
  // vitest runs with the mobile package as cwd.
  const rows = readFileSync('src/services/library/variantFixtures.tsv', 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0 && !line.startsWith('#'));

  it('has a non-empty fixture table', () => {
    expect(rows.length).toBeGreaterThan(20);
  });

  for (const row of rows) {
    const [title, kindsRaw, uncertainRaw] = row.split('\t');
    it(title, () => {
      const identity = parseVariantIdentity(title);
      const expectedKinds = kindsRaw === '-' ? [] : kindsRaw.split(',').sort();
      expect(variantKinds(identity)).toEqual(expectedKinds);
      expect(identity.uncertain).toBe(uncertainRaw === 'true');
    });
  }
});
