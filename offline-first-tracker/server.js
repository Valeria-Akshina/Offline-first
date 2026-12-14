const express = require('express');
const fs = require('fs').promises;
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'tasks.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

app.use(express.json());
app.use(express.static(PUBLIC_DIR));

async function ensureDataFile() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.access(DATA_FILE);
  } catch {
    await fs.writeFile(DATA_FILE, '[]\n', 'utf8');
  }
}

async function readTasks() {
  await ensureDataFile();
  const raw = await fs.readFile(DATA_FILE, 'utf8');
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeTasks(tasks) {
  await ensureDataFile();
  await fs.writeFile(DATA_FILE, JSON.stringify(tasks, null, 2) + '\n', 'utf8');
}

app.get('/api/tasks', async (req, res) => {
  try {
    const tasks = await readTasks();
    res.status(200).json(tasks);
  } catch (err) {
    res.status(500).json({ error: 'Failed to read tasks', details: err.message });
  }
});

app.post('/api/tasks', async (req, res) => {
  try {
    const { id, title, priority = 'medium', done = false, updatedAt } = req.body || {};
    if (!id || typeof title !== 'string' || !title.trim()) {
      return res.status(400).json({ error: 'Fields "id" and non-empty "title" are required' });
    }

    const tasks = await readTasks();
    const existing = tasks.find((t) => t.id === id);

    // Идемпотентность: повторный POST с тем же id не создаёт дубликат и возвращает 200
    if (existing) {
      return res.status(200).json(existing);
    }

    const newTask = {
      id,
      title: title.trim(),
      priority: ['low', 'medium', 'high'].includes(priority) ? priority : 'medium',
      done: Boolean(done),
      updatedAt: updatedAt || new Date().toISOString()
    };

    tasks.push(newTask);
    await writeTasks(tasks);
    return res.status(201).json(newTask);
  } catch (err) {
    return res.status(500).json({ error: 'Failed to create task', details: err.message });
  }
});

app.patch('/api/tasks/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { title, priority, done, updatedAt } = req.body || {};

    const tasks = await readTasks();
    const index = tasks.findIndex((t) => t.id === id);

    if (index === -1) {
      return res.status(404).json({ error: 'Task not found' });
    }

    const current = tasks[index];
    const updatedTask = {
      ...current,
      ...(typeof title === 'string' && title.trim() ? { title: title.trim() } : {}),
      ...(priority && ['low', 'medium', 'high'].includes(priority) ? { priority } : {}),
      ...(typeof done === 'boolean' ? { done } : {}),
      updatedAt: updatedAt || new Date().toISOString()
    };

    tasks[index] = updatedTask;
    await writeTasks(tasks);
    return res.status(200).json(updatedTask);
  } catch (err) {
    return res.status(500).json({ error: 'Failed to update task', details: err.message });
  }
});

app.delete('/api/tasks/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const tasks = await readTasks();
    const filtered = tasks.filter((t) => t.id !== id);

    // Идемпотентно: если задачи уже нет, возвращаем 204 без ошибки
    if (filtered.length === tasks.length) {
      return res.status(204).send();
    }

    await writeTasks(filtered);
    return res.status(204).send();
  } catch (err) {
    return res.status(500).json({ error: 'Failed to delete task', details: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`Offline-first tracker server running at http://localhost:${PORT}`);
});
