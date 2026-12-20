/**
 * Sinc Listening Journal
 *
 * Durable write-ahead storage for discrete listening events on device.
 * - Backed by encrypted MMKV with in-memory caching.
 * - Enforces idempotency via unique idempotency identifiers.
 * - Tracks sync state for offline-to-online reconciliation.
 * - Supports complete data wiping for user privacy & GDPR.
 * - Recomputes deterministic user taste profile on demand.
 */

import type { DiscoveryMode, ListeningEvent, MusicTasteProfile } from '@sinc/shared';
import { computeUserTasteProfile } from '@sinc/shared';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { useLibraryStore } from '../library/libraryStore';

export const MAX_JOURNAL_EVENTS = 5_000;

export interface JournalRecord {
  event: ListeningEvent;
  synced: boolean;
  loggedAt: number;
}

interface StoredJournal {
  records: JournalRecord[];
}

function isJournalRecord(value: unknown): value is JournalRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Partial<JournalRecord>;
  if (!record.event || typeof record.event !== 'object') return false;
  return (
    typeof record.event.id === 'string' &&
    typeof record.event.trackId === 'string' &&
    typeof record.event.eventType === 'string' &&
    typeof record.synced === 'boolean' &&
    typeof record.loggedAt === 'number'
  );
}

export class ListeningJournalService {
  private inMemoryRecords: JournalRecord[] | null = null;
  private seenIdempotency = new Set<string>();
  private listeners = new Set<() => void>();
  /**
   * When personalization is disabled the journal stops collecting new events.
   * Existing records stay readable (and restorable); only writes are gated.
   */
  private recordingEnabled = true;

  /** Enables or disables collection of new listening events. */
  setRecordingEnabled(enabled: boolean): void {
    this.recordingEnabled = enabled;
  }

  isRecordingEnabled(): boolean {
    return this.recordingEnabled;
  }

  /** Notifies subscribers (e.g. auto-backup) after journal data changes. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Subscriber failures must never break event recording.
      }
    }
  }

  private load(): JournalRecord[] {
    if (this.inMemoryRecords !== null) {
      return this.inMemoryRecords;
    }

    try {
      const stored = storage.getObject<StoredJournal>(STORAGE_KEYS.LISTENING_JOURNAL);
      const records = stored?.records ?? [];
      this.inMemoryRecords = records;
      this.seenIdempotency = new Set(records.map((r) => r.event.idempotencyId || r.event.id));
      return records;
    } catch (err) {
      console.warn('Failed to load listening journal from storage:', err);
      this.inMemoryRecords = [];
      this.seenIdempotency = new Set();
      return [];
    }
  }

  private persist(records: JournalRecord[]): void {
    try {
      const trimmed =
        records.length > MAX_JOURNAL_EVENTS
          ? records.slice(records.length - MAX_JOURNAL_EVENTS)
          : records;
      this.inMemoryRecords = trimmed;
      storage.setObject<StoredJournal>(STORAGE_KEYS.LISTENING_JOURNAL, { records: trimmed });
      this.notify();
    } catch (err) {
      console.warn('Failed to persist listening journal:', err);
    }
  }

  /** Returns a shallow copy of the persisted journal records for backup. */
  exportRecords(): JournalRecord[] {
    return this.load().map((record) => ({
      ...record,
      event: { ...record.event },
    }));
  }

  /**
   * Replaces the entire journal from a backup, rebuilding the in-memory cache
   * and idempotency index so restored events are immediately durable.
   */
  replaceAll(records: unknown): void {
    const valid = Array.isArray(records) ? records.filter(isJournalRecord) : [];
    const trimmed =
      valid.length > MAX_JOURNAL_EVENTS ? valid.slice(valid.length - MAX_JOURNAL_EVENTS) : valid;
    this.inMemoryRecords = trimmed;
    this.seenIdempotency = new Set(
      trimmed.map((record) => record.event.idempotencyId || record.event.id)
    );
    try {
      storage.setObject<StoredJournal>(STORAGE_KEYS.LISTENING_JOURNAL, { records: trimmed });
    } catch (err) {
      console.warn('Failed to persist restored listening journal:', err);
    }
    this.notify();
  }

  /**
   * Appends a listening event idempotently to the local journal.
   * If an event with the same idempotencyId was already recorded, it is safely ignored.
   */
  append(event: ListeningEvent): boolean {
    if (!this.recordingEnabled) return false;
    const key = event.idempotencyId || event.id;
    const records = this.load();

    if (this.seenIdempotency.has(key)) {
      return false;
    }

    const record: JournalRecord = {
      event,
      synced: false,
      loggedAt: Date.now(),
    };

    this.seenIdempotency.add(key);
    records.push(record);
    this.persist(records);
    return true;
  }

  /**
   * Returns all recorded listening events, newest first.
   */
  getAllEvents(): ListeningEvent[] {
    const records = this.load();
    return records.map((r) => r.event).reverse();
  }

  /**
   * Returns events belonging to a specific playback session.
   */
  getEventsForSession(sessionId: string): ListeningEvent[] {
    const records = this.load();
    return records.filter((r) => r.event.sessionId === sessionId).map((r) => r.event);
  }

  /**
   * Returns all unsynced events ready to be pushed to the server.
   */
  getPendingSync(): ListeningEvent[] {
    const records = this.load();
    return records.filter((r) => !r.synced).map((r) => r.event);
  }

  /**
   * Alias for getPendingSync.
   */
  getPendingEvents(): ListeningEvent[] {
    return this.getPendingSync();
  }

  /**
   * Checks whether an idempotency identifier has already been recorded in this journal.
   */
  hasIdempotencyId(idempotencyId: string): boolean {
    this.load();
    return this.seenIdempotency.has(idempotencyId);
  }

  /**
   * Marks a batch of events as successfully synchronized with the backend.
   */
  markSynced(idempotencyIds: string[]): void {
    if (idempotencyIds.length === 0) return;
    const idSet = new Set(idempotencyIds);
    const records = this.load();
    let updated = false;

    for (const record of records) {
      const key = record.event.idempotencyId || record.event.id;
      if (idSet.has(key) && !record.synced) {
        record.synced = true;
        updated = true;
      }
    }

    if (updated) {
      this.persist(records);
    }
  }

  /**
   * Clears the entire listening journal for privacy, logout, or GDPR data erasure.
   */
  clearAll(): void {
    this.inMemoryRecords = [];
    this.seenIdempotency.clear();
    try {
      storage.remove(STORAGE_KEYS.LISTENING_JOURNAL);
    } catch {
      // ignore
    }
    this.notify();
  }

  /**
   * Computes the user taste profile deterministically from the current journal and library state.
   */
  recalculateTasteProfile(
    discoveryMode?: DiscoveryMode,
    discoveryPreference?: number
  ): MusicTasteProfile {
    const records = this.load();
    const events = records.map((r) => r.event);
    const library = useLibraryStore.getState();

    return computeUserTasteProfile({
      events,
      favoriteTracks: library.favoriteTracks,
      followedArtists: library.followedArtists,
      followedAlbums: library.followedAlbums,
      downloadedTracks: library.favoriteTracks,
      discoveryMode,
      discoveryPreference,
      personalizationEnabled: true,
      nowMs: Date.now(),
    });
  }

  /**
   * Direct inspection for unit tests.
   */
  getRecordCount(): number {
    return this.load().length;
  }
}

export const listeningJournal = new ListeningJournalService();
