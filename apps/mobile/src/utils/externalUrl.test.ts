import { describe, expect, it } from 'vitest';
import { safeExternalUrl } from './externalUrl';

describe('safeExternalUrl', () => {
  it('accepts absolute http(s) links', () => {
    expect(safeExternalUrl('https://spicylyrics.org/uid/1')).toBe('https://spicylyrics.org/uid/1');
    expect(safeExternalUrl('  http://example.test/a?b=1  ')).toBe('http://example.test/a?b=1');
  });

  it('rejects schemes that can execute or reach local files', () => {
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(safeExternalUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(safeExternalUrl('file:///data/user/0/com.sinc.app/secret')).toBeNull();
    expect(safeExternalUrl('intent://scan/#Intent;scheme=zxing;end')).toBeNull();
  });

  it('rejects relative, empty and malformed values', () => {
    expect(safeExternalUrl(undefined)).toBeNull();
    expect(safeExternalUrl(null)).toBeNull();
    expect(safeExternalUrl('')).toBeNull();
    expect(safeExternalUrl('/uid/1')).toBeNull();
    expect(safeExternalUrl('https://')).toBeNull();
    expect(safeExternalUrl('https://exa mple.test')).toBeNull();
  });
});
