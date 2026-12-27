import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hashText } from './hashText';
import { OnlineError } from './onlineApi';
import { emptySyncState, runSync, type SyncApi, type SyncDocs, type SyncState } from './syncEngine';

/** Behaves like infra/links/src/docs.ts. */
class Server implements SyncApi {
  docs = new Map<string, { rev: number; body: string | null }>();
  writes = 0;
  /** Runs once before the next write, to act as another phone. */
  before: (() => void) | null = null;

  async list() {
    return [...this.docs].map(([key, doc]) => ({ key, rev: doc.rev, deleted: doc.body === null }));
  }
  async get(key: string) {
    const doc = this.docs.get(key);
    if (!doc || doc.body === null) throw new OnlineError('not_found', 'x');
    return { body: doc.body, rev: doc.rev };
  }
  private save(key: string, body: string | null, base: number) {
    const act = this.before;
    this.before = null;
    act?.();
    if ((this.docs.get(key)?.rev ?? 0) !== base) throw new OnlineError('conflict', 'x');
    this.docs.set(key, { rev: base + 1, body });
    this.writes += 1;
    return base + 1;
  }
  async put(key: string, body: string, base: number) {
    if (body.includes('huge')) throw new OnlineError('too_large', 'Too big');
    return this.save(key, body, base);
  }
  async remove(key: string, base: number) {
    return this.save(key, null, base);
  }
}

/** A phone whose documents are comma-separated songs. 'likes' always exists. */
class Phone implements SyncDocs {
  items = new Map<string, string>([['likes', '']]);
  state: SyncState = emptySyncState();
  deleted = new Set<string>();

  constructor(private server: Server) {}

  handles = (key: string) => key !== 'avatar';
  keys = () => [...this.items.keys()];
  size = () => [...this.items.values()].join(',').split(',').filter(Boolean).length;
  read = async (key: string) => this.items.get(key);
  write = async (key: string, body: string) => {
    if (body === 'broken') throw new SyntaxError('broken');
    this.items.set(key, body);
  };
  remove = async (key: string) => {
    this.items.delete(key);
  };
  merge = (_key: string, local: string, remote: string) =>
    [...new Set([...local.split(','), ...remote.split(',')])].filter(Boolean).join(',');

  drop(key: string) {
    this.items.delete(key);
    this.deleted.add(key);
  }
  sync() {
    return runSync({
      api: this.server,
      docs: this,
      state: this.state,
      deleted: this.deleted,
      hash: hashText,
      save: (state) => {
        // What the real app keeps between two starts.
        this.state = JSON.parse(JSON.stringify(state)) as SyncState;
      },
    });
  }
}

