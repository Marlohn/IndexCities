import { openSync, readSync, writeSync, closeSync, fstatSync } from 'node:fs';
import type { History } from './hist.ts';

/**
 * Durable, columnar chronicle format.
 *
 * The history is append-only and columnar in memory; on disk it is written as
 * a small header plus the five columns as raw typed arrays. Reading verifies
 * the count, the column sizes and the chronological order, so a corrupted or
 * truncated file is rejected instead of silently producing a false history.
 *
 * Layout (little endian, as written by the platform):
 *   magic  "ICHI" (4 bytes)
 *   version u32 (1)
 *   count   u32
 *   minute  Int32[count]
 *   code    Uint8[count]
 *   a       Int32[count]
 *   b       Int32[count]
 *   c       Float32[count]
 */

const MAGIC = 0x49484349; // "ICHI"
const VERSION = 1;
const HEADER = 12;

export function saveHistory(hist: History, path: string): { records: number; bytes: number } {
  const fd = openSync(path, 'w');
  try {
    const header = Buffer.alloc(HEADER);
    header.writeUInt32LE(MAGIC, 0);
    header.writeUInt32LE(VERSION, 4);
    header.writeUInt32LE(hist.n, 8);
    writeSync(fd, header);
    const n = hist.n;
    const cols: Array<ArrayBufferView> = [
      hist.minute.subarray(0, n),
      hist.code.subarray(0, n),
      hist.a.subarray(0, n),
      hist.b.subarray(0, n),
      hist.c.subarray(0, n),
    ];
    let bytes = HEADER;
    for (const col of cols) {
      const buf = Buffer.from(col.buffer, col.byteOffset, col.byteLength);
      writeSync(fd, buf);
      bytes += buf.length;
    }
    return { records: n, bytes };
  } finally {
    closeSync(fd);
  }
}

export interface LoadedHistory {
  minute: Int32Array;
  code: Uint8Array;
  a: Int32Array;
  b: Int32Array;
  c: Float32Array;
  count: number;
}

export function loadHistory(path: string): LoadedHistory {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    if (size < HEADER) throw new Error('history file too short');
    const header = Buffer.alloc(HEADER);
    readSync(fd, header, 0, HEADER, 0);
    if (header.readUInt32LE(0) !== MAGIC) throw new Error('not an IndexCities history file');
    const version = header.readUInt32LE(4);
    if (version !== VERSION) throw new Error(`unsupported history version ${version}`);
    const count = header.readUInt32LE(8);
    const expected = HEADER + count * (4 + 1 + 4 + 4 + 4);
    if (size !== expected) {
      throw new Error(`history file is truncated or padded: ${size} bytes, expected ${expected}`);
    }
    const minute = new Int32Array(count);
    const code = new Uint8Array(count);
    const a = new Int32Array(count);
    const b = new Int32Array(count);
    const c = new Float32Array(count);
    const cols: Array<{ view: ArrayBufferView; bytes: number }> = [
      { view: minute, bytes: count * 4 },
      { view: code, bytes: count },
      { view: a, bytes: count * 4 },
      { view: b, bytes: count * 4 },
      { view: c, bytes: count * 4 },
    ];
    let offset = HEADER;
    for (const col of cols) {
      const buf = Buffer.from(col.view.buffer, col.view.byteOffset, col.bytes);
      const read = readSync(fd, buf, 0, col.bytes, offset);
      if (read !== col.bytes) throw new Error('short read from history file');
      offset += col.bytes;
    }
    let prev = -1;
    for (let k = 0; k < count; k++) {
      if (minute[k] < prev) throw new Error(`history out of order at record ${k}`);
      prev = minute[k];
    }
    return { minute, code, a, b, c, count };
  } finally {
    closeSync(fd);
  }
}
