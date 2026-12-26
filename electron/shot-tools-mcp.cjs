// The shot tools of the Claude circle as MCP tools. The work itself is done in the window (src/shot-tools.js).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const shot = { type: 'string', description: 'Shot id or name from zaude_shots, or the second of the film at which it is shown' };
const replace = { type: 'array', description: 'Changes inside the prompt: exact old words and new words', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] } };
const tool = (name, description, properties = {}, required = []) => ({ name, description, inputSchema: { type: 'object', properties, required } });
const TOOLS = [
  tool('zaude_shots', 'Shots of a part of the film with their lines. Times in seconds; without "to" one minute is listed.', { from: { type: 'number' }, to: { type: 'number' } }),
  tool('zaude_look', 'Shows pictures of a shot (spread over its length) or of one moment.', { shot, time: { type: 'number', description: 'One moment of the film in seconds' }, pictures: { type: 'number', description: '1 to 6, normally 3' } }),
  tool('zaude_shot_recipe', 'The complete prompt a shot was made with.', { shot }, ['shot']),
  tool('zaude_redo_shot', 'Makes a shot again with changed words, length or seed. The old picture is kept. Works in the background.', { shot, replace, prompt: { type: 'string', description: 'A complete new prompt; normally use replace' }, seconds: { type: 'number', description: 'New length, 1 to 10' }, seed: { type: 'number' } }, ['shot']),
  tool('zaude_new_shot', 'Makes a new shot and puts it behind another one. It uses the pictures and voices of the shot in "like".', { after: shot, like: shot, prompt: { type: 'string' }, replace, seconds: { type: 'number' } }, ['after']),
  tool('zaude_swap_shot', 'Changes between the new and the old picture of a shot.', { shot }, ['shot']),
  tool('zaude_better_shot', 'Improves the picture of a shot; cuts stay. sharper = fast, same drawing; finer = drawn again with more detail; h3image = every drawing made new by H3 Image, sharpest, 5 to 20 minutes, only for shots the user names.', { shot, way: { type: 'string', enum: ['sharper', 'finer', 'h3image'] } }, ['shot']),
  tool('zaude_move_lips', 'The mouth of the speaking person follows the newly recorded voice; the rest of the picture stays. Look at the shot first (6 pictures) and give a frame around mouth and chin that is large enough for all head movements.', { shot, x: { type: 'number', description: 'left edge, 0 to 1 of the picture width' }, y: { type: 'number', description: 'top edge, 0 to 1 of the height' }, w: { type: 'number', description: 'width, 0 to 1' }, h: { type: 'number', description: 'height, 0 to 1' } }, ['shot', 'x', 'y', 'w', 'h']),
  tool('zaude_cut', 'Shortens a shot and closes the gap. begin/end = seconds to take away; tighten = cut the waiting time around the words.', { shot, begin: { type: 'number' }, end: { type: 'number' }, tighten: { type: 'boolean' } }, ['shot']),
  tool('zaude_set_line', 'Changes a spoken line: words, speaker, thought or spoken, begin and end in seconds of the film.', { line: { type: 'string', description: 'Line id from zaude_shots' }, text: { type: 'string' }, speaker: { type: 'string' }, inner: { type: 'boolean' }, begin: { type: 'number' }, end: { type: 'number' } }, ['line']),
  tool('zaude_undo', 'Undoes the last edit.'),
  tool('zaude_project_notes', 'The memory of the project: style, places, seats, decisions of the user. read, or add one short line.', { action: { type: 'string', enum: ['read', 'add'] }, text: { type: 'string' } }, ['action']),
];

function notes(folder, { action, text }) {
  const file = path.join(folder, 'zaude-notes.md');
  if (action === 'add') {
    const line = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 600); if (!line) return { ok: false, error: 'There is no text.' };
    fs.appendFileSync(file, `${fs.existsSync(file) ? '' : '# Notes of this project\n'}- ${line}\n`); return { ok: true, summary: 'Noted' };
  }
  return { ok: true, notes: fs.existsSync(file) ? fs.readFileSync(file, 'utf8').slice(0, 30000) : 'There are no notes yet.' };
}

async function call(name, args, bridge) {
  if (name !== 'zaude_project_notes') return bridge('POST', '/api/tool', { tool: name, args });
  const where = await bridge('POST', '/api/tool', { tool: 'zaude_project_folder', args: {} });
  return where.ok ? notes(where.folder, args) : where;
}

// Pictures go to the AI as pictures, small enough to be quick.
function content(res) {
  const text = { type: 'text', text: JSON.stringify(res, null, 1) }; if (!res || !Array.isArray(res.pictures)) return [text];
  const small = (file) => spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', "scale='min(960,iw)':-2", '-frames:v', '1', '-q:v', '4', '-f', 'mjpeg', '-'], { maxBuffer: 2e7, windowsHide: true, timeout: 15000 }).stdout;
  return [text, ...res.pictures.flatMap((p) => { const b = small(p.path); return b && b.length ? [{ type: 'image', data: b.toString('base64'), mimeType: 'image/jpeg' }] : []; })];
}

module.exports = { TOOLS, call, content, notes };