describe('runSync', () => {
  let server: Server;
  let a: Phone;
  let b: Phone;

  beforeEach(() => {
    server = new Server();
    a = new Phone(server);
    b = new Phone(server);
  });

  it('copies a library to a second phone and then stays quiet', async () => {
    a.items.set('likes', 'l1,l2');
    a.items.set('p1', 's1');
    await a.sync();
    await b.sync();
    expect([...b.items]).toEqual([...a.items]);
    const { writes } = server;
    await a.sync();
    await b.sync();
    await a.sync();
    expect(server.writes).toBe(writes);
  });

  it('adds what a phone already had when it signs in', async () => {
    a.items.set('likes', 'l1');
    a.items.set('p1', 's1');
    await a.sync();
    b.items.set('likes', 'l2');
    b.items.set('p2', 's2');
    await b.sync();
    await a.sync();
    expect(a.items.get('likes')).toBe('l2,l1');
    expect([...a.items].sort()).toEqual([...b.items].sort());
    expect(a.items.get('p2')).toBe('s2');
  });

  it('keeps the songs of both phones when both changed a playlist', async () => {
    a.items.set('p1', 's1');
    await a.sync();
    await b.sync();
    a.items.set('p1', 's1,a');
    b.items.set('p1', 's1,b');
    await a.sync();
    await b.sync();
    await a.sync();
    expect(a.items.get('p1')?.split(',').sort()).toEqual(['a', 'b', 's1']);
    expect(b.items.get('p1')).toBe(a.items.get('p1'));
  });

  it('lets one phone remove a song from a playlist nobody else touched', async () => {
    a.items.set('p1', 's1,s2');
    await a.sync();
    await b.sync();
    a.items.set('p1', 's1');
    await a.sync();
    await b.sync();
    expect(b.items.get('p1')).toBe('s1');
  });

  it('deletes a playlist everywhere only when the listener deleted it', async () => {
    a.items.set('p1', 's1');
    a.items.set('p2', 's2');
    await a.sync();
    await b.sync();
    a.drop('p1');
    a.items.delete('p2'); // lost, not deleted
    await a.sync();
    await b.sync();
    expect(a.items.has('p1')).toBe(false);
    expect(b.items.has('p1')).toBe(false);
    expect(a.items.get('p2')).toBe('s2');
    expect(a.deleted.size).toBe(0);
  });

  it('keeps a playlist that changed on another phone after it was deleted here', async () => {
    a.items.set('p1', 's1');
    await a.sync();
    await b.sync();
    b.items.set('p1', 's1,new');
    await b.sync();
    a.drop('p1');
    await a.sync();
    expect(a.items.get('p1')).toBe('s1,new');

    a.drop('p1');
    await a.sync();
    b.items.set('p1', 's1,again');
    await b.sync();
    await a.sync();
    expect(a.items.get('p1')).toBe('s1,again');
  });

  it('brings everything back after the library was wiped, and uploads no emptiness', async () => {
    a.items.set('likes', 'l1,l2,l3,l4');
    a.items.set('p1', 's1');
    await a.sync();
    a.items = new Map([['likes', '']]);
    await a.sync();
    expect(a.items.get('likes')).toBe('l1,l2,l3,l4');
    expect(a.items.get('p1')).toBe('s1');
  });

  it('respects deleting the only playlist, even when the library is then empty', async () => {
    a.items.set('p1', 's1,s2,s3,s4,s5,s6');
    await a.sync();
    a.drop('p1');
    await a.sync();
    expect(a.items.has('p1')).toBe(false);
    expect(server.docs.get('p1')?.body).toBeNull();
  });

  it('looks again when another phone saves in between', async () => {
    a.items.set('p1', 's1');
    await a.sync();
    a.items.set('p1', 's1,a');
    server.before = () => server.docs.set('p1', { rev: 2, body: 's1,b' });
    await a.sync();
    expect(server.docs.get('p1')).toEqual({ rev: 3, body: 's1,a,b' });
    expect(a.items.get('p1')).toBe('s1,a,b');
  });

  it('does not overwrite a change made while it was downloading', async () => {
    a.items.set('p1', 's1');
    await a.sync();
    await b.sync();
    a.items.set('p1', 's1,a');
    await a.sync();
    const get = server.get.bind(server);
    vi.spyOn(server, 'get').mockImplementationOnce(async (key) => {
      const answer = await get(key);
      b.items.set('p1', 's1,typed');
      return answer;
    });
    await b.sync();
    expect(b.items.get('p1')?.split(',').sort()).toEqual(['a', 's1', 'typed']);
  });

  it('goes on after losing the connection halfway', async () => {
    a.items.set('p1', 's1');
    a.items.set('p2', 's2');
    vi.spyOn(server, 'put').mockImplementationOnce(async () => {
      throw new OnlineError('offline', 'x');
    });
    await expect(a.sync()).rejects.toThrow();
    await a.sync();
    await b.sync();
    expect([...b.items].sort()).toEqual([...a.items].sort());
  });

  it('saves the rest when one document is too big or unreadable', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    a.items.set('p1', 'huge');
    a.items.set('p2', 's2');
    server.docs.set('p0', { rev: 1, body: 'broken' });
    server.docs.set('avatar', { rev: 1, body: 'photo' });
    const problems = await a.sync();
    expect(problems).toContain('Too big');
    expect(problems).toHaveLength(2);
    expect(server.docs.get('p2')?.body).toBe('s2');
    expect(server.docs.get('avatar')?.rev).toBe(1);
    warn.mockRestore();
  });
});
