/**
 * What the user decided about the Canvas of a song: which video, from where, or
 * none at all, and which part of the picture each place shows.
 */
import { create } from 'zustand';
import { storage, STORAGE_KEYS } from '../../utils/storage';

/** The visible part: 0 is the left or upper edge, 1 the other one. */
export interface Framing {
  x: number;
  y: number;
  zoom: number;
}

/** The Player and the lyrics share one picture; the mini player is tiny. */
export type CanvasPlace = 'page' | 'mini';

export interface CanvasChoice {
  /** A YouTube id or an Apple preview. Null for no Canvas, left out for automatic. */
  video?: string | null;
  title?: string;
  /** Where the clip starts, in seconds. */
  start?: number;
  /** The length of the whole video. */
  seconds?: number;
  page?: Framing;
  mini?: Framing;
}

export const CENTERED: Framing = { x: 0.5, y: 0.5, zoom: 1 };
export const MAX_ZOOM = 3;
const MAX_CHOICES = 500;
/** Holds the framing of every song without one of its own. */
export const EVERY_SONG = '*';

const within = (value: unknown, low: number, high: number, otherwise: number): number =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(high, Math.max(low, value))
    : otherwise;

export function cleanFraming(raw: unknown): Framing | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { x, y, zoom } = raw as Partial<Framing>;
  return { x: within(x, 0, 1, 0.5), y: within(y, 0, 1, 0.5), zoom: within(zoom, 1, MAX_ZOOM, 1) };
}

/** A YouTube id, or the address of a preview on Apple's own servers. */
const isVideo = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[\w-]{11}|https:\/\/[\w.-]+\.apple\.com\/[^\s#]+)$/.test(value);

function cleanChoice(raw: unknown): CanvasChoice | null {
  if (!raw || typeof raw !== 'object') return null;
  const { video, title, start, seconds, page, mini } = raw as CanvasChoice;
  const choice: CanvasChoice = {
    ...(video === null || isVideo(video) ? { video } : {}),
    ...(typeof title === 'string' ? { title: title.slice(0, 200) } : {}),
    ...(isVideo(video) && start !== undefined ? { start: within(start, 0, 36_000, 0) } : {}),
    ...(typeof seconds === 'number' ? { seconds: within(seconds, 0, 36_000, 0) } : {}),
    ...(page ? { page: cleanFraming(page) } : {}),
    ...(mini ? { mini: cleanFraming(mini) } : {}),
  };
  return Object.keys(choice).length > 0 ? choice : null;
}

/** Checks saved choices and those of a backup, which is a file anyone can edit. */
export function cleanChoices(raw: unknown): Record<string, CanvasChoice> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).flatMap(([id, value]): Array<[string, CanvasChoice]> => {
      const choice = cleanChoice(value);
      return choice ? [[id, choice]] : [];
    })
  );
}

interface CanvasChoicesState {
  choices: Record<string, CanvasChoice>;
  /** Replaces the choice of a song; null goes back to automatic. */
  set: (trackId: string, choice: CanvasChoice | null) => void;
  merge: (trackId: string, part: Partial<CanvasChoice>) => void;
  restore: (choices: Record<string, CanvasChoice>) => void;
}

function save(choices: Record<string, CanvasChoice>): { choices: Record<string, CanvasChoice> } {
  const { [EVERY_SONG]: every, ...songs } = choices;
  const kept: Record<string, CanvasChoice> = {
    ...(every ? { [EVERY_SONG]: every } : {}),
    ...Object.fromEntries(Object.entries(songs).slice(-MAX_CHOICES)),
  };
  storage.setObject(STORAGE_KEYS.CANVAS_CHOICES, kept);
  return { choices: kept };
}

export const useCanvasChoices = create<CanvasChoicesState>()((set, get) => ({
  choices: cleanChoices(storage.getObject(STORAGE_KEYS.CANVAS_CHOICES)),
  set: (trackId, choice) => {
    // Taken out first, so that the newest choice is the last one.
    const rest = { ...get().choices };
    delete rest[trackId];
    set(save(choice ? { ...rest, [trackId]: choice } : rest));
  },
  merge: (trackId, part) => get().set(trackId, { ...get().choices[trackId], ...part }),
  restore: (choices) => set(save({ ...get().choices, ...cleanChoices(choices) })),
}));

export const canvasChoiceOf = (trackId: string): CanvasChoice | undefined =>
  useCanvasChoices.getState().choices[trackId];

export function framingIn(
  choices: Record<string, CanvasChoice>,
  trackId: string,
  place: CanvasPlace
): Framing {
  return choices[trackId]?.[place] ?? choices[EVERY_SONG]?.[place] ?? CENTERED;
}

/** The video id in a link as people copy it from YouTube, or null. */
export function videoIdFromLink(text: string): string | null {
  const link = text.trim();
  const id =
    /^(?:https?:\/\/)?(?:[\w-]+\.)?youtube\.com\/(?:watch\?(?:[^\s#]*&)?v=|shorts\/|embed\/|live\/)([\w-]{11})(?![\w-])/i.exec(
      link
    ) ?? /^(?:https?:\/\/)?youtu\.be\/([\w-]{11})(?![\w-])/i.exec(link);
  return id?.[1] ?? null;
}
