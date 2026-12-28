import { beforeEach, expect, it } from 'vitest';
import { storage } from '../../utils/storage';
import { resetPageCacheForTests, savePage } from './pageCache';

beforeEach(() => {
  storage.clear();
  resetPageCacheForTests();
});

const saved = () =>
  storage
    .keys()
    .filter((key) => key !== 'hub:index')
    .sort();

it('keeps the latest pages of each kind', () => {
  for (const key of ['a', 'b', 'c']) savePage('hub:page:', key, { key }, 2);
  savePage('hub:page:', 'b', { again: true }, 2);
  savePage('hub:page:', 'd', {}, 2);
  savePage('hub:numbers:', 'a', {}, 2);
  expect(saved()).toEqual(['hub:numbers:a', 'hub:page:b', 'hub:page:d']);
  expect(storage.getObject('hub:page:b')).toEqual({ again: true });
});

it('removes what older versions left behind, and nothing else', () => {
  storage.setString('hub:artist_hub_v2:1', 'old');
  storage.setString('sinc.library', 'mine');
  savePage('hub:page:', 'a', {}, 2);
  expect(saved()).toEqual(['hub:page:a', 'sinc.library']);
});
