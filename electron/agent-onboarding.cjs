const { randomUUID } = require('node:crypto');
const guide = require('../src/agent-guide.json');

const { title, revision, summary, steps, seriesPlaybook, checkpoint, access } = guide;
const publicGuide = { title, revision, summary, steps, seriesPlaybook, question: checkpoint.question, access };
const required = {
  ok: false,
  code: 'ZAUDE_GUIDE_REQUIRED',
  error: 'Read Help & Tips -> Agent Start Here and answer its checkpoint before using Zaude tools.',
};

function normalizeAnswer(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function checkAnswer(args) {
  return args?.revision === revision
    && typeof args?.answer === 'string'
    && normalizeAnswer(args.answer) === normalizeAnswer(checkpoint.answer);
}

function createOnboarding() {
  const sessions = new Map();

  function read() {
    // Limit memory use even if clients keep opening new guide sessions.
    if (sessions.size >= 256) sessions.delete(sessions.keys().next().value);
    const sessionId = randomUUID();
    sessions.set(sessionId, false);
    return { ok: true, sessionId, ...publicGuide };
  }

  return {
    read,
    acknowledge(args) {
      if (!sessions.has(args?.sessionId) || !checkAnswer(args)) return required;
      sessions.set(args.sessionId, true);
      return { ok: true, sessionId: args.sessionId };
    },
    allows(sessionId) {
      return sessions.get(sessionId) === true;
    },
  };
}

module.exports = { createOnboarding, checkAnswer, normalizeAnswer, publicGuide, required };
