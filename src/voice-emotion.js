// Word-level emotion painting for Qwen3 TTS.
// The user paints words with an emotion colour; consecutive words with the same colour become one
// phrase, and the phrases are turned into a natural-language delivery direction for Qwen3 VoiceDesign.
// The model treats this as guidance for the whole line, not hard per-word control.

export const EMOTIONS = [
  { id: 'angry', label: 'Angry', color: '#ef4444', direction: 'angry, forceful, hard-hitting' },
  { id: 'excited', label: 'Excited', color: '#f97316', direction: 'excited, energetic, rising' },
  { id: 'happy', label: 'Happy', color: '#eab308', direction: 'happy, warm, smiling' },
  { id: 'calm', label: 'Calm', color: '#22c55e', direction: 'calm, relaxed, even' },
  { id: 'sad', label: 'Sad', color: '#3b82f6', direction: 'sad, tender, voice softening' },
  { id: 'scared', label: 'Scared', color: '#a855f7', direction: 'scared, nervous, shaky' },
  { id: 'playful', label: 'Playful', color: '#ec4899', direction: 'playful, teasing, light' },
  { id: 'whisper', label: 'Whisper', color: '#94a3b8', direction: 'whispered, quiet, breathy' },
  { id: 'stress', label: 'Stress', color: '#f8fafc', direction: 'strongly stressed, emphasised' },
];

const BY_ID = Object.fromEntries(EMOTIONS.map((e) => [e.id, e]));
export const emotionById = (id) => BY_ID[id] || null;

export function tokenizeWords(text) {
  return String(text || '').split(/\s+/).filter(Boolean).map((t, index) => ({ text: t, index }));
}

const bare = (w) => String(w).toLowerCase().replace(/[^\p{L}\p{N}']+/gu, '');

// Phrases of consecutive words sharing one emotion, in sentence order.
export function phrases(words, colors) {
  const out = [];
  for (const w of words) {
    const id = colors[w.index];
    if (!BY_ID[id]) continue;
    const last = out[out.length - 1];
    if (last && last.emotion === id && last.end === w.index - 1) {
      last.words.push(w.text);
      last.end = w.index;
    } else {
      out.push({ emotion: id, words: [w.text], start: w.index, end: w.index });
    }
  }
  return out.map((p) => ({ ...p, text: p.words.join(' ').replace(/[.,!?;:…]+$/u, '') }));
}

export function buildDelivery(words, colors) {
  const ps = phrases(words, colors);
  if (!ps.length) return '';
  const parts = ps.map((p) => `"${p.text}": ${BY_ID[p.emotion].direction}`);
  return `Performance, in this order: ${parts.join('; then ')}. Unmarked words stay natural and conversational; transitions between emotions are smooth.`;
}

// Keep colours attached to the same words after the text is edited (LCS alignment on words).
export function remapColors(before, after, colors) {
  const a = before.map((w) => bare(w.text));
  const b = after.map((w) => bare(w.text));
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = {};
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      if (colors[i]) out[j] = colors[i];
      i += 1; j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i += 1;
    else j += 1;
  }
  return out;
}
