import { describe, expect, it } from 'vitest';
import { decodeBase64Text } from './base64';

const encoded = (text: string) => Buffer.from(text, 'utf8').toString('base64');

describe('decodeBase64Text', () => {
  it.each(['', 'a', 'ab', 'abc', '{"name":"Beyoncé"}', 'عمرو دياب', '王菲', 'GIVĒON 🎤'])(
    'reads %s',
    (text) => {
      expect(decodeBase64Text(encoded(text))).toBe(text);
    }
  );

  it('reads long texts and ignores line breaks', () => {
    const text = 'Ghaba غابة 🎵 '.repeat(3000);
    expect(decodeBase64Text(encoded(text).replace(/(.{76})/g, '$1\n'))).toBe(text);
  });
});
