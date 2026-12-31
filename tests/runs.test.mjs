import test from 'node:test';
import assert from 'node:assert/strict';
import { createRunRegistry } from '../src/background/runs.js';

test('cancelling a run aborts every concurrent batch and blocks late batches', () => {
  const registry = createRunRegistry({ cancelTtlMs: 50 });
  const first = registry.begin('run-a');
  const second = registry.begin('run-a');
  const otherRun = registry.begin('run-c');
  assert.equal(registry.activeCount('run-a'), 2);

  assert.equal(registry.cancel('run-a'), 2);
  assert.equal(first.signal.aborted, true);
  assert.equal(second.signal.aborted, true);
  assert.equal(otherRun.signal.aborted, false);
  assert.equal(registry.isCancelled('run-a'), true);
  assert.equal(registry.activeCount('run-a'), 2, 'controllers stay registered until their batches end');

  registry.end('run-a', first);
  registry.end('run-a', second);
  assert.equal(registry.activeCount('run-a'), 0);

  const late = registry.begin('run-a');
  assert.equal(late.signal.aborted, true, 'a batch starting after cancel is aborted immediately');
  assert.equal(registry.isCancelled('run-c'), false);
  registry.end('run-c', otherRun);
});

test('ending an unknown controller or cancelling an idle run is harmless', () => {
  const registry = createRunRegistry({ cancelTtlMs: -1 });
  assert.equal(registry.cancel('missing'), 0);
  assert.doesNotThrow(() => registry.end('missing', new AbortController()));
  const controller = registry.begin('run-x');
  assert.equal(controller.signal.aborted, false);
  assert.equal(registry.isCancelled('run-x'), false);
});
