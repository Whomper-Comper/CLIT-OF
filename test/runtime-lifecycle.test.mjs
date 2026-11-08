import assert from 'node:assert/strict';
import { test } from 'node:test';
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

test('shutdown stops every service, drains rejected and pending handlers, and closes once', async () => {
  const { RuntimeLifecycle } = await import('../dist/runtimeLifecycle.js');
  const handler = deferred(), worker = deferred(), calls = [];
  const life = new RuntimeLifecycle({
    stop: [() => { calls.push('stop-a'); throw new Error('stop failed'); },
      () => { calls.push('stop-b'); return worker.promise; }],
    destroy: async () => { calls.push('destroy'); }, close: () => { calls.push('close'); },
    onError: () => { calls.push('error'); },
  });
  const active = life.run(async () => { await handler.promise; calls.push('handler'); throw new Error('handler failed'); });
  const rejected = assert.rejects(active, /handler failed/);
  const stopping = life.shutdown();
  assert.equal(life.shutdown(true), stopping);
  assert.deepEqual(calls.slice(0, 2), ['stop-a', 'stop-b']);
  await life.run(() => { throw new Error('late ready/member event must not run'); });
  worker.resolve();
  await Promise.resolve();
  assert.ok(!calls.includes('close'));
  handler.resolve();
  await rejected;
  await stopping;
  assert.deepEqual(calls.slice(-2), ['destroy', 'close']);
  assert.equal(calls.filter(c => c === 'close').length, 1);
  assert.equal(life.exitCode, 1);
  await life.shutdown();
  assert.equal(life.exitCode, 1);
});

test('destroy failure still closes storage after all services settle', async () => {
  const { RuntimeLifecycle } = await import('../dist/runtimeLifecycle.js');
  let closed = false;
  const life = new RuntimeLifecycle({ stop: [], destroy: async () => { throw new Error('destroy'); },
    close: () => { closed = true; }, onError: () => {} });
  await life.shutdown();
  assert.equal(closed, true);
  assert.equal(life.exitCode, 1);
});

test('a handler initiating shutdown remains admitted until its continuation finishes', async () => {
  const { RuntimeLifecycle } = await import('../dist/runtimeLifecycle.js');
  const pending = deferred();
  let closed = false, stopping;
  const life = new RuntimeLifecycle({ stop: [], destroy: async () => {}, close: () => { closed = true; }, onError: () => {} });
  const active = life.run(() => { stopping = life.shutdown(); return pending.promise; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, false);
  pending.resolve(); await active; await stopping;
  assert.equal(closed, true);
});

test('event failures settled before shutdown are reported exactly once and retain failure status', async () => {
  const { RuntimeLifecycle } = await import('../dist/runtimeLifecycle.js');
  const errors = [];
  const failure = new Error('event failed');
  const life = new RuntimeLifecycle({ stop: [], destroy: async () => {}, close: () => {}, onError: e => errors.push(e) });
  await assert.rejects(life.run(() => { throw failure; }), /event failed/);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors, [failure]);
  assert.equal(life.exitCode, 1);
  await life.shutdown();
  assert.deepEqual(errors, [failure]);
  assert.equal(life.exitCode, 1);
});
