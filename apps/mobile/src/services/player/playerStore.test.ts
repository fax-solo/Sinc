import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { peekShuffled, savePlayerNow, selectCurrentTrack, usePlayerStore } from './playerStore';
import { usePlayerProgressStore } from './playerProgressStore';

function track(id: string, title = `Track ${id}`): CanonicalTrack {
  return {
    id,
    title,
    artists: [{ id: `a-${id}`, name: 'Artist', providerIds: {}, genres: [] }],
    durationMs: 1000,
    artworkUrl: undefined,
    providerIds: { itunes: id },
    explicit: false,
  };
}

const t1 = track('itunes:1');
const t2 = track('itunes:2');
const t3 = track('itunes:3');
const t4 = track('itunes:4');

function resetStore() {
  void usePlayerStore.persist.clearStorage();
  usePlayerStore.setState({
    status: 'idle',
    queue: [],
    currentIndex: -1,
    queuedIds: [],
    shuffle: 'off',
    repeat: 'off',
    errorMessage: null,
  });
  usePlayerProgressStore.setState({ positionMs: 0, durationMs: 0 });
}

beforeEach(() => {
  storage.remove(STORAGE_KEYS.PLAYER);
  resetStore();
});

describe('playerStore', () => {
  it('writes the queue when it changes, not whenever the status does', () => {
    usePlayerStore.getState().playQueue([t1, t2, t3], 0);
    savePlayerNow();
    const write = vi.spyOn(storage, 'setString');
    usePlayerStore.getState().setStatus('playing');
    usePlayerStore.getState().setError('x');
    usePlayerStore.getState().setStatus('paused');
    savePlayerNow();
    expect(write).not.toHaveBeenCalled();
    usePlayerStore.getState().next();
    // The song starts first.
    expect(write).not.toHaveBeenCalled();
    savePlayerNow();
    expect(write).toHaveBeenCalledTimes(1);
    write.mockRestore();
    const kept = JSON.parse(storage.getString(STORAGE_KEYS.PLAYER) ?? '{}');
    expect(kept.state.currentIndex).toBe(1);
    expect(kept.state.queue).toHaveLength(3);
  });

  it('playQueue sets queue, index and loading status', () => {
    usePlayerStore.getState().playQueue([t1, t2, t3], 1);

    const state = usePlayerStore.getState();
    expect(state.queue).toEqual([t1, t2, t3]);
    expect(state.currentIndex).toBe(1);
    expect(state.status).toBe('loading');
    expect(selectCurrentTrack(state)?.id).toBe('itunes:2');
  });

  it('playQueue clamps an out-of-range start index', () => {
    usePlayerStore.getState().playQueue([t1, t2], 10);
    expect(usePlayerStore.getState().currentIndex).toBe(1);
  });

  it('playQueue with empty tracks keeps idle', () => {
    usePlayerStore.getState().playQueue([]);
    expect(usePlayerStore.getState().status).toBe('idle');
    expect(usePlayerStore.getState().currentIndex).toBe(-1);
  });

  it('playTrack queues a single track', () => {
    usePlayerStore.getState().playTrack(t1);
    const state = usePlayerStore.getState();
    expect(state.queue).toEqual([t1]);
    expect(state.currentIndex).toBe(0);
    expect(state.status).toBe('loading');
  });

  it('next advances to the following track', () => {
    usePlayerStore.getState().playQueue([t1, t2, t3], 0);
    usePlayerStore.getState().next();
    expect(usePlayerStore.getState().currentIndex).toBe(1);
    expect(usePlayerStore.getState().status).toBe('loading');
  });

  it('next at the end ends playback without repeat', () => {
    usePlayerStore.getState().playQueue([t1, t2], 1);
    usePlayerStore.getState().next();
    const state = usePlayerStore.getState();
    expect(state.status).toBe('ended');
    expect(state.currentIndex).toBe(1);
  });

  it('next wraps to the start with repeat all', () => {
    usePlayerStore.getState().playQueue([t1, t2], 1);
    usePlayerStore.getState().setRepeat('all');
    usePlayerStore.getState().next();
    expect(usePlayerStore.getState().currentIndex).toBe(0);
  });

  it('next with shuffle on never stays on the same track', () => {
    usePlayerStore.getState().playQueue([t1, t2, t3, t4], 0);
    usePlayerStore.getState().toggleShuffle();
    usePlayerStore.getState().next();
    const first = usePlayerStore.getState().currentIndex;
    expect(first).not.toBe(0);
    usePlayerStore.getState().next();
    expect(usePlayerStore.getState().currentIndex).not.toBe(first);
  });

  it('shuffle with repeat off plays each track once and then ends', () => {
    usePlayerStore.getState().playQueue([t1, t2, t3, t4], 0);
    usePlayerStore.getState().toggleShuffle();
    expect(usePlayerStore.getState().shuffle).toBe('on');

    const visited = [usePlayerStore.getState().currentIndex];
    for (let index = 0; index < 3; index += 1) {
      usePlayerStore.getState().next();
      const current = usePlayerStore.getState().currentIndex;
      expect(visited).not.toContain(current);
      visited.push(current);
    }

    usePlayerStore.getState().next();
    expect(usePlayerStore.getState().status).toBe('ended');
    expect(new Set(visited).size).toBe(4);
  });

  it('plays the shuffle song that was chosen in advance', () => {
    usePlayerStore.getState().playQueue([t1, t2, t3, t4], 0);
    usePlayerStore.getState().setShuffle('on');
    for (let played = 1; played < 4; played += 1) {
      const chosen = peekShuffled(usePlayerStore.getState());
      expect(peekShuffled(usePlayerStore.getState())).toBe(chosen);
      usePlayerStore.getState().next();
      expect(selectCurrentTrack(usePlayerStore.getState())).toBe(chosen);
    }
    expect(peekShuffled(usePlayerStore.getState())).toBeNull();
    usePlayerStore.getState().setRepeat('all');
    expect(peekShuffled(usePlayerStore.getState())).not.toBeNull();
    // Without repeat the queue is over, whatever was chosen before.
    usePlayerStore.getState().setRepeat('off');
    usePlayerStore.getState().next();
    expect(usePlayerStore.getState().status).toBe('ended');
  });

  it('chooses another shuffle song when the chosen one leaves the queue', () => {
    usePlayerStore.getState().playQueue([t1, t2, t3], 0);
    usePlayerStore.getState().setShuffle('on');
    const chosen = peekShuffled(usePlayerStore.getState());
    const { queue } = usePlayerStore.getState();
    usePlayerStore.getState().removeFromQueue(queue.findIndex((song) => song === chosen));
    const other = chosen === t2 ? t3 : t2;
    expect(peekShuffled(usePlayerStore.getState())).toBe(other);
  });

  it('shuffle with a single track respects repeat off', () => {
    usePlayerStore.getState().playQueue([t1], 0);
    usePlayerStore.getState().toggleShuffle();
    usePlayerStore.getState().next();
    expect(usePlayerStore.getState().status).toBe('ended');
  });

  it('previous clamps at the first track', () => {
    usePlayerStore.getState().playQueue([t1, t2, t3], 2);
    usePlayerStore.getState().previous();
    expect(usePlayerStore.getState().currentIndex).toBe(1);
    usePlayerStore.getState().previous();
    usePlayerStore.getState().previous();
    expect(usePlayerStore.getState().currentIndex).toBe(0);
  });

  it('seekTo clamps negative positions', () => {
    usePlayerProgressStore.getState().setProgress(-5, 0);
    expect(usePlayerProgressStore.getState().positionMs).toBe(0);
  });

  it('setProgress updates position and duration', () => {
    usePlayerProgressStore.getState().setProgress(500, 1000);
    expect(usePlayerProgressStore.getState().positionMs).toBe(500);
    expect(usePlayerProgressStore.getState().durationMs).toBe(1000);
  });

  it('toggleShuffle and setRepeat persist their mode', () => {
    usePlayerStore.getState().toggleShuffle();
    expect(usePlayerStore.getState().shuffle).toBe('on');
    usePlayerStore.getState().setRepeat('one');
    expect(usePlayerStore.getState().repeat).toBe('one');
  });

  it('clearQueue resets playback', () => {
    usePlayerStore.getState().playQueue([t1, t2], 0);
    usePlayerStore.getState().clearQueue();
    const state = usePlayerStore.getState();
    expect(state.queue).toEqual([]);
    expect(state.currentIndex).toBe(-1);
    expect(state.status).toBe('idle');
  });

  it('addToQueue ignores a song that already waits there', () => {
    usePlayerStore.getState().playQueue([t1], 0);
    expect(usePlayerStore.getState().addToQueue(t2)).toBe(true);
    expect(usePlayerStore.getState().addToQueue(t2)).toBe(false);
    expect(usePlayerStore.getState().queue.map((t) => t.id)).toEqual(['itunes:1', 'itunes:2']);
    expect(usePlayerStore.getState().currentIndex).toBe(0);
  });

  const ids = () => usePlayerStore.getState().queue.map((song) => song.id.replace('itunes:', ''));

  it('plays added songs next, in the order they were added', () => {
    const { playQueue, addToQueue, next } = usePlayerStore.getState();
    const album = ['a', 'b', 'c'].map((id) => track(`itunes:${id}`));
    playQueue(album, 0);
    for (const song of [t1, t2, t3]) expect(addToQueue(song)).toBe(true);
    expect(ids()).toEqual(['a', '1', '2', '3', 'b', 'c']);
    next();
    addToQueue(t4);
    expect(ids()).toEqual(['a', '1', '2', '3', '4', 'b', 'c']);
    // A song further down moves up; the one that plays now is not added.
    expect(addToQueue(album[2]!)).toBe(true);
    expect(ids()).toEqual(['a', '1', '2', '3', '4', 'c', 'b']);
    expect(addToQueue(t1)).toBe(false);
    // Once they have played, a new one is first again.
    usePlayerStore.getState().jumpTo(6);
    addToQueue(t1);
    expect(ids()).toEqual(['a', '1', '2', '3', '4', 'c', 'b', '1']);
  });

  it('starts over after the added songs have played', () => {
    const { playQueue, addToQueue, jumpTo } = usePlayerStore.getState();
    playQueue([t1, t2], 0);
    addToQueue(t3);
    jumpTo(0);
    jumpTo(2);
    jumpTo(0);
    addToQueue(t4);
    expect(ids()).toEqual(['1', '4', '3', '2']);
  });

  it('plays added songs before shuffle goes on', () => {
    const { playQueue, setShuffle, addToQueue, next } = usePlayerStore.getState();
    playQueue(
      Array.from({ length: 20 }, (_, index) => track(`itunes:s${index}`)),
      5
    );
    setShuffle('on');
    next();
    addToQueue(t1);
    addToQueue(t2);
    expect(peekShuffled(usePlayerStore.getState())?.id).toBe('itunes:1');
    next();
    expect(selectCurrentTrack(usePlayerStore.getState())?.id).toBe('itunes:1');
    next();
    expect(selectCurrentTrack(usePlayerStore.getState())?.id).toBe('itunes:2');
    // Every other song still plays exactly once.
    const heard = new Set<string>();
    for (let i = 0; i < 18; i += 1) {
      next();
      heard.add(selectCurrentTrack(usePlayerStore.getState())!.id);
    }
    expect(heard.size).toBe(18);
    next();
    expect(usePlayerStore.getState().status).toBe('ended');
  });

  it('addTracksToQueue de-duplicates and starts an empty queue', () => {
    expect(usePlayerStore.getState().addTracksToQueue([t1, t2, t1])).toBe(2);
    expect(usePlayerStore.getState().currentIndex).toBe(0);
    expect(usePlayerStore.getState().status).toBe('loading');
    expect(usePlayerStore.getState().queue.map((t) => t.id)).toEqual(['itunes:1', 'itunes:2']);
  });

  it('playNext inserts after the current track, not at the queue end', () => {
    usePlayerStore.getState().playQueue([t1, t2, t3], 0);
    expect(usePlayerStore.getState().playNext(t4)).toBe(true);
    expect(usePlayerStore.getState().queue.map((t) => t.id)).toEqual([
      'itunes:1',
      'itunes:4',
      'itunes:2',
      'itunes:3',
    ]);
    expect(usePlayerStore.getState().currentIndex).toBe(0);
  });

  it('removing and reordering upcoming tracks keeps the current track stable', () => {
    usePlayerStore.getState().playQueue([t1, t2, t3, t4], 0);
    expect(usePlayerStore.getState().removeFromQueue(0)).toBe(false);
    expect(usePlayerStore.getState().removeFromQueue(1)).toBe(true);
    expect(usePlayerStore.getState().queue.map((t) => t.id)).toEqual([
      'itunes:1',
      'itunes:3',
      'itunes:4',
    ]);
    expect(usePlayerStore.getState().reorderQueue(2, 1)).toBe(true);
    expect(usePlayerStore.getState().queue.map((t) => t.id)).toEqual([
      'itunes:1',
      'itunes:4',
      'itunes:3',
    ]);
    expect(usePlayerStore.getState().currentIndex).toBe(0);
    expect(selectCurrentTrack(usePlayerStore.getState())?.id).toBe('itunes:1');
    expect(usePlayerStore.getState().reorderQueue(0, 1)).toBe(false);
  });

  it('plays a song moved to the top next, also with shuffle and songs added later', () => {
    const { playQueue, reorderQueue, addToQueue, setShuffle } = usePlayerStore.getState();
    const songs = ['a', 'b', 'c', 'd'].map((id) => ({ ...t1, id }));
    playQueue(songs, 0);
    setShuffle('on');
    reorderQueue(3, 1);
    expect(peekShuffled(usePlayerStore.getState())?.id).toBe('d');
    addToQueue({ ...t1, id: 'new' });
    const ids = () => usePlayerStore.getState().queue.map((song) => song.id);
    expect(ids()).toEqual(['a', 'd', 'new', 'b', 'c']);
    // Moved away again, it waits like the others.
    reorderQueue(1, 4);
    expect(ids()).toEqual(['a', 'new', 'b', 'c', 'd']);
    expect(usePlayerStore.getState().queuedIds).toEqual(['new']);
  });

  it('jumpTo loads another queue item without replacing the queue', () => {
    usePlayerStore.getState().playQueue([t1, t2, t3], 0);
    expect(usePlayerStore.getState().jumpTo(2)).toBe(true);
    expect(usePlayerStore.getState().currentIndex).toBe(2);
    expect(usePlayerStore.getState().queue).toHaveLength(3);
    expect(usePlayerStore.getState().jumpTo(9)).toBe(false);
  });
});
