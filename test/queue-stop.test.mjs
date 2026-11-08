import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PacedQueue } from '../dist/queues.js';

test('queue stop rejects pending work and waits for the active write', async () => {
  const queue = new PacedQueue(0);
  let release, entered, writes = 0, drained = false;
  const ready = new Promise(resolve => { entered = resolve; });
  const active = queue.run(async () => { writes++; entered(); await new Promise(resolve => { release = resolve; }); return 42; });
  const pending = queue.run(async () => { writes++; });
  const rejected = assert.rejects(pending, /stopp/i);
  await ready;
  assert.equal(typeof queue.stop, 'function');
  const stop = queue.stop();
  assert.equal(queue.stop(), stop);
  stop.then(() => { drained = true; });
  await rejected;
  await assert.rejects(queue.run(async () => { writes++; }), /stopp/i);
  assert.equal(drained, false);
  release();
  assert.equal(await active, 42);
  await stop;
  assert.equal(writes, 1);
});

test('queue stop cancels the spacing timer and never selects an empty queue', async () => {
  let entered, aborted = false;
  const waiting = new Promise(resolve => { entered = resolve; });
  const sleep = (_ms, _value, { signal }) => new Promise((_, reject) => {
    entered();
    signal.addEventListener('abort', () => { aborted = true; reject(new DOMException('stopped', 'AbortError')); }, { once: true });
  });
  const queue = new PacedQueue(1000, sleep, () => 0);
  assert.equal(await queue.run(async () => 'first'), 'first');
  const next = queue.run(async () => assert.fail('unstarted callback ran'));
  const rejected = assert.rejects(next, /stopp/i);
  await waiting;
  await queue.stop();
  await rejected;
  assert.equal(aborted, true);
});
