/**
 * Opt-in, offline-first install diagnostics.
 *
 * Keeps a random installation id, app version changes and daily opens in a
 * local queue. Nothing leaves the device unless the user enables the toggle
 * AND a telemetry endpoint is configured. The queue is flushed when online;
 * failed batches stay queued for the next attempt.
 *
 * Never collected: listening history, search text, file names, location,
 * contacts or playback content. Only the install id, app version, the
 * self-declared profile name and the event timestamps are sent.
 */
import { create } from 'zustand';
import { config } from '../../app/config';
import { APP_VERSION } from '../updates/appUpdates';
import { useProfileStore } from '../../features/profile/profileStore';
import { storage, STORAGE_KEYS } from '../../utils/storage';

export type TelemetryEventKind = 'install' | 'open' | 'update';

export interface TelemetryEvent {
  id: string;
  kind: TelemetryEventKind;
  appVersion: string;
  at: number;
}

interface PersistedTelemetry {
  installId: string;
  createdAt: number;
  installedAt?: number;
  lastVersion?: string;
  lastOpenDay?: string;
  installedReported?: boolean;
  enabled: boolean;
  queue: TelemetryEvent[];
  lastSyncAt?: number;
  lastStatusAt?: number;
  blocked?: boolean;
  blockReason?: string;
}

interface TelemetryUiState {
  enabled: boolean;
  blocked: boolean;
  blockReason: string | null;
  installId: string;
  queued: number;
  lastSyncAt: number | null;
}

const QUEUE_MAX = 200;
const BATCH_SIZE = 50;
const STATUS_TTL_MS = 12 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8000;

/** Trimmed endpoint without a trailing slash; empty disables the feature. */
function endpoint(): string {
  return config.telemetryEndpoint.trim().replace(/\/+$/, '');
}

export function isTelemetryConfigured(): boolean {
  return endpoint().length > 0;
}

function randomId(): string {
  const bytes: string[] = [];
  for (let index = 0; index < 16; index += 1) {
    bytes.push(
      Math.floor(Math.random() * 256)
        .toString(16)
        .padStart(2, '0')
    );
  }
  return `sinc-${bytes.join('')}`;
}

