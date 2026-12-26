import { describe, expect, it } from 'vitest';
import { findPiece, startAtZero } from './mp4Piece';

const u32 = (value: number) => [
  value >>> 24,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
];
const box = (type: string, body: number[]) => [
  ...u32(body.length + 8),
  ...[...type].map((letter) => letter.charCodeAt(0)),
  ...body,
];
/** Segments of five seconds, each with its size in bytes. */
const index = (sizes: number[]) =>
  box('sidx', [
    ...u32(0),
    ...u32(1),
    ...u32(1000),
    ...u32(0),
    ...u32(0),
    ...[0, 0, 0, sizes.length],
    ...sizes.flatMap((size) => [...u32(size), ...u32(5000), ...u32(0)]),
  ]);
const start = [...box('ftyp', [1, 2, 3, 4]), ...box('moov', [5, 6])];
const segment = (time: number) => box('moof', box('traf', box('tfdt', [...u32(0), ...u32(time)])));

describe('findPiece', () => {
  const head = new Uint8Array([...start, ...index([100, 200, 300, 400, 500])]);

  it('takes whole segments around the wanted seconds', () => {
    expect(findPiece(head, 7, 9)).toEqual({
      headerBytes: start.length,
      from: head.length + 100,
      to: head.length + 600,
      seconds: 10,
    });
  });

  it('stops at the end of the video', () => {
    expect(findPiece(head, 22, 12)).toMatchObject({ to: head.length + 1500, seconds: 5 });
    expect(findPiece(head, 99, 12)).toBeNull();
  });

  it('leaves files without a complete index alone', () => {
    expect(findPiece(new Uint8Array(start), 0, 12)).toBeNull();
    expect(findPiece(head.subarray(0, head.length - 10), 0, 12)).toBeNull();
    expect(findPiece(new Uint8Array(4), 0, 12)).toBeNull();
  });
});

it('lets the cut segments begin at zero', () => {
  const cut = new Uint8Array([...segment(5000), ...box('mdat', [9]), ...segment(10_000)]);
  const expected = [...segment(0), ...box('mdat', [9]), ...segment(5000)];
  expect([...startAtZero(cut)]).toEqual(expected);
});
