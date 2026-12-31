/**
 * Tracks in-flight batch requests per translation run. A page translation
 * sends several batches concurrently under one runId; cancelling the run must
 * abort every batch, not just the most recent one.
 */
export function createRunRegistry({ cancelTtlMs = 5 * 60 * 1000 } = {}) {
  const active = new Map();
  const cancelled = new Set();

  function begin(runId) {
    const controller = new AbortController();
    if (cancelled.has(runId)) {
      controller.abort();
      return controller;
    }
    let controllers = active.get(runId);
    if (!controllers) {
      controllers = new Set();
      active.set(runId, controllers);
    }
    controllers.add(controller);
    return controller;
  }

  function end(runId, controller) {
    const controllers = active.get(runId);
    if (!controllers) return;
    controllers.delete(controller);
    if (controllers.size === 0) active.delete(runId);
  }

  function cancel(runId) {
    cancelled.add(runId);
    const controllers = active.get(runId);
    if (controllers) {
      for (const controller of controllers) controller.abort();
    }
    if (cancelTtlMs >= 0) {
      const timer = setTimeout(() => cancelled.delete(runId), cancelTtlMs);
      timer?.unref?.();
    }
    return controllers ? controllers.size : 0;
  }

  function isCancelled(runId) {
    return cancelled.has(runId);
  }

  function activeCount(runId) {
    return active.get(runId)?.size || 0;
  }

  return { begin, end, cancel, isCancelled, activeCount };
}
