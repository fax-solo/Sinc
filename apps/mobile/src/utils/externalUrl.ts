/**
 * URL validation for links that come from external data (provider attribution,
 * contributor profiles). Only absolute http(s) URLs may be handed to the OS
 * opener: `javascript:`, `data:`, `file:` or `intent:` URLs are refused.
 */
export function safeExternalUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // http(s) scheme, an authority, and no whitespace/control characters.
  if (!/^https?:\/\/[^\s/$.?#][^\s]*$/i.test(trimmed)) return null;
  return trimmed;
}
