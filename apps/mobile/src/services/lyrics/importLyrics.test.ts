import { describe, expect, it } from 'vitest';
import {
  MAX_LYRICS_DOCUMENT_BYTES,
  parseEnhancedLrc,
  parseTimedLyrics,
  parseTtml,
  parseTtmlDocument,
  parseTtmlTime,
  utf8ByteLength,
} from './importLyrics';

describe('parseTtmlTime', () => {
  it('reads seconds, clock times and millisecond suffixes', () => {
    expect(parseTtmlTime('12.5')).toBe(12_500);
    expect(parseTtmlTime('1:02.5')).toBe(62_500);
    expect(parseTtmlTime('00:01:02.500')).toBe(62_500);
    expect(parseTtmlTime('500ms')).toBe(500);
    expect(parseTtmlTime('')).toBeNull();
    expect(parseTtmlTime('nope')).toBeNull();
  });

  it('rejects negative, non-finite and absurd timestamps', () => {
    expect(parseTtmlTime('-1')).toBeNull();
    expect(parseTtmlTime('-1:00.000')).toBeNull();
    expect(parseTtmlTime('999999:00.000')).toBeNull();
    expect(parseTtmlTime('NaN:00')).toBeNull();
    expect(parseTtmlTime('1:2:3:4')).toBeNull();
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
    expect(lines[0].words?.map((word) => word.text)).toEqual(['Hello ', 'world']);
    expect(lines[0].words?.[0].endMs).toBe(10_500);
    expect(lines[1].text).toBe('Plain line');
    expect(lines[1].words).toBeUndefined();
  });

  it('keeps nested span text exactly once', () => {
    const lines = parseTtml(
      '<p begin="1" end="4"><span begin="1" end="4">Outer <span begin="1.5" end="2">inner</span> tail</span></p>'
    );
    expect(lines[0].text).toBe('Outer inner tail');
    expect(lines[0].words).toBeUndefined();
  });

  it('keeps background vocals as a separate timed row', () => {
    const lines = parseTtml(
      '<p begin="5" end="8"><span begin="5" end="5.5">Lead </span><span begin="5.5" end="5.8">singer</span><span ttm:role="x-bg" begin="5.8" end="6">harmony</span></p>'
    );
    expect(lines[0].text).toBe('Lead singer');
    expect(lines[0].words?.map((word) => word.text)).toEqual(['Lead ', 'singer']);
    expect(lines[0].background).toEqual([
      { timeMs: 5800, endMs: 6000, text: 'harmony', background: true },
    ]);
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
    expect(parseTtml('<p begin="1" end="2">&#x1F600;</p>')[0]?.text).toBe('😀');
  });

  it('never crashes on malformed numeric entities', () => {
    const lines = parseTtml(
      '<p begin="1" end="2">a &#9999999999; b &#xD800; c &#x110000; d &#; e</p>'
    );
    expect(lines[0]?.text).toBe('a &#9999999999; b &#xD800; c &#x110000; d &#; e');
  });

  it('ignores commented-out paragraphs and handles incomplete XML', () => {
    const commented = parseTtml('<!-- <p begin="1">fake</p> --><p begin="2" end="3">real</p>');
    expect(commented.map((line) => line.text)).toEqual(['real']);

    const incomplete = parseTtml('<p begin="1" end="3"><span begin="1" end="2">Hello ');
    expect(incomplete[0]?.text).toBe('Hello');
    expect(incomplete[0]?.words?.[0]?.timeMs).toBe(1000);
  });

  it('drops an end that is not after the start', () => {
    const lines = parseTtml('<p begin="5" end="4">Backwards</p>');
    expect(lines[0]?.timeMs).toBe(5000);
    expect(lines[0]?.endMs).toBeUndefined();
  });

  it('preserves untimed words instead of discarding them for a word label', () => {
    const lines = parseTtml(
      '<p begin="10" end="14"><span begin="10" end="11">Timed</span> untimed words</p>'
    );
    expect(lines[0]?.text).toBe('Timed untimed words');
    expect(lines[0]?.words).toBeUndefined();
  });

  it('parses the mixed second/clock timestamps real AMLL files use', () => {
    // Shape taken from amll-ttml-db: spans in seconds, later ones in m:ss.SSS.
    const lines = parseTtml(
      '<p begin="20.519" end="23.530">' +
        '<span begin="20.519" end="20.942">a</span>' +
        '<span begin="20.942" end="23.530">b</span></p>' +
        '<p begin="57.561" end="1:01.519">' +
        '<span begin="57.561" end="1:00.191">c</span>' +
        '<span begin="1:00.191" end="1:01.519">d</span></p>'
    );
    expect(lines[0]?.timeMs).toBe(20_519);
    expect(lines[1]?.timeMs).toBe(57_561);
    expect(lines[1]?.endMs).toBe(61_519);
    expect(lines[1]?.words?.map((word) => word.text)).toEqual(['c', 'd']);
  });

  it('joins translated spans without injecting spaces into CJK', () => {
    const lines = parseTtml(
      '<p begin="1" end="3"><span begin="1" end="2">x</span>' +
        '<span ttm:role="x-translation">こん</span>' +
        '<span ttm:role="x-translation">にちは</span></p>'
    );
    expect(lines[0]?.translation).toBe('こんにちは');

    const arabic = parseTtml(
      '<p begin="1" end="3"><span begin="1" end="2">x</span>' +
        '<span ttm:role="x-translation">مرحبا</span>' +
        '<span ttm:role="x-translation">بالعالم</span></p>'
    );
    expect(arabic[0]?.translation).toBe('مرحبا بالعالم');
  });
});

