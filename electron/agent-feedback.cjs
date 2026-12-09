// Persistent Agent Feedback Loop for Zaude.
// Agents using Zaude's MCP server are prompted to log friction, missing tools,
// or desired features here so Zaude can continuously evolve from real agent usage.
const fs = require('node:fs');
const path = require('node:path');

const MEMORY_DIR = path.join(__dirname, '..', 'memory');
const FEEDBACK_FILE = path.join(MEMORY_DIR, 'agent-feedback.json');

function ensureDir(filePath = FEEDBACK_FILE) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function loadFeedback(filePath = FEEDBACK_FILE) {
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && Array.isArray(parsed.items)) return parsed;
    }
  } catch { /* fall back to empty store */ }
  return { version: 1, updatedAt: new Date().toISOString(), items: [] };
}

function saveFeedback(store, filePath = FEEDBACK_FILE) {
  ensureDir(filePath);
  const next = { ...store, updatedAt: new Date().toISOString() };
  fs.writeFileSync(filePath, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function addFeedback(input = {}, filePath = FEEDBACK_FILE) {
  const title = String(input.title || '').trim();
  const description = String(input.description || '').trim();
  if (!title && !description) {
    return { ok: false, error: 'Provide at least a title or description for the feedback.' };
  }
  const store = loadFeedback(filePath);
  const item = {
    id: `fb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString(),
    status: 'open', // open | resolved | wontfix
    agent: String(input.agent || 'unknown').trim(),
    category: String(input.category || 'feature').trim(), // feature | bug | cli | mcp | workflow | ux
    priority: ['low', 'medium', 'high'].includes(String(input.priority || '').toLowerCase())
      ? String(input.priority).toLowerCase()
      : 'medium',
    title: title || description.slice(0, 80),
    description: description || title,
    missingCapability: String(input.missingCapability || '').trim(),
    context: String(input.context || '').slice(0, 600),
    resolution: '',
    resolvedAt: null,
  };
  store.items.unshift(item);
  if (store.items.length > 300) store.items = store.items.slice(0, 300);
  saveFeedback(store, filePath);
  return { ok: true, item, openCount: store.items.filter((x) => x.status === 'open').length };
}

function listFeedback({ status = 'all', limit = 50 } = {}, filePath = FEEDBACK_FILE) {
  const store = loadFeedback(filePath);
  let items = store.items;
  if (status && status !== 'all') {
    items = items.filter((x) => x.status === status);
  }
  return {
    ok: true,
    total: store.items.length,
    openCount: store.items.filter((x) => x.status === 'open').length,
    items: items.slice(0, Math.max(1, Number(limit) || 50)),
  };
}

function resolveFeedback(id, { resolution = '', status = 'resolved' } = {}, filePath = FEEDBACK_FILE) {
  const store = loadFeedback(filePath);
  const item = store.items.find((x) => x.id === id);
  if (!item) return { ok: false, error: `Feedback item not found: ${id}` };
  item.status = status === 'wontfix' ? 'wontfix' : 'resolved';
  item.resolution = String(resolution || '').trim();
  item.resolvedAt = new Date().toISOString();
  saveFeedback(store, filePath);
  return { ok: true, item };
}

module.exports = {
  FEEDBACK_FILE,
  loadFeedback,
  saveFeedback,
  addFeedback,
  listFeedback,
  resolveFeedback,
};
