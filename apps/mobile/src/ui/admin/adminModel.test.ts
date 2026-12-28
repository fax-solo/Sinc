import { expect, it } from 'vitest';
import type { AdminPhone } from '../../services/online/adminApi';
import {
  ago,
  chartTop,
  DAY,
  lastDays,
  newestVersion,
  passes,
  phoneText,
  search,
} from './adminModel';

const phone = (extra: Partial<AdminPhone>): AdminPhone => ({
  install_id: 'sinc-1',
  username: null,
  app_version: null,
  first_seen: 0,
  last_seen: 0,
  blocked: 0,
  block_reason: null,
  model: null,
  os_version: null,
  ...extra,
});

it('fills the days nothing happened on, over a month end', () => {
  const points = lastDays([{ day: '2026-03-01', count: 4 }], 3, new Date(2026, 2, 2, 23));
  expect(points.map((point) => point.value)).toEqual([0, 4, 0]);
  expect(points[0]!.date.getDate()).toBe(28);
});

it('picks a round scale whose middle line is whole', () => {
  expect([0, 4, 5, 9, 11, 41, 100, 101].map(chartTop)).toEqual([4, 4, 6, 10, 20, 60, 100, 200]);
});

it('finds the newest version by number, not by letter', () => {
  const versions = ['0.5.9', '0.5.10', null, '0.4.12'];
  expect(newestVersion(versions.map((app_version) => phone({ app_version })))).toBe('0.5.10');
  expect(newestVersion([])).toBeNull();
});

it('searches for the phrase first, then for its words', () => {
  const phones = [
    phone({ install_id: 'sinc-13', os_version: '14', model: 'samsung SM-A055F' }),
    phone({ install_id: 'sinc-2', os_version: '13', username: 'Nora' }),
  ];
  const find = (query: string) => search(phones, query, phoneText).map((item) => item.install_id);
  expect(find('Android 13')).toEqual(['sinc-2']);
  expect(find('nora 13')).toEqual(['sinc-2']);
  expect(find(' ')).toHaveLength(2);
});

it('filters by time and state', () => {
  const now = 100 * DAY;
  const item = phone({ first_seen: 1, last_seen: now - DAY, blocked: 1 });
  expect(passes(item, 'week', now)).toBe(true);
  expect(passes(item, 'new', now)).toBe(false);
  expect(passes(item, 'blocked', now)).toBe(true);
  expect(passes(item, 'admin', now)).toBe(false);
});

it('says how long ago in words', () => {
  const now = 1_800_000_000_000;
  const words = [0, 5 * 60_000, 3 * 3_600_000, DAY, 3 * DAY].map((past) => ago(now - past, now));
  expect(words).toEqual(['just now', '5 min ago', '3 hr ago', 'yesterday', '3 days ago']);
});
