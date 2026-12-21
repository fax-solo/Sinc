import { describe, expect, it } from 'vitest';
import { parseEnhancedLrc, parseTimedLyrics, parseTtml, parseTtmlTime } from './importLyrics';

describe('parseTtmlTime', () => {
  it('reads seconds, clock times and millisecond suffixes', () => {
    expect(parseTtmlTime('12.5')).toBe(12_500);
    expect(parseTtmlTime('1:02.5')).toBe(62_500);
    expect(parseTtmlTime('00:01:02.500')).toBe(62_500);
    expect(parseTtmlTime('500ms')).toBe(500);
    expect(parseTtmlTime('')).toBeNull();
    expect(parseTtmlTime('nope')).toBeNull();
  });
});

describe('parseTtml', () => {
  it('parses lines with timed word spans and fills missing word ends', () => {
    const lines = parseTtml(`
      <tt><body><div>
        <p begin="00:00:10.000" end="00:00:13.000">
          <span begin="10.0" end="10.5">Hello</span>
          <span begin="10.5" end="11.2">world</span>
        </p>
        <p begin="13.0" end="16.0">Plain line</p>
      </div></body></tt>
    `);

    expect(lines).toHaveLength(2);
    expect(lines[0].timeMs).toBe(10_000);
    expect(lines[0].endMs).toBe(13_000);
    expect(lines[0].text).toBe('Hello world');
    expect(lines[0].words?.map((word) => word.text)).toEqual(['Hello', 'world']);
    expect(lines[0].words?.[0].endMs).toBe(10_500);
    expect(lines[1].text).toBe('Plain line');
    expect(lines[1].words).toBeUndefined();
  });

  it('keeps nested span text exactly once', () => {
    const lines = parseTtml(
      '<p begin="1" end="4"><span begin="1" end="4">Outer <span begin="1.5" end="2">inner</span> tail</span></p>'
    );
    expect(lines[0].text).toBe('Outer inner tail');
    expect(lines[0].words?.map((word) => word.text)).toContain('inner');
  });

  it('keeps background vocals as a separate timed row', () => {
    const lines = parseTtml(
      '<p begin="5" end="8"><span begin="5" end="5.5">Lead</span><span begin="5.5" end="5.8">singer</span><span ttm:role="x-bg" begin="5.8" end="6">harmony</span></p>'
    );
    expect(lines[0].text).toBe('Lead singer');
    expect(lines[0].words?.map((word) => word.text)).toEqual(['Lead', 'singer']);
    expect(lines[0].background).toEqual([{ timeMs: 5800, endMs: 6000, text: 'harmony' }]);
  });

  it('attaches translation spans and translation paragraphs', () => {
    const lines = parseTtml(
      '<p begin="1" end="3"><span begin="1" end="2">Hello</span><span ttm:role="x-translation">مرحبا</span></p>' +
        '<p begin="3" end="5">Bye</p>' +
        '<p begin="3" end="5" ttm:role="x-translation">وداعا</p>'
    );
    expect(lines[0].translation).toBe('مرحبا');
    expect(lines[1].translation).toBe('وداعا');
  });

  it('decodes XML entities', () => {
    const lines = parseTtml('<p begin="1" end="2">Rock &amp; Roll &#9835;</p>');
    expect(lines[0].text).toBe('Rock & Roll ♫');
  });
});

describe('parseEnhancedLrc', () => {
  it('keeps inline word timestamps', () => {
    const lines = parseEnhancedLrc('[00:10.00]Hello <00:10.50>world <00:11.20>again');
    expect(lines[0].timeMs).toBe(10_000);
    expect(lines[0].text).toBe('Hello world again');
    expect(lines[0].words).toEqual([
      { timeMs: 10_000, endMs: 10_500, text: 'Hello' },
      { timeMs: 10_500, endMs: 11_200, text: 'world' },
      { timeMs: 11_200, endMs: undefined, text: 'again' },
    ]);
  });

  it('leaves plain LRC without word timing', () => {
    const lines = parseEnhancedLrc('[00:10.00]Just a line');
    expect(lines[0].text).toBe('Just a line');
    expect(lines[0].words).toBeUndefined();
  });
});

describe('parseTimedLyrics', () => {
  it('wraps a parsed file as cacheable TrackLyrics', () => {
    const lyrics = parseTimedLyrics('[00:01.00]Hello <00:01.50>world', 'track-1');
    expect(lyrics?.trackId).toBe('track-1');
    expect(lyrics?.provider).toBe('imported');
    expect(lyrics?.synced).toBe(true);
  });

  it('returns null for a file with no timed lines', () => {
    expect(parseTimedLyrics('just some text', 'track-1')).toBeNull();
    expect(parseTimedLyrics('', 'track-1')).toBeNull();
  });
});
