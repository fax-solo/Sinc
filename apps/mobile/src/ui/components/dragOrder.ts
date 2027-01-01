import { Animated } from 'react-native';

export interface Drag {
  from: number;
  /** Where the row would land now. */
  to: number;
  /** The rows it started with: when they change, the drag is over. */
  rows: readonly unknown[];
}

export interface DragList {
  rows: readonly unknown[];
  /** False when nothing was moved. */
  move: (from: number, to: number) => boolean;
  scrollTo: (offset: number) => void;
}

/** This close to the top or bottom the list scrolls by itself. */
const EDGE = 96;
const FASTEST_STEP = 14;
const FRAME_MS = 16;
const SETTLE_MS = 120;

/** Follows one finger that carries a row through a list of equally high rows. */
export class DragOrder {
  readonly y = new Animated.Value(0);
  rowHeight = 68;
  private list: DragList = { rows: [], move: () => false, scrollTo: () => undefined };
  private drag: Drag | null = null;
  private listeners = new Set<() => void>();
  private settling = false;
  /** True once the list has taken the touch over from the row. */
  private carrying = false;
  private finger = 0;
  private fingerStart = 0;
  private scroll = 0;
  private scrollStart = 0;
  private top = 0;
  private height = 0;
  private contentHeight = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly current = (): Drag | null => this.drag;

  use(list: DragList): void {
    this.list = list;
    if (this.drag && this.drag.rows !== list.rows) this.stop();
  }

  scrolled(offset: number): void {
    // While a row is carried, only the steps below scroll.
    if (!this.drag) this.scroll = offset;
  }

  placed(top: number, height: number): void {
    this.top = top;
    this.height = height;
  }

  measured(rowHeight: number): void {
    if (rowHeight > 0) this.rowHeight = rowHeight;
  }

  contentSize(height: number): void {
    this.contentHeight = height;
  }

  lift(from: number, finger: number): void {
    if (this.drag || this.list.rows.length < 2) return;
    this.y.setValue(0);
    this.carrying = false;
    this.finger = finger;
    this.fingerStart = finger;
    this.scrollStart = this.scroll;
    this.set({ from, to: from, rows: this.list.rows });
    this.timer = setInterval(this.scrollAtEdge, FRAME_MS);
  }

  /** Whether the list should take the touch. */
  take(): boolean {
    if (this.drag && !this.settling) this.carrying = true;
    return this.carrying;
  }

  follow(finger: number): void {
    this.finger = finger;
    this.update();
  }

  /** The finger left the row: only the end when the list has not taken it. */
  released(): void {
    if (!this.carrying) this.drop();
  }

  drop(): void {
    const { drag } = this;
    if (!drag || this.settling) return;
    this.stopTimer();
    this.settling = true;
    Animated.timing(this.y, {
      toValue: (drag.to - drag.from) * this.rowHeight,
      duration: SETTLE_MS,
      useNativeDriver: false,
    }).start(() => {
      const last = this.drag;
      if (last && last.rows === this.list.rows && last.to !== last.from) {
        this.list.move(last.from, last.to);
      }
      this.stop();
    });
  }

  stop(): void {
    this.stopTimer();
    this.settling = false;
    this.carrying = false;
    if (this.drag) this.set(null);
  }

  private set(drag: Drag | null): void {
    this.drag = drag;
    for (const listener of [...this.listeners]) listener();
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private update(): void {
    const { drag } = this;
    if (!drag || this.settling) return;
    const last = drag.rows.length - 1;
    const moved = this.finger - this.fingerStart + this.scroll - this.scrollStart;
    const y = Math.max(
      -drag.from * this.rowHeight,
      Math.min((last - drag.from) * this.rowHeight, moved)
    );
    this.y.setValue(y);
    const to = drag.from + Math.round(y / this.rowHeight);
    if (to !== drag.to) this.set({ ...drag, to });
  }

  private readonly scrollAtEdge = (): void => {
    if (!this.carrying || this.height <= 0) return;
    const above = this.top + EDGE - this.finger;
    const below = this.finger - (this.top + this.height - EDGE);
    const depth = above > 0 ? -above : below > 0 ? below : 0;
    if (depth === 0) return;
    const step = Math.max(-1, Math.min(1, depth / EDGE)) * FASTEST_STEP;
    const end = Math.max(0, this.contentHeight - this.height);
    const next = Math.max(0, Math.min(end, this.scroll + step));
    if (next === this.scroll) return;
    this.scroll = next;
    this.list.scrollTo(next);
    this.update();
  };
}

/** How far a row that is not carried steps aside. */
export function stepAside(drag: Drag | null, index: number, rowHeight: number): number {
  if (!drag || index === drag.from) return 0;
  if (index > drag.from && index <= drag.to) return -rowHeight;
  if (index < drag.from && index >= drag.to) return rowHeight;
  return 0;
}

/** Keys that stay with a song when it moves, also when it is in the list twice. */
export function keysOf(rows: readonly { id: string }[]): string[] {
  const seen = new Map<string, number>();
  return rows.map(({ id }) => {
    const count = seen.get(id) ?? 0;
    seen.set(id, count + 1);
    return `${id}-${count}`;
  });
}
