import { beforeEach, expect, it } from 'vitest';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { hasNewHomePicks, homePicksKey, pickHomeAgain } from './homePicks';

const NOON = new Date(2026, 11, 28, 12).getTime();
const TOMORROW = NOON + 24 * 60 * 60 * 1000;

beforeEach(() => storage.remove(STORAGE_KEYS.HOME_PICKS));

it('stays the same all day, until the listener asks for others', () => {
  expect(homePicksKey(NOON)).toBe('2026-12-28');
  pickHomeAgain(NOON);
  const second = homePicksKey(NOON);
  pickHomeAgain(NOON);
  expect(new Set(['2026-12-28', second, homePicksKey(NOON)]).size).toBe(3);
  expect(hasNewHomePicks(NOON)).toBe(true);
});

it('starts over the next day, and when the saved value is broken', () => {
  pickHomeAgain(NOON);
  expect(homePicksKey(TOMORROW)).toBe('2026-12-29');
  storage.setString(STORAGE_KEYS.HOME_PICKS, '{oops');
  expect(homePicksKey(NOON)).toBe('2026-12-28');
});
