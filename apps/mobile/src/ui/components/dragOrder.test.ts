import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => {
  class Value {
    now = 0;
    setValue(next: number) {
      this.now = next;
    }
  }
  const timing = (value: Value, { toValue }: { toValue: number }) => ({
    start: (done: () => void) => {
      value.setValue(toValue);
      done();
    },
  });
  return { Animated: { Value, timing } };
});

import { DragOrder, keysOf, stepAside } from './dragOrder';

const rows = ['a', 'b', 'c', 'd', 'e'];
const move = vi.fn(() => true);
const scrollTo = vi.fn();
let order: DragOrder;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  order = new DragOrder();
  order.measured(50);
  order.use({ rows, move, scrollTo });
});
afterEach(() => {
  order.stop();
  vi.useRealTimers();
});

describe('carrying a row', () => {
  it('moves it to where it is dropped, and no further than the ends', () => {
    order.lift(3, 400);
    expect(order.take()).toBe(true);
    order.follow(290);
    expect(order.current()?.to).toBe(1);
    order.follow(-500);
    expect(order.current()?.to).toBe(0);
    order.drop();
    expect(move).toHaveBeenCalledWith(3, 0);
    expect(order.current()).toBeNull();
  });

  it('leaves everything alone when it is put back or only held', () => {
    order.lift(1, 100);
    order.released();
    expect(order.current()).toBeNull();
    order.lift(1, 100);
    order.take();
    // The row loses the touch to the list, which is not the end.
    order.released();
    expect(order.current()).not.toBeNull();
    order.follow(110);
    order.drop();
    expect(move).not.toHaveBeenCalled();
  });

  it('ends when the next song starts, and takes no touch without a carried row', () => {
    expect(order.take()).toBe(false);
    order.lift(2, 100);
    order.take();
    order.follow(0);
    order.use({ rows: rows.slice(1), move, scrollTo });
    expect(order.current()).toBeNull();
    order.drop();
    expect(move).not.toHaveBeenCalled();
  });

  it('scrolls near the edge and counts that as movement', () => {
    order.placed(0, 300);
    order.contentSize(1000);
    order.scrolled(200);
    order.lift(4, 150);
    order.take();
    order.follow(10);
    expect(order.current()?.to).toBe(1);
    vi.advanceTimersByTime(160);
    expect(scrollTo.mock.calls.at(-1)?.[0]).toBeLessThan(200);
    expect(order.current()?.to).toBe(0);
    vi.advanceTimersByTime(2000);
    expect(scrollTo).toHaveBeenLastCalledWith(0);
  });
});

it('lets the rows in between step aside', () => {
  const down = { from: 1, to: 3, rows };
  expect(rows.map((_, index) => stepAside(down, index, 50))).toEqual([0, 0, -50, -50, 0]);
  const up = { from: 3, to: 1, rows };
  expect(rows.map((_, index) => stepAside(up, index, 50))).toEqual([0, 50, 50, 0, 0]);
});

it('gives a song the same key wherever it is', () => {
  expect(keysOf([{ id: 'a' }, { id: 'b' }, { id: 'a' }])).toEqual(['a-0', 'b-0', 'a-1']);
});