function eventId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function dayKey(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

function read(): PersistedTelemetry | null {
  const stored = storage.getObject<Partial<PersistedTelemetry>>(STORAGE_KEYS.TELEMETRY);
  if (!stored || typeof stored.installId !== 'string' || !stored.installId) return null;
  return {
    installId: stored.installId,
    createdAt: typeof stored.createdAt === 'number' ? stored.createdAt : Date.now(),
    installedAt: typeof stored.installedAt === 'number' ? stored.installedAt : undefined,
    lastVersion: typeof stored.lastVersion === 'string' ? stored.lastVersion : undefined,
    lastOpenDay: typeof stored.lastOpenDay === 'string' ? stored.lastOpenDay : undefined,
    installedReported: stored.installedReported === true,
    enabled: stored.enabled === true,
    queue: Array.isArray(stored.queue) ? (stored.queue as TelemetryEvent[]) : [],
    lastSyncAt: typeof stored.lastSyncAt === 'number' ? stored.lastSyncAt : undefined,
    lastStatusAt: typeof stored.lastStatusAt === 'number' ? stored.lastStatusAt : undefined,
    blocked: stored.blocked === true,
    blockReason: typeof stored.blockReason === 'string' ? stored.blockReason : undefined,
  };
}

function persist(state: PersistedTelemetry): void {
  if (state.queue.length > QUEUE_MAX) state.queue = state.queue.slice(-QUEUE_MAX);
  storage.setObject(STORAGE_KEYS.TELEMETRY, state);
}

function ensure(): PersistedTelemetry {
  const existing = read();
  if (existing) return existing;
  const created: PersistedTelemetry = {
    installId: randomId(),
    createdAt: Date.now(),
    enabled: false,
    queue: [],
  };
  persist(created);
  return created;
}

const initial = ensure();

export const useTelemetryStore = create<TelemetryUiState>()(() => ({
  enabled: initial.enabled,
  blocked: initial.blocked === true,
  blockReason: initial.blockReason ?? null,
  installId: initial.installId,
  queued: initial.queue.length,
  lastSyncAt: initial.lastSyncAt ?? null,
}));

function syncUi(state: PersistedTelemetry): void {
  useTelemetryStore.setState({
    enabled: state.enabled,
    blocked: state.blocked === true,
    blockReason: state.blockReason ?? null,
    installId: state.installId,
    queued: state.queue.length,
    lastSyncAt: state.lastSyncAt ?? null,
  });
}

function record(state: PersistedTelemetry, kind: TelemetryEventKind): void {
  if (!state.enabled) return;
  state.queue.push({ id: eventId(), kind, appVersion: APP_VERSION, at: Date.now() });
}

async function fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Records install/update/open markers and, when enabled, syncs the queue and
 * refreshes the access status. Safe to call on every launch and foreground.
 */
export async function initializeTelemetry(): Promise<void> {
  const state = ensure();
  const firstRun = state.installedAt === undefined;
  if (firstRun) state.installedAt = Date.now();
  const previousVersion = state.lastVersion;
  const versionChanged = previousVersion !== APP_VERSION;
  state.lastVersion = APP_VERSION;
  const today = dayKey();
  const newDay = state.lastOpenDay !== today;
  state.lastOpenDay = today;

  if (state.enabled) {
    if (!state.installedReported) {
      record(state, 'install');
      state.installedReported = true;
    } else if (versionChanged && previousVersion) {
      record(state, 'update');
    }
    if (newDay) record(state, 'open');
  }

  persist(state);
  syncUi(state);

  if (!state.enabled || !isTelemetryConfigured()) return;
  // A blocked install re-checks every launch so unblocking takes effect fast.
  await refreshAccessStatus(state.blocked === true);
  await flushTelemetry();
}

/** Toggles consent. Opting out deletes queued data and any cached block. */
export function setTelemetryEnabled(enabled: boolean): void {
  const state = ensure();
  state.enabled = enabled;
  if (!enabled) {
    state.queue = [];
    state.blocked = false;
    state.blockReason = undefined;
    state.lastStatusAt = undefined;
    // A later opt-in re-reports the install (the server upserts by id).
    state.installedReported = false;
  } else {
    if (!state.installedReported) {
      record(state, 'install');
      state.installedReported = true;
    }
  }
  persist(state);
  syncUi(state);
}

/** Sends the next batch. Returns true only when the server acknowledged it. */
export async function flushTelemetry(): Promise<boolean> {
  const state = ensure();
  if (!state.enabled || !isTelemetryConfigured() || state.queue.length === 0) return false;

  const batch = state.queue.slice(0, BATCH_SIZE);
  try {
    const response = await fetchWithTimeout(`${endpoint()}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        installId: state.installId,
        username: useProfileStore.getState().username,
        appVersion: APP_VERSION,
        events: batch,
      }),
    });
    if (!response.ok) return false;
    const acknowledged = new Set(batch.map((event) => event.id));
    state.queue = state.queue.filter((event) => !acknowledged.has(event.id));
    state.lastSyncAt = Date.now();
    persist(state);
    syncUi(state);
    return true;
  } catch {
    // Offline or unreachable: the queue survives until the next attempt.
    return false;
  }
}

/** Fetches the developer blocklist (cached for 12 hours unless forced). */
export async function refreshAccessStatus(force = false): Promise<void> {
  const state = ensure();
  if (!state.enabled || !isTelemetryConfigured()) return;
  if (!force && state.lastStatusAt && Date.now() - state.lastStatusAt < STATUS_TTL_MS) {
    syncUi(state);
    return;
  }
  try {
    const response = await fetchWithTimeout(
      `${endpoint()}/status?installId=${encodeURIComponent(state.installId)}`
    );
    if (!response.ok) return;
    const data = (await response.json()) as { blocked?: unknown; reason?: unknown };
    state.blocked = data.blocked === true;
    state.blockReason = typeof data.reason === 'string' ? data.reason : undefined;
    state.lastStatusAt = Date.now();
    persist(state);
    syncUi(state);
  } catch {
    // Keep the last known status when offline.
  }
}

/** Test isolation: clears persisted telemetry and resets the UI store. */
export function resetTelemetryForTests(): void {
  storage.remove(STORAGE_KEYS.TELEMETRY);
  useTelemetryStore.setState({
    enabled: false,
    blocked: false,
    blockReason: null,
    installId: '',
    queued: 0,
    lastSyncAt: null,
  });
}
