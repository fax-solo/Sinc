/**
 * Offline-first install diagnostics.
 *
 * Keeps a random installation id, app version changes and daily opens in a
 * local queue, then syncs them to the developer's endpoint when one is
 * configured. The queue survives offline periods; failed batches stay queued
 * for the next attempt. Always on: InstallNoticeHost tells everyone once what is
 * sent, and Settings > Security repeats it.
 *
 * Never collected: listening history, search text, file names, location,
 * contacts or playback content. Only the install id, app version, phone model,
 * Android version, the self-declared profile name and the event timestamps are sent.
 */
import { Platform } from 'react-native';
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
  queue: TelemetryEvent[];
  lastSyncAt?: number;
  lastStatusAt?: number;
  blocked?: boolean;
  blockReason?: string;
}

interface TelemetryUiState {
  blocked: boolean;
  blockReason: string | null;
  installId: string;
  queued: number;
  lastSyncAt: number | null;
}

const QUEUE_MAX = 200;
const BATCH_SIZE = 50;
/** How long a new block can take to reach a phone that is in use. */
const STATUS_TTL_MS = 60 * 60 * 1000;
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
    queue: [],
  };
  persist(created);
  return created;
}

const initial = ensure();

export const useTelemetryStore = create<TelemetryUiState>()(() => ({
  blocked: initial.blocked === true,
  blockReason: initial.blockReason ?? null,
  installId: initial.installId,
  queued: initial.queue.length,
  lastSyncAt: initial.lastSyncAt ?? null,
}));

function syncUi(state: PersistedTelemetry): void {
  useTelemetryStore.setState({
    blocked: state.blocked === true,
    blockReason: state.blockReason ?? null,
    installId: state.installId,
    queued: state.queue.length,
    lastSyncAt: state.lastSyncAt ?? null,
  });
}

function record(state: PersistedTelemetry, kind: TelemetryEventKind): void {
  state.queue.push({ id: eventId(), kind, appVersion: APP_VERSION, at: Date.now() });
}

/** "samsung SM-A055F" and "14"; helps to see which phones a problem is about. */
function deviceInfo(): { model?: string; os?: string } {
  if (Platform.OS !== 'android') return {};
  const { Manufacturer, Model, Release } = Platform.constants;
  const maker = Manufacturer ?? '';
  const named = Model?.toLowerCase().startsWith(maker.toLowerCase());
  return { model: (named ? Model : `${maker} ${Model ?? ''}`).trim(), os: Release };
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
 * Records install/update/open markers and syncs the queue and access status
 * whenever a telemetry endpoint is configured. Safe to call on every launch
 * and foreground.
 */
export async function initializeTelemetry(): Promise<void> {
  const state = ensure();
  const configured = isTelemetryConfigured();
  const firstRun = state.installedAt === undefined;
  if (firstRun) state.installedAt = Date.now();
  const previousVersion = state.lastVersion;
  const versionChanged = previousVersion !== APP_VERSION;
  state.lastVersion = APP_VERSION;
  const today = dayKey();
  const newDay = state.lastOpenDay !== today;
  state.lastOpenDay = today;

  if (configured) {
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

  if (!configured) return;
  // A blocked install re-checks every launch so unblocking takes effect fast.
  await refreshAccessStatus(state.blocked === true);
  await flushTelemetry();
}

/** Sends the next batch. Returns true only when the server acknowledged it. */
export async function flushTelemetry(): Promise<boolean> {
  const state = ensure();
  if (!isTelemetryConfigured() || state.queue.length === 0) return false;

  const batch = state.queue.slice(0, BATCH_SIZE);
  try {
    const response = await fetchWithTimeout(`${endpoint()}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        installId: state.installId,
        username: useProfileStore.getState().username,
        appVersion: APP_VERSION,
        device: deviceInfo(),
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

/** Fetches the developer blocklist (cached for an hour unless forced). */
export async function refreshAccessStatus(force = false): Promise<void> {
  const state = ensure();
  if (!isTelemetryConfigured()) return;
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

/** True until the listener has read what is sent. */
export function installNoticePending(): boolean {
  return (
    isTelemetryConfigured() && storage.getObject<boolean>(STORAGE_KEYS.INSTALL_NOTICE) !== true
  );
}

export function markInstallNoticeRead(): void {
  storage.setObject(STORAGE_KEYS.INSTALL_NOTICE, true);
}

/** Test isolation: clears persisted telemetry and resets the UI store. */
export function resetTelemetryForTests(): void {
  storage.remove(STORAGE_KEYS.TELEMETRY);
  storage.remove(STORAGE_KEYS.INSTALL_NOTICE);
  useTelemetryStore.setState({
    blocked: false,
    blockReason: null,
    installId: '',
    queued: 0,
    lastSyncAt: null,
  });
}
