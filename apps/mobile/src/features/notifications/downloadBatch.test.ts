import { describe, expect, it } from 'vitest';
import type { DownloadPhase, DownloadRecord } from '../../services/library/downloadsStore';
import { DownloadBatch, newsOf } from './downloadBatch';

const NOBODY: ReadonlySet<string> = new Set();

function song(id: string, phase: DownloadPhase, extra: Partial<DownloadRecord> = {}) {
  return {
    jobId: id,
    phase,
    progress: 0,
    createdAt: 0,
    track: { id, title: `Song ${id}`, artists: [{ name: 'A' }], durationMs: 1, providerIds: {} },
    ...extra,
  } as unknown as DownloadRecord;
}

function newBatch() {
  return new DownloadBatch({
    inProgress: ({ phase }) => phase !== 'completed' && phase !== 'failed',
    waits: ({ error }) => error === 'waiting',
    awaited: () => 'wifi',
  });
}

describe('DownloadBatch', () => {
  it('tells about a playlist once, when its last song ended', () => {
    const batch = newBatch();
    const ids = Array.from({ length: 60 }, (_, index) => String(index));
    const list = ids.map((id) => song(id, 'queued'));
    expect(batch.observe(list, NOBODY)).toMatchObject({ started: true, finished: null });

    const news = ids.map((id, index) => {
      list[index] = song(id, index < 58 ? 'completed' : 'failed');
      return batch.observe([...list], NOBODY).finished;
    });
    expect(news.slice(0, -1).every((entry) => entry === null)).toBe(true);
    expect(newsOf(news[59]!)).toMatchObject({
      jobId: null,
      title: '58 songs downloaded, 2 failed',
      body: 'Not downloaded: Song 58, Song 59',
    });
    expect(batch.observe(list, NOBODY).finished).toBeNull();
  });

  it('counts only the last result of a song that was tried again', () => {
    const batch = newBatch();
    batch.observe([song('a', 'transfer'), song('b', 'transfer')], NOBODY);
    batch.observe([song('a', 'failed'), song('b', 'transfer')], NOBODY);
    batch.observe([song('a', 'transfer'), song('b', 'transfer')], NOBODY);
    const { finished } = batch.observe([song('a', 'completed'), song('b', 'completed')], NOBODY);
    expect(finished?.failed).toEqual([]);
    expect(newsOf(finished!).title).toBe('2 songs downloaded');
  });

  it('says nothing when the user cancels', () => {
    const batch = newBatch();
    batch.observe([song('a', 'transfer')], NOBODY);
    expect(batch.observe([], NOBODY)).toMatchObject({ finished: null, queue: { left: 0 } });
  });

  it('does not wait for a song the user paused', () => {
    const batch = newBatch();
    batch.observe([song('a', 'transfer'), song('b', 'transfer')], NOBODY);
    const later = batch.observe([song('a', 'transfer'), song('b', 'completed')], new Set(['a']));
    expect(later.queue.left).toBe(0);
    expect(later.finished?.completed).toHaveLength(1);
    const resumed = batch.observe([song('a', 'completed'), song('b', 'completed')], NOBODY);
    expect(resumed.finished?.completed.map((record) => record.jobId)).toEqual(['a']);
  });

  it('keeps counting a song that Wi-Fi rules paused', () => {
    const { queue } = newBatch().observe(
      [song('a', 'transfer', { error: 'waiting' })],
      new Set(['a'])
    );
    expect(queue).toEqual({ left: 1, state: 'wifi', waiting: ['a'] });
  });

  it('is only retrying when nothing else can run', () => {
    const batch = newBatch();
    const later = song('a', 'source', { retryAt: 5 });
    expect(batch.observe([later, song('b', 'queued')], NOBODY).queue.state).toBe('running');
    expect(batch.observe([later], NOBODY).queue.state).toBe('retrying');
  });

  it('ignores songs that ended before it looked', () => {
    const batch = newBatch();
    batch.reset([song('old', 'completed'), song('a', 'transfer')]);
    const { started, finished } = batch.observe(
      [song('old', 'completed'), song('a', 'completed'), song('found', 'completed')],
      NOBODY
    );
    expect(started).toBe(false);
    expect(finished?.completed.map((record) => record.jobId)).toEqual(['a']);
  });
});

describe('newsOf', () => {
  it('names a single song and why it failed', () => {
    const failed = [song('a', 'failed', { error: 'Storage is full' })];
    expect(newsOf({ completed: [], failed })).toMatchObject({
      jobId: 'a',
      title: 'Download failed',
      body: 'Song a: Storage is full',
    });
  });

  it('shortens a long list of titles', () => {
    const failed = ['a', 'b', 'c', 'd', 'e'].map((id) => song(id, 'failed'));
    expect(newsOf({ completed: [], failed })).toMatchObject({
      title: '5 songs failed',
      body: 'Not downloaded: Song a, Song b, Song c and 2 more',
    });
  });
});
