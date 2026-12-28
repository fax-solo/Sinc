/**
 * Which picks Home shows. They stay the same all day, so the page does not
 * change behind the listener's back. Pulling the page down asks for others, and
 * those stay until the next pull or the next day.
 */
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { localDayKey } from './affinity';

interface Picks {
  day: string;
  round: number;
}

function today(nowMs: number): Picks {
  const day = localDayKey(nowMs);
  try {
    const saved = JSON.parse(storage.getString(STORAGE_KEYS.HOME_PICKS) ?? 'null') as Picks | null;
    if (saved?.day === day && Number.isInteger(saved.round)) return saved;
  } catch {
    // Unreadable: start the day over.
  }
  return { day, round: 0 };
}

/** Seed for everything Home chooses by chance. */
export function homePicksKey(nowMs: number): string {
  const { day, round } = today(nowMs);
  return round > 0 ? `${day}:${round}` : day;
}

/** Whether the listener asked for other picks today. */
export function hasNewHomePicks(nowMs: number): boolean {
  return today(nowMs).round > 0;
}

export function pickHomeAgain(nowMs = Date.now()): void {
  const { day, round } = today(nowMs);
  storage.setString(STORAGE_KEYS.HOME_PICKS, JSON.stringify({ day, round: round + 1 }));
}
