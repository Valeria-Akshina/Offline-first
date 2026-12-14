import {
  getAllTasks,
  putTask,
  deleteTaskLocal,
  replaceAllSyncedTasks,
  enqueueOp,
  getOutbox
} from './db.js';
import { syncOutbox } from './sync.js';

const netBadgeEl = document.getElementById('net-badge');
const outboxCountEl = document.getElementById('outbox-count');
const syncBtnEl = document.getElementById('sync-btn');
const taskFormEl = document.getElementById('task-form');
const taskTitleEl = document.getElementById('task-title');
const taskPriorityEl = document.getElementById('task-priority');
const taskListEl = document.getElementById('task-list');
const syncLogEl = document.getElementById('sync-log');

const MAX_LOG_ITEMS = 12;

function addLog(message) {
  const time = new Date().toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
  const li = document.createElement('li');
  li.textContent = `${time} — ${message}`;
  syncLogEl.prepend(li);

  while (syncLogEl.children.length > MAX_LOG_ITEMS) {
    syncLogEl.removeChild(syncLogEl.lastChild);
  }
}

function updateNetworkBadge() {
  const online = navigator.onLine;
  netBadgeEl.textContent = online ? 'Онлайн' : 'Офлайн';
  netBadgeEl.className = online ? 'badge badge--online' : 'badge badge--offline';
}

async function refreshOutboxCounter() {
  const queue = await getOutbox();
  outboxCountEl.textContent = String(queue.length);
}

function renderTasks(tasks) {
  taskListEl.innerHTML = '';

  if (!tasks.length) {
    const empty = document.createElement('li');
    empty.className = 'task-item';
    empty.textContent = 'Задач пока нет. Добавьте первую задачу выше.';
    taskListEl.appendChild(empty);
    return;
  }

  for (const task of tasks) {
    const li = document.createElement('li');
    li.className = 'task-item';

    const main = document.createElement('div');
    main.className = 'task-item__main';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = Boolean(task.done);
    checkbox.addEventListener('change', () => handleToggleTask(task));

    const titleSpan = document.createElement('span');
    titleSpan.className = task.item__title || 'task-item__title';
    if (task.done) {
      titleSpan.classList.add('is-done');
    }
    titleSpan.textContent = task.title;

    main.append(checkbox, titleSpan);

    const meta = document.createElement('div');
    meta.className = 'task-item__meta';

    const prioritySpan = document.createElement('span');
    prioritySpan.className = 'priority-tag';
    prioritySpan.textContent = task.priority || 'medium';

    const statusBadge = document.createElement('span');
    const isPending = task.syncStatus === 'pending';
    statusBadge.className = isPending ? 'badge badge--pending' : 'badge badge--synced';
    statusBadge.textContent = isPending ? 'Ожидает отправки' : 'Синхронизировано';

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'btn btn--danger';
    deleteBtn.textContent = 'Удалить';
    deleteBtn.addEventListener('click', () => handleDeleteTask(task.id));

    meta.append(prioritySpan, statusBadge, deleteBtn);
    li.append(main, meta);
    taskListEl.appendChild(li);
  }
}

async function renderFromLocalDB() {
  const tasks = await getAllTasks();
  renderTasks(tasks);
  await refreshOutboxCounter();
}

async function runSyncAndPull() {
  if (!navigator.onLine) {
    await refreshOutboxCounter();
    return;
  }

  await syncOutbox({
    onProgress: async () => {
      await renderFromLocalDB();
    },
    onLog: addLog
  });

  try {
    const res = await fetch('/api/tasks');
    if (res.ok) {
      const serverTasks = await res.json();
      await replaceAllSyncedTasks(serverTasks);
      await renderFromLocalDB();
    }
  } catch {
    // Если запрос не прошёл — остаёмся на локальных данных из IndexedDB
  }
}

async function handleCreateTask(event) {
  event.preventDefault();
  const title = taskTitleEl.value.trim();
  if (!title) return;

  const priority = taskPriorityEl.value;
  const now = new Date().toISOString();
  const task = {
    id: crypto.randomUUID(),
    title,
    priority,
    done: false,
    updatedAt: now,
    syncStatus: 'pending'
  };

  await putTask(task);
  await enqueueOp({
    type: 'CREATE',
    taskId: task.id,
    payload: {
      id: task.id,
      title: task.title,
      priority: task.priority,
      done: task.done,
      updatedAt: task.updatedAt
    },
    createdAt: Date.now(),
    retries: 0
  });

  taskTitleEl.value = '';
  await renderFromLocalDB();
  addLog(
    navigator.onLine
      ? `Операция CREATE добавлена в очередь (задача "${task.title}")`
      : `Офлайн: операция CREATE добавлена в очередь (задача "${task.title}")`
  );

  if (navigator.onLine) {
    await runSyncAndPull();
  }
}

async function handleToggleTask(task) {
  const updatedTask = {
    ...task,
    done: !task.done,
    updatedAt: new Date().toISOString(),
    syncStatus: 'pending'
  };

  await putTask(updatedTask);
  await enqueueOp({
    type: 'UPDATE',
    taskId: updatedTask.id,
    payload: {
      title: updatedTask.title,
      priority: updatedTask.priority,
      done: updatedTask.done,
      updatedAt: updatedTask.updatedAt
    },
    createdAt: Date.now(),
    retries: 0
  });

  await renderFromLocalDB();
  addLog(
    navigator.onLine
      ? `Операция UPDATE добавлена в очередь (done=${updatedTask.done})`
      : `Офлайн: операция UPDATE добавлена в очередь (done=${updatedTask.done})`
  );

  if (navigator.onLine) {
    await runSyncAndPull();
  }
}

async function handleDeleteTask(taskId) {
  await deleteTaskLocal(taskId);
  await enqueueOp({
    type: 'DELETE',
    taskId,
    payload: null,
    createdAt: Date.now(),
    retries: 0
  });

  await renderFromLocalDB();
  addLog(
    navigator.onLine
      ? `Операция DELETE добавлена в очередь (${taskId.slice(0, 8)})`
      : `Офлайн: операция DELETE добавлена в очередь (${taskId.slice(0, 8)})`
  );

  if (navigator.onLine) {
    await runSyncAndPull();
  }
}

async function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    try {
      await navigator.serviceWorker.register('./sw.js');
    } catch (err) {
      addLog(`Ошибка регистрации Service Worker: ${err.message}`);
    }
  }
}

taskFormEl.addEventListener('submit', handleCreateTask);

syncBtnEl.addEventListener('click', async () => {
  addLog('Ручной запуск синхронизации...');
  await runSyncAndPull();
});

window.addEventListener('online', async () => {
  updateNetworkBadge();
  addLog('Сеть восстановлена — запуск синхронизации очереди');
  await runSyncAndPull();
});

window.addEventListener('offline', () => {
  updateNetworkBadge();
  addLog('Соединение потеряно — работаем в офлайн-режиме');
});

async function init() {
  updateNetworkBadge();
  await registerServiceWorker();
  await renderFromLocalDB();
  addLog('Приложение инициализировано из IndexedDB');
  await runSyncAndPull();
}

init();
