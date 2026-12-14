const DB_NAME = 'offline-tracker-db';
const DB_VERSION = 1;

export function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('tasks')) {
        db.createObjectStore('tasks', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('outbox')) {
        db.createObjectStore('outbox', { keyPath: 'opId', autoIncrement: true });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function runStore(storeName, mode, action) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = action(store);

    let result;
    if (req) {
      req.onsuccess = () => {
        result = req.result;
      };
    }
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error || (req && req.error));
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

// --- Работа с хранилищем tasks ---

export async function getAllTasks() {
  return runStore('tasks', 'readonly', (store) => store.getAll());
}

export async function putTask(task) {
  return runStore('tasks', 'readwrite', (store) => store.put(task));
}

export async function deleteTaskLocal(id) {
  return runStore('tasks', 'readwrite', (store) => store.delete(id));
}

export async function replaceAllSyncedTasks(serverTasks) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['tasks', 'outbox'], 'readwrite');
    const tasksStore = tx.objectStore('tasks');
    const outboxStore = tx.objectStore('outbox');

    const outboxReq = outboxStore.getAll();
    const existingTasksReq = tasksStore.getAll();

    tx.oncomplete = async () => {
      const pendingOps = outboxReq.result || [];
      const pendingIds = new Set(pendingOps.map((op) => op.taskId));
      const localTasks = existingTasksReq.result || [];
      const localPendingTasks = localTasks.filter(
        (t) => t.syncStatus === 'pending' || pendingIds.has(t.id)
      );

      // Открываем отдельную транзакцию для атомарного обновления списка задач
      const writeTx = db.transaction('tasks', 'readwrite');
      const writeStore = writeTx.objectStore('tasks');
      writeStore.clear();

      for (const sTask of serverTasks) {
        if (!pendingIds.has(sTask.id)) {
          writeStore.put({ ...sTask, syncStatus: 'synced' });
        }
      }
      for (const pTask of localPendingTasks) {
        writeStore.put({ ...pTask, syncStatus: 'pending' });
      }

      writeTx.oncomplete = () => resolve();
      writeTx.onerror = () => reject(writeTx.error);
    };

    tx.onerror = () => reject(tx.error);
  });
}

// --- Работа с хранилищем outbox ---

export async function enqueueOp(op) {
  return runStore('outbox', 'readwrite', (store) => store.add(op));
}

export async function getOutbox() {
  return runStore('outbox', 'readonly', (store) => store.getAll());
}

export async function removeOp(opId) {
  return runStore('outbox', 'readwrite', (store) => store.delete(opId));
}

export async function updateOp(op) {
  return runStore('outbox', 'readwrite', (store) => store.put(op));
}
