import { getOutbox, removeOp, updateOp, runStore } from './db.js';

let isSyncing = false;

async function sendOperationToServer(op) {
  if (op.type === 'CREATE') {
    const res = await fetch('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(op.payload)
    });
    if (!res.ok && res.status !== 200 && res.status !== 201) {
      throw new Error(`CREATE failed with status ${res.status}`);
    }
    return true;
  }

  if (op.type === 'UPDATE') {
    const res = await fetch(`/api/tasks/${encodeURIComponent(op.taskId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(op.payload)
    });
    if (res.status === 404) {
      // Логическая ошибка: задача не найдена на сервере — убираем операцию из очереди
      return { logicalSkip: true };
    }
    if (!res.ok) {
      throw new Error(`UPDATE failed with status ${res.status}`);
    }
    return true;
  }

  if (op.type === 'DELETE') {
    const res = await fetch(`/api/tasks/${encodeURIComponent(op.taskId)}`, {
      method: 'DELETE'
    });
    if (!res.ok && res.status !== 204 && res.status !== 200) {
      throw new Error(`DELETE failed with status ${res.status}`);
    }
    return true;
  }

  return { logicalSkip: true };
}

async function markTaskSyncedIfNoPendingOps(taskId, remainingOps) {
  const hasMoreForTask = remainingOps.some((item) => item.taskId === taskId);
  if (hasMoreForTask) return;

  const task = await runStore('tasks', 'readonly', (store) => store.get(taskId));
  if (task) {
    await runStore('tasks', 'readwrite', (store) =>
      store.put({ ...task, syncStatus: 'synced' })
    );
  }
}

export async function syncOutbox({ onProgress, onLog } = {}) {
  if (isSyncing) {
    return { skipped: true, reason: 'already-syncing' };
  }
  if (!navigator.onLine) {
    return { skipped: true, reason: 'offline' };
  }

  isSyncing = true;
  let sentCount = 0;
  let errorCount = 0;

  try {
    const queue = await getOutbox();
    for (let i = 0; i < queue.length; i += 1) {
      const op = queue[i];
      try {
        const result = await sendOperationToServer(op);
        if (result && result.logicalSkip) {
          await removeOp(op.opId);
          if (onProgress) await onProgress();
          continue;
        }

        await removeOp(op.opId);
        sentCount += 1;

        const leftOps = queue.slice(i + 1);
        await markTaskSyncedIfNoPendingOps(op.taskId, leftOps);

        if (onProgress) {
          await onProgress();
        }
      } catch (err) {
        errorCount += 1;
        const updatedOp = {
          ...op,
          retries: (op.retries || 0) + 1,
          lastAttemptAt: new Date().toISOString(),
          lastError: err.message
        };
        await updateOp(updatedOp);

        if (onLog) {
          onLog(
            `Сбой синхронизации (${op.type} ${op.taskId.slice(0, 8)}): ${err.message}. Очередь поставлена на паузу.`
          );
        }
        // Прерываем цикл, чтобы сохранить строгий порядок FIFO
        break;
      }
    }

    if (sentCount > 0 && onLog) {
      onLog(`Сеть активна: отправлено операций — ${sentCount}, ошибок — ${errorCount}.`);
    }

    return { skipped: false, sentCount, errorCount };
  } finally {
    isSyncing = false;
  }
}
