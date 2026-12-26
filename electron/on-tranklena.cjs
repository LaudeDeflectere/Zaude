// Zaude can run on the graphics computer (tranklena) itself. Then its tools are started directly instead of over SSH.
'use strict';
const fs = require('node:fs');
const AI = 'E:\\AI-Workspace';
const VOICE_PYTHON = `${AI}\\zaude-voice\\.venv\\Scripts\\python.exe`;
const VOICE_SCRIPT = `${AI}\\zaude-voice\\voice_convert.py`;
const BROKER = `${AI}\\SHARED\\RESOURCE_BROKER`;
const here = (exists = fs.existsSync, platform = process.platform) => platform === 'win32' && exists(VOICE_SCRIPT) && exists(BROKER);
module.exports = { here, VOICE_PYTHON, VOICE_SCRIPT, BROKER };
