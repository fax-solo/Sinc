/**
 * Keeps this phone and an account the same, one document at a time.
 *
 * Rules, in order of importance:
 * - Nothing is lost by accident. Something missing here is fetched again, unless
 *   the listener deleted it (see `deleted`).
 * - A version this phone has not seen is never overwritten: the server refuses.
 * - Changed on both sides: merged, keeping the songs of both.
 */
import { OnlineError } from './onlineApi';

export interface RemoteDoc {
  key: string;
  rev: number;
  deleted: boolean;
}

export interface SyncApi {
  list(): Promise<RemoteDoc[]>;
  get(key: string): Promise<{ body: string; rev: number }>;
  put(key: string, body: string, baseRev: number): Promise<number>;
  remove(key: string, baseRev: number): Promise<number>;
}

export interface SyncDocs {
  /** False for something this device cannot read or write. */
  handles(key: string): boolean;
  keys(): string[];
  /** How many things the library holds, to notice when it was wiped. */
  size(): number;
  read(key: string): Promise<string | undefined>;
  write(key: string, body: string): Promise<void>;
  remove(key: string): Promise<void>;
  /** `first`: this phone has never synced this document before. */
  merge(key: string, local: string, remote: string, first: boolean): string;
}

export interface SyncState {
  /** Per document: the version on the server and a hash of what this phone had then. */
  docs: Record<string, { rev: number; hash: string }>;
  size: number;
}

export const emptySyncState = (): SyncState => ({ docs: {}, size: 0 });

interface SyncOptions {
  api: SyncApi;
  docs: SyncDocs;
  state: SyncState;
  /** Documents the listener deleted on this phone since the last sync. */
  deleted: Set<string>;
  hash(body: string): string;
  /** Called after every finished document, so an interrupted sync can go on. */
  save(state: SyncState): void;
}

const MAX_PASSES = 3;
/** Fewer things than this can plausibly be removed by hand between two syncs. */
const WIPED_FROM = 5;

/** Returns the messages of documents that could not be saved. */
export async function runSync(options: SyncOptions): Promise<string[]> {
  const { api, docs, state, deleted, hash, save } = options;
  let problems: string[] = [];

  if (state.size >= WIPED_FROM && docs.size() === 0) {
    // Forget what this phone had, so all of it is fetched again, except deletions.
    for (const key of Object.keys(state.docs)) {
      if (!deleted.has(key)) delete state.docs[key];
    }
  }

  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    let again = false;
    problems = [];
    const remotes = new Map((await api.list()).map((item) => [item.key, item]));
    const keys = new Set([...remotes.keys(), ...docs.keys()]);

    /** Writes only if the listener changed nothing meanwhile. */
    const settle = async (key: string, before: string | undefined, body: string, rev: number) => {
      if ((await docs.read(key)) !== before) {
        again = true;
        return false;
      }
      if (body !== before) await docs.write(key, body);
      state.docs[key] = { rev, hash: hash((await docs.read(key)) ?? '') };
      save(state);
      return true;
    };

    const syncOne = async (key: string) => {
      const remote = remotes.get(key);
      const base = state.docs[key];
      const local = await docs.read(key);

      if (local === undefined) {
        if (!remote || remote.deleted) {
          deleted.delete(key);
          return;
        }
        if (deleted.has(key) && base?.rev === remote.rev) {
          await api.remove(key, remote.rev);
          delete state.docs[key];
          deleted.delete(key);
          save(state);
          return;
        }
        // Missing here, or changed elsewhere after it was deleted here.
        const { body, rev } = await api.get(key);
        await settle(key, undefined, body, rev);
        deleted.delete(key);
        return;
      }

      const changedHere = !base || hash(local) !== base.hash;
      const changedThere = Boolean(remote) && remote?.rev !== base?.rev;

      if (remote?.deleted && !changedHere) {
        await docs.remove(key);
        delete state.docs[key];
        save(state);
        return;
      }
      let body = local;
      let rev = remote?.rev ?? 0;
      if (remote && !remote.deleted && changedThere) {
        const latest = await api.get(key);
        const next = changedHere ? docs.merge(key, local, latest.body, !base) : latest.body;
        if (!(await settle(key, local, next, latest.rev))) return;
        if (next === latest.body) return;
        body = (await docs.read(key)) ?? next;
        rev = latest.rev;
        // Until it is uploaded, this phone still has a change to send.
        state.docs[key] = { rev, hash: '' };
        save(state);
      } else if (!changedHere && remote) {
        return;
      }
      state.docs[key] = { rev: await api.put(key, body, rev), hash: hash(body) };
      save(state);
    };

    for (const key of keys) {
      if (!docs.handles(key)) continue;
      try {
        await syncOne(key);
      } catch (error) {
        const code = error instanceof OnlineError ? error.code : '';
        // Another phone was faster, or removed it: look again.
        if (code === 'conflict' || code === 'not_found') again = true;
        else if (code === 'too_large' || code === 'account_full') {
          problems.push((error as Error).message);
        } else if (code) throw error;
        else {
          // One unreadable document must not stop the others.
          console.warn(`Could not sync ${key}`, error);
          problems.push('Something in your account could not be read.');
        }
      }
    }
    if (!again) break;
  }
  state.size = docs.size();
  save(state);
  return [...new Set(problems)];
}