describe('document size limit', () => {
  it('counts UTF-8 bytes, not UTF-16 code units', () => {
    expect(utf8ByteLength('abc')).toBe(3);
    expect(utf8ByteLength('é')).toBe(2);
    expect(utf8ByteLength('歌')).toBe(3);
    expect(utf8ByteLength('😀')).toBe(4);
  });

  it('rejects a document that is under the limit in code units but over it in bytes', () => {
    const emoji = '😀'.repeat(MAX_LYRICS_DOCUMENT_BYTES / 4 + 1);
    expect(emoji.length).toBeLessThan(MAX_LYRICS_DOCUMENT_BYTES);
    expect(parseTimedLyrics(emoji, 'track-1')).toBeNull();
  });
});

describe('parseEnhancedLrc', () => {
  it('keeps inline word timestamps and their original spacing', () => {
    const lines = parseEnhancedLrc('[00:10.00]Hello <00:10.50>world <00:11.20>again');
    expect(lines[0].timeMs).toBe(10_000);
    expect(lines[0].text).toBe('Hello world again');
    expect(lines[0].words).toEqual([
      { timeMs: 10_000, endMs: 10_500, text: 'Hello ' },
      { timeMs: 10_500, endMs: 11_200, text: 'world ' },
      { timeMs: 11_200, text: 'again' },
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

  it('keeps TTML word timing instead of flattening it to LRC', () => {
    const lyrics = parseTimedLyrics(
      '<p begin="1" end="4"><span begin="1" end="2">Hello </span><span begin="2" end="3">world</span></p>',
      'track-1'
    );
    expect(lyrics?.lines[0]?.words?.map((word) => word.text)).toEqual(['Hello ', 'world']);
  });
});

describe('parseTtml edge cases', () => {
  it('falls back to line sync when untimed words cannot be placed', () => {
    const lines = parseTtml(
      '<p begin="10" end="14"><span>Untimed </span><span begin="11" end="12">timed</span></p>'
    );
    expect(lines[0].text).toBe('Untimed timed');
    expect(lines[0].words).toBeUndefined();
  });

  it('keeps separator punctuation on the nearest timed unit', () => {
    const lines = parseTtml(
      '<p begin="1" end="3"><span begin="1" end="2">Hello</span>! <span begin="2" end="3">World</span></p>'
    );
    expect(lines[0].words?.map((word) => word.text)).toEqual(['Hello! ', 'World']);
  });

  it('flushes unclosed spans instead of dropping the line', () => {
    const lines = parseTtml('<p begin="1" end="2"><span begin="1">Hi</p>');
    expect(lines[0].text).toBe('Hi');
    expect(lines[0].words?.[0]?.timeMs).toBe(1000);
  });

  it('does not emit a parent span that merely wraps timed children', () => {
    const lines = parseTtml(
      '<p begin="1" end="5"><span begin="1" end="4">Outer <span begin="1.5" end="2">inner</span></span></p>'
    );
    expect(lines[0].text).toBe('Outer inner');
    // The untimed remainder contains real words, so the line stays line-synced
    // rather than dropping them from a partial word track.
    expect(lines[0].words).toBeUndefined();
  });

  it('keeps nested background syllables separate from the lead', () => {
    const lines = parseTtml(
      '<p begin="1" end="5"><span begin="1" end="2">Lead </span><span ttm:role="x-bg" begin="2" end="4"><span begin="2" end="3">ooh</span><span begin="3" end="4">ahh</span></span></p>'
    );
    expect(lines[0].text).toBe('Lead');
    expect(lines[0].words?.map((word) => word.text)).toEqual(['Lead']);
    expect(lines[0].background?.map((word) => word.text)).toEqual(['ooh', 'ahh']);
  });

  it('records multiple speakers on the line and its words', () => {
    const lines = parseTtml(
      '<p begin="1" end="3" ttm:agent="v2"><span begin="1" end="2">Hi</span></p>'
    );
    expect(lines[0].speaker).toBe('v2');
    expect(lines[0].words?.[0]?.speaker).toBe('v2');
  });

  it('attaches romanization spans and paragraphs', () => {
    const lines = parseTtml(
      '<p begin="1" end="3"><span begin="1" end="2">こんにちは</span><span ttm:role="x-roman">konnichiwa</span></p>' +
        '<p begin="3" end="5">また</p><p begin="3" end="5" ttm:role="x-roman">mata</p>'
    );
    expect(lines[0].romanization).toBe('konnichiwa');
    expect(lines[1].romanization).toBe('mata');
  });

  it('reads the document language and marks instrumental lines', () => {
    const document = parseTtmlDocument(
      '<tt xml:lang="ja"><p begin="1" end="2">♪</p><p begin="2" end="3">歌</p></tt>'
    );
    expect(document.language).toBe('ja');
    expect(document.lines[0]?.instrumental).toBe(true);
    expect(document.lines[1]?.instrumental).toBeUndefined();
  });

  it('deduplicates identical timestamp + text entries', () => {
    const lines = parseTtml('<p begin="1" end="2">Same</p><p begin="1" end="2">Same</p>');
    expect(lines).toHaveLength(1);
  });
});

describe('parseEnhancedLrc edge cases', () => {
  it('keeps every line stamp on a repeated row', () => {
    const lines = parseEnhancedLrc('[00:10.00][00:20.00]Hello <00:10.50>world');
    expect(lines.map((line) => line.timeMs)).toEqual([10_000, 20_000]);
    expect(lines[0]?.words).toHaveLength(2);
    expect(lines[1]?.words).toBeUndefined();
  });

  it('applies the [offset:] metadata tag to lines and words', () => {
    const lines = parseEnhancedLrc('[offset:500]\n[00:10.00]Hello <00:10.50>world');
    expect(lines[0]?.timeMs).toBe(10_500);
    expect(lines[0]?.words?.[1]?.timeMs).toBe(11_000);
  });

  it('does not slice lyric text at a later bracket', () => {
    const lines = parseEnhancedLrc('[00:10.00]Hello [world]');
    expect(lines[0]?.text).toBe('Hello [world]');
  });

  it('ignores metadata-only rows', () => {
    expect(parseEnhancedLrc('[ar:Someone]\n[ti:Title]')).toEqual([]);
  });
});
