/** Wire format for server-owned checkpoints. UI evidence is preserved, never regenerated. */
export function checkpointItem(task, itemId, payload) {
  const item = task.items.find(candidate => candidate.itemId === itemId);
  if (!item || !Array.isArray(payload?.results)) throw new Error('invalid checkpoint item');
  const rows = payload.results.filter(row => row.itemId === itemId);
  const missing = rows.filter(row => row.ok !== true).map(row => row.date);
  return {
    batchId: task.taskId, taskId: task.taskId, itemId,
    payload: {
      source: payload.source, schemaVersion: payload.schemaVersion,
      runId: payload.runId, startedAt: payload.startedAt, capturedAt: payload.capturedAt,
      items: [{ ...item }], itemCount: 1,
      requestedDates: payload.requestedDates, dateCount: payload.dateCount,
      dateRange: payload.dateRange, results: rows, resultCount: rows.length,
      complete: missing.length === 0, processingComplete: true,
      skippedItems: missing.length ? [{ itemId, reason: 'MISSING_HISTORY', dates: missing }] : [],
      currentSnapshots: (payload.currentSnapshots || []).filter(entry => entry.itemId === itemId),
      availableHistory: (payload.availableHistory || []).filter(entry => entry.itemId === itemId),
      ...(payload.captureFailure?.itemId === itemId
        ? {captureFailure: {...payload.captureFailure}} : {}),
      requiredFields: ['sales', 'price', 'stock'], warnings: [],
    },
  };
}

export function checkpointResume(task, state) {
  const ids = task.items.map(item => item.itemId);
  const done = state?.completedItems;
  const pending = state?.pendingItems;
  if (state?.checkpointVersion !== 1 || state.taskId !== task.taskId || state.batchId !== task.taskId
      || !Array.isArray(done) || !Array.isArray(pending) || state.savedCount !== done.length
      || state.total !== ids.length || new Set([...done, ...pending]).size !== ids.length
      || done.length + pending.length !== ids.length
      || [...done, ...pending].some(id => !ids.includes(id))) {
    throw new Error('server checkpoint does not match this batch');
  }
  const payload = state.payload;
  if (!payload) {
    if (done.length) throw new Error('saved items have no server result');
    return null;
  }
  if (!payload.runId || !payload.startedAt || !Array.isArray(payload.results)
      || JSON.stringify(payload.requestedDates) !== JSON.stringify(task.dates)) {
    throw new Error('server checkpoint carries invalid capture identity or dates');
  }
  const keys = new Set();
  for (const row of payload.results) {
    const key = `${row.itemId}/${row.date}`;
    if (!done.includes(row.itemId) || !task.dates.includes(row.date) || keys.has(key)) {
      throw new Error('server checkpoint contains unexpected or duplicate rows');
    }
    keys.add(key);
  }
  if (keys.size !== done.length * task.dates.length) throw new Error('server checkpoint rows missing');
  const skippedItems = payload.skippedItems || [];
  return {
    serverCheckpoint: true, prefixLength: 0,
    runId: payload.runId, startedAt: payload.startedAt, rows: payload.results,
    epoch: payload.results.reduce((value, row) => Math.max(value,
      row.evidence?.history?.epoch || row.evidence?.sourceAbsence?.epoch || 0), done.length),
    selectedCount: done.length,
    completedItems: done.filter(id => !skippedItems.some(entry => entry.itemId === id)),
    skippedItems, currentSnapshots: payload.currentSnapshots || [],
  };
}
