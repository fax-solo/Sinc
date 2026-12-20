import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../app/config';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { useProfileStore } from '../../features/profile/profileStore';
import {
  flushTelemetry,
  initializeTelemetry,
  isTelemetryConfigured,
  refreshAccessStatus,
  resetTelemetryForTests,
  setTelemetryEnabled,
  useTelemetryStore,
} from './installLedger';

const originalEndpoint = config.telemetryEndpoint;

function setEndpoint(value: string): void {
  (config as unknown as { telemetryEndpoint: string }).telemetryEndpoint = value;
}

function fetchMock(
  response: Partial<Response> & { json?: () => Promise<unknown> } = {}
): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
    ...response,
  }));
  vi.stubGlobal('fetch', mock);
  return mock;
}

beforeEach(() => {
  resetTelemetryForTests();
  setEndpoint('https://telemetry.test');
  useProfileStore.getState().resetProfile();
});

afterEach(() => {
  vi.unstubAllGlobals();
  setEndpoint(originalEndpoint);
  resetTelemetryForTests();
});

describe('install ledger', () => {
  it('creates and reuses a random installation id', async () => {
    fetchMock();
    setTelemetryEnabled(true);
    await initializeTelemetry();

    const id = useTelemetryStore.getState().installId;
    expect(id).toMatch(/^sinc-[0-9a-f]{32}$/);
    expect(storage.getObject<{ installId: string }>(STORAGE_KEYS.TELEMETRY)?.installId).toBe(id);

    await initializeTelemetry();
    expect(useTelemetryStore.getState().installId).toBe(id);
  });

  it('sends only the minimal payload and clears acknowledged events', async () => {
    const mock = fetchMock();
    setTelemetryEnabled(true);
    await initializeTelemetry();

    const eventsCall = mock.mock.calls.find(([url]) => String(url).endsWith('/events'));
    expect(eventsCall).toBeDefined();
    const [url, init] = eventsCall as [string, RequestInit];
    expect(url).toBe('https://telemetry.test/events');
    const body = JSON.parse(String(init.body)) as {
      installId: string;
      username: string;
      appVersion: string;
      events: Array<Record<string, unknown>>;
    };
    expect(body.installId).toBe(useTelemetryStore.getState().installId);
    expect(body.username).toBe(useProfileStore.getState().username);
    expect(body.events.map((event) => event.kind)).toEqual(['install', 'open']);
    for (const event of body.events) {
      expect(Object.keys(event).sort()).toEqual(['appVersion', 'at', 'id', 'kind']);
    }
    expect(useTelemetryStore.getState().queued).toBe(0);
  });

  it('never sends when disabled or when no endpoint is configured', async () => {
    const mock = fetchMock();
    await initializeTelemetry();
    expect(mock).not.toHaveBeenCalled();

    setEndpoint('');
    setTelemetryEnabled(true);
    await initializeTelemetry();
    expect(mock).not.toHaveBeenCalled();
    expect(isTelemetryConfigured()).toBe(false);
  });

  it('clears queued data when the user opts out', async () => {
    fetchMock({ ok: false });
    setTelemetryEnabled(true);
    await initializeTelemetry();
    expect(useTelemetryStore.getState().queued).toBeGreaterThan(0);

    setTelemetryEnabled(false);

    expect(useTelemetryStore.getState().queued).toBe(0);
    expect(useTelemetryStore.getState().blocked).toBe(false);
    expect(storage.getObject<{ queue: unknown[] }>(STORAGE_KEYS.TELEMETRY)?.queue).toEqual([]);
  });

  it('keeps events after a failed sync and sends them on the next attempt', async () => {
    const mock = fetchMock({ ok: false });
    setTelemetryEnabled(true);
    await initializeTelemetry();
    expect(useTelemetryStore.getState().queued).toBeGreaterThan(0);

    mock.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    expect(await flushTelemetry()).toBe(true);
    expect(useTelemetryStore.getState().queued).toBe(0);
  });

  it('caches the blocklist verdict and exposes it to the UI', async () => {
    const mock = fetchMock({
      json: async () => ({ blocked: true, reason: 'abuse' }),
    });
    setTelemetryEnabled(true);

    await refreshAccessStatus(true);

    expect(useTelemetryStore.getState().blocked).toBe(true);
    expect(useTelemetryStore.getState().blockReason).toBe('abuse');

    const calls = mock.mock.calls.length;
    await refreshAccessStatus(); // still cached
    expect(mock.mock.calls.length).toBe(calls);
  });
});
