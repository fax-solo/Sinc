/**
 * Cuts whole segments out of an online MP4 without downloading the rest. Used
 * in the browser, where YouTube slows down one long download but not short ones;
 * the phone has its own cutter (SincCanvasModule.kt).
 *
 * Only for files with an index in front (`sidx`), which is how YouTube stores
 * its silent videos.
 */
interface Box {
  type: string;
  start: number;
  body: number;
  end: number;
}

export interface Piece {
  /** Everything before the index: a player needs it first. */
  headerBytes: number;
  from: number;
  /** Exclusive. */
  to: number;
  seconds: number;
}

const viewOf = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const long = (view: DataView, at: number): number =>
  view.getUint32(at) * 2 ** 32 + view.getUint32(at + 4);

function boxesIn(bytes: Uint8Array, start = 0, end = bytes.length): Box[] {
  const view = viewOf(bytes);
  const boxes: Box[] = [];
  let at = start;
  while (at + 8 <= end) {
    const short = view.getUint32(at);
    const wide = short === 1;
    if (wide && at + 16 > end) break;
    const size = wide ? long(view, at + 8) : short === 0 ? end - at : short;
    if (size < 8) break;
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    boxes.push({ type, start: at, body: at + (wide ? 16 : 8), end: at + size });
    at += size;
  }
  return boxes;
}

/** Which bytes hold these seconds, or null when the file has no usable index. */
export function findPiece(head: Uint8Array, startSeconds: number, seconds: number): Piece | null {
  const index = boxesIn(head).find((box) => box.type === 'sidx');
  if (!index || index.end > head.length) return null;
  const view = viewOf(head);
  const wide = view.getUint8(index.body) === 1;
  const timescale = view.getUint32(index.body + 8);
  let at = index.body + 12;
  let byte = index.end + (wide ? long(view, at + 8) : view.getUint32(at + 4));
  at += wide ? 16 : 8;
  const count = view.getUint16(at + 2);
  at += 4;
  if (!timescale) return null;

  let time = 0;
  let piece: Piece | null = null;
  for (let entry = 0; entry < count && at + 12 <= index.end; entry += 1, at += 12) {
    const reference = view.getUint32(at);
    // The top bit would point to another index instead of to video.
    if (reference >= 2 ** 31) return null;
    const length = view.getUint32(at + 4) / timescale;
    // Whole segments: each begins with a complete picture, so jumping back to
    // the beginning costs nothing.
    if (!piece && time + length > startSeconds) {
      piece = { headerBytes: index.start, from: byte, to: byte, seconds: 0 };
    }
    byte += reference;
    time += length;
    if (piece) {
      piece.to = byte;
      piece.seconds += length;
      if (piece.seconds >= seconds) break;
    }
  }
  return piece;
}

/** Moves the segments to the beginning of time, as if nothing came before them. */
export function startAtZero(segments: Uint8Array): Uint8Array {
  const moved = segments.slice();
  const view = viewOf(moved);
  let first: number | null = null;
  for (const moof of boxesIn(moved).filter((box) => box.type === 'moof')) {
    for (const traf of boxesIn(moved, moof.body, moof.end).filter((box) => box.type === 'traf')) {
      for (const time of boxesIn(moved, traf.body, traf.end)) {
        if (time.type !== 'tfdt') continue;
        const wide = view.getUint8(time.body) === 1;
        const at = time.body + 4;
        const value = wide ? long(view, at) : view.getUint32(at);
        first ??= value;
        const shifted = Math.max(0, value - first);
        if (wide) view.setUint32(at, Math.floor(shifted / 2 ** 32));
        view.setUint32(wide ? at + 4 : at, shifted % 2 ** 32);
      }
    }
  }
  return moved;
}
