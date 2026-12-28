import { describe, expect, it } from 'vitest';
import { countIn, parseSpotifyArtist, plainText } from './spotifyArtist';

const ID = '1Xyo4u8uXC1ZmMpatF05PJ';

function page(artist?: object, meta = ''): string {
  const state = { entities: { items: { [`spotify:artist:${ID}`]: artist } } };
  const encoded = Buffer.from(JSON.stringify(state)).toString('base64');
  return `<head>${meta}</head><script id="initialState" type="text/plain">${encoded}</script>`;
}

const PREVIEW =
  '<meta property="og:title" content="The Weeknd"/>' +
  '<meta property="og:description" content="Artist · 121.5M monthly listeners."/>';

describe('parseSpotifyArtist', () => {
  it('reads the exact numbers, the songs and the links', () => {
    const artist = parseSpotifyArtist(
      page({
        profile: {
          name: 'The Weeknd',
          biography: { text: 'Pop &amp; <a href="spotify:album:1">After Hours</a>.' },
          externalLinks: {
            items: [
              { name: 'INSTAGRAM', url: 'https://instagram.com/theweeknd' },
              { name: 'ODD', url: 'javascript:alert(1)' },
            ],
          },
        },
        stats: { followers: 132364483, monthlyListeners: 121485646 },
        discography: {
          latest: { name: 'My Only Vice' },
          albums: { items: [{ releases: { items: [{ name: 'Dawn FM' }] } }] },
          popularReleasesAlbums: { items: [{ name: 'After Hours' }] },
          topTracks: {
            items: [
              { track: { name: 'Blinding Lights', playcount: '5739743912' } },
              { track: { name: 'Hidden', playcount: '0' } },
            ],
          },
        },
      }),
      ID
    );
    expect(artist).toEqual({
      id: ID,
      name: 'The Weeknd',
      url: `https://open.spotify.com/artist/${ID}`,
      monthlyListeners: 121485646,
      followers: 132364483,
      biography: 'Pop & After Hours.',
      links: [{ name: 'INSTAGRAM', url: 'https://instagram.com/theweeknd' }],
      topSongs: [{ title: 'Blinding Lights', playCount: 5739743912 }],
      titles: ['Blinding Lights', 'Hidden', 'My Only Vice', 'After Hours', 'Dawn FM'],
    });
  });

  it('falls back to the rounded number of the link preview', () => {
    expect(parseSpotifyArtist(PREVIEW, ID)).toMatchObject({
      name: 'The Weeknd',
      monthlyListeners: 121_500_000,
      followers: undefined,
      topSongs: [],
    });
    expect(parseSpotifyArtist(page(undefined, PREVIEW), ID)?.monthlyListeners).toBe(121_500_000);
  });

  it('knows a page that is no artist', () => {
    expect(parseSpotifyArtist('<html></html>', ID)).toBeNull();
    expect(parseSpotifyArtist('<script id="initialState">%%%</script>', ID)).toBeNull();
  });
});

describe('reading texts', () => {
  it('turns HTML into words', () => {
    expect(plainText('R&amp;B<br/>it&#39;s &#x1F3A4; &unknown;')).toBe("R&B\nit's 🎤 &unknown;");
  });

  it.each([
    ['273M monthly audience', 273_000_000],
    ['3.5B plays', 3_500_000_000],
    ['27.4K subscribers', 27_400],
    ['39,346,221,342 views', 39_346_221_342],
    ['12 monthly audience', 12],
    ['no number', undefined],
    [undefined, undefined],
  ])('counts %s', (text, value) => {
    expect(countIn(text)).toBe(value);
  });
});
