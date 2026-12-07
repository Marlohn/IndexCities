import test from 'node:test';
import assert from 'node:assert/strict';
import { EventHeap } from '../src/core/heap.ts';

test('a fractional minute is compared as the integer that gets stored', () => {
  // Regression: push([481.5, Sim 4993, code 8]) against a stored [481, Sim 9015,
  // code 9] used to compare 481.5 > 481 and stay below the parent, hiding the
  // smaller event (the tie-break by Sim never got a chance).
  const h = new EventHeap(8);
  h.push(481, 9015, 9, 1);
  h.push(481.50728368759155, 4993, 8, 2);
  h.pop();
  assert.equal(h.outT, 481);
  assert.equal(h.outEnt, 4993);
  assert.equal(h.outCode, 8);
});

test('equal minutes pop by Sim, then code, whatever the insertion order', () => {
  const h = new EventHeap(8);
  h.push(10, 7, 12, 1);
  h.push(10, 3, 9, 1);
  h.push(10, 3, 1, 1);
  h.push(10.9, 1, 1, 1);
  const seen: string[] = [];
  while (h.pop()) seen.push(`${h.outT}:${h.outEnt}:${h.outCode}`);
  assert.deepEqual(seen, ['10:1:1', '10:3:1', '10:3:9', '10:7:12']);
});
