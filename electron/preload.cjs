// Exposes a small, fixed API to the editor page. The page cannot reach Node or the file system directly.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('zaudeRemote', {
  list: () => ipcRenderer.invoke('remote:list'),
  add: (input) => ipcRenderer.invoke('remote:add', input),
  remove: (id) => ipcRenderer.invoke('remote:remove', id),
  analyze: (id) => ipcRenderer.invoke('remote:analyze', id),
});

contextBridge.exposeInMainWorld('zaudeProject', {
  pickFolder: () => ipcRenderer.invoke('project:pickFolder'),
  newProject: () => ipcRenderer.invoke('project:new'),
  // Absolute path of a File from a drag-and-drop (File.path was removed in Electron 32).
  pathForFile: (file) => { try { return webUtils.getPathForFile(file) || ''; } catch { return ''; } },
  importPaths: (paths) => ipcRenderer.invoke('project:importPaths', paths),
  probe: (filePath) => ipcRenderer.invoke('project:probe', filePath),
  scan: (folder) => ipcRenderer.invoke('project:scan', folder),
  load: (folder) => ipcRenderer.invoke('project:load', folder),
  save: (folder, data) => ipcRenderer.invoke('project:save', folder, data),
  exportProjectScript: (data) => ipcRenderer.invoke('project:exportScript', data),
  waveform: (filePath) => ipcRenderer.invoke('project:waveform', filePath),
  detectBeats: (filePath, opts) => ipcRenderer.invoke('project:detectBeats', filePath, opts),
  saveZd: (input) => ipcRenderer.invoke('project:saveZd', input),
  openZd: (filePath) => ipcRenderer.invoke('project:openZd', filePath),
  onZdProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('zd:progress', listener);
    return () => ipcRenderer.removeListener('zd:progress', listener);
  },
});

contextBridge.exposeInMainWorld('zaudeChoreo', {
  build: (input) => ipcRenderer.invoke('choreo:build', input),
  onProgress: (callback) => {
    const listener = (_event, p) => callback(p);
    ipcRenderer.on('choreo:progress', listener);
    return () => ipcRenderer.removeListener('choreo:progress', listener);
  },
});

contextBridge.exposeInMainWorld('zaudeDub', {
  saveTake: (input) => ipcRenderer.invoke('dub:saveTake', input),
  convert: (input) => ipcRenderer.invoke('dub:convert', input),
  warm: () => ipcRenderer.invoke('dub:warm'),
  voices: (cast) => ipcRenderer.invoke('dub:voices', cast),
  importVoice: (input) => ipcRenderer.invoke('dub:importVoice', input),
  importCharacters: (input) => ipcRenderer.invoke('dub:importCharacters', input),
  listen: () => ipcRenderer.invoke('dub:listen'),
  transcribe: (input) => ipcRenderer.invoke('dub:transcribe', input),
});

contextBridge.exposeInMainWorld('zaudeRender', {
  start: (input) => ipcRenderer.invoke('render:start', input),
  onProgress: (callback) => {
    const listener = (_event, p) => callback(p);
    ipcRenderer.on('render:progress', listener);
    return () => ipcRenderer.removeListener('render:progress', listener);
  },
});

contextBridge.exposeInMainWorld('zaudeMask', {
  info: () => ipcRenderer.invoke('mask:info'),
  cutout: (input) => ipcRenderer.invoke('mask:cutout', input),
  onProgress: (callback) => {
    const listener = (_event, p) => callback(p);
    ipcRenderer.on('mask:progress', listener);
    return () => ipcRenderer.removeListener('mask:progress', listener);
  },
});

contextBridge.exposeInMainWorld('zaudeKrea2', {
  info: () => ipcRenderer.invoke('krea2:info'),
  doctor: () => ipcRenderer.invoke('krea2:doctor'),
  status: () => ipcRenderer.invoke('krea2:status'),
  enhance: (input) => ipcRenderer.invoke('krea2:enhance', input),
  history: (n) => ipcRenderer.invoke('krea2:history', n),
  pickImage: () => ipcRenderer.invoke('krea2:pickImage'),
  generate: (input) => ipcRenderer.invoke('krea2:generate', input),
  cancel: () => ipcRenderer.invoke('krea2:cancel'),
  onProgress: (callback) => {
    const listener = (_event, p) => callback(p);
    ipcRenderer.on('krea2:progress', listener);
    return () => ipcRenderer.removeListener('krea2:progress', listener);
  },
});

contextBridge.exposeInMainWorld('zaudeUpdate', {
  status: () => ipcRenderer.invoke('update:status'),
  check: () => ipcRenderer.invoke('update:check'),
  install: () => ipcRenderer.invoke('update:install'),
  openReleasePage: () => ipcRenderer.invoke('update:openReleasePage'),
  onStatus: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('update:status', listener);
    return () => ipcRenderer.removeListener('update:status', listener);
  },
});

contextBridge.exposeInMainWorld('zaudeAI', {
  getSettings: () => ipcRenderer.invoke('ai:settings:get'),
  setSettings: (input) => ipcRenderer.invoke('ai:settings:set', input),
  startTextToVideo: (input) => ipcRenderer.invoke('ai:textToVideo:start', input),
  recipeRead: (file) => ipcRenderer.invoke('ai:recipe:read', file),
  finishShot: (input) => ipcRenderer.invoke('ai:finishShot', input),
  recipeRun: (input) => ipcRenderer.invoke('ai:recipe:run', input),
  cancelTextToVideo: (id) => ipcRenderer.invoke('ai:textToVideo:cancel', id),
  mannimmateOptions: (dir) => ipcRenderer.invoke('ai:mannimmate:options', dir),
  localInfo: () => ipcRenderer.invoke('ai:local:info'),
  mannimmateDoctor: (dir) => ipcRenderer.invoke('ai:mannimmate:doctor', dir),
  tranklenaCheck: () => ipcRenderer.invoke('ai:tranklena:check'),
  mannimmateStart: (input) => ipcRenderer.invoke('ai:mannimmate:start', input),
  upscaleClips: (input) => ipcRenderer.invoke('ai:upscaleClips', input),
  upscaleCapabilities: () => ipcRenderer.invoke('ai:upscaleCapabilities'),
  denoCapabilities: () => ipcRenderer.invoke('ai:denoCapabilities'),
  denoInspectTake: (filePath) => ipcRenderer.invoke('ai:denoInspectTake', filePath),
  denoUpscaleTake: (input) => ipcRenderer.invoke('ai:denoUpscaleTake', input),
  mannimmatePickFile: (kind) => ipcRenderer.invoke('ai:mannimmate:pickFile', kind),
  pickScript: () => ipcRenderer.invoke('ai:pickScript'),
  previewAdaptiveStory: (story) => ipcRenderer.invoke('ai:previewAdaptiveStory', story),
  parseScript: (rawText) => ipcRenderer.invoke('ai:parseScript', rawText),
  buildMultiShotPrompt: (input) => ipcRenderer.invoke('ai:script:buildAgentPrompt', input),
  saveSetSnapshot: (input) => ipcRenderer.invoke('ai:saveSetSnapshot', input),
  renderLightingReference: (input) => ipcRenderer.invoke('ai:renderLightingReference', input),
  listCoverageAngles: () => ipcRenderer.invoke('ai:listCoverageAngles'),
  buildLocationRefMod: (input) => ipcRenderer.invoke('ai:buildLocationRefMod', input),
  pickAudioFile: () => ipcRenderer.invoke('ai:pickAudioFile'),
  lipSyncClip: (input) => ipcRenderer.invoke('ai:lipSyncClip', input),
  generateVoiceAudio: (input) => ipcRenderer.invoke('ai:audio:generateVoice', input),
  estimateVoiceCadence: (text) => ipcRenderer.invoke('ai:audio:estimateCadence', text),
  qwenCast: () => ipcRenderer.invoke('voice:qwenCast'),
  qwenSpeak: (input) => ipcRenderer.invoke('voice:qwenSpeak', input),
  voiceChangeAudio: (input) => ipcRenderer.invoke('ai:audio:voiceChange', input),
  saveAudioRecording: (input) => ipcRenderer.invoke('ai:audio:saveRecording', input),
  saveMicRecording: (input) => ipcRenderer.invoke('ai:audio:saveRecording', input),
  analyzeVideoMotion: (input) => ipcRenderer.invoke('ai:recast:analyze', input),
  buildRecastRequest: (input) => ipcRenderer.invoke('ai:recast:build', input),
  extractFrame: (input) => ipcRenderer.invoke('ai:extractFrame', input),
  trimSeedClip: (input) => ipcRenderer.invoke('ai:trimSeedClip', input),
  clipLatent: (filePath) => ipcRenderer.invoke('ai:clipLatent', filePath),
  refmodsList: (dir) => ipcRenderer.invoke('ai:refmods:list', dir),
  refmodsAdd: (input) => ipcRenderer.invoke('ai:refmods:add', input),
  refmodsSetCategory: (input) => ipcRenderer.invoke('ai:refmods:setCategory', input),
  refmodsSetFolder: (input) => ipcRenderer.invoke('ai:refmods:setFolder', input),
  showcaseLoad: () => ipcRenderer.invoke('ai:showcase:load'),
  showcaseRender: (input) => ipcRenderer.invoke('ai:showcase:render', input),
  stylizeMakeCharSheet: (input) => ipcRenderer.invoke('ai:stylize:makeCharSheet', input),
  memoryList: () => ipcRenderer.invoke('ai:memory:list'),
  memoryToggleRule: (input) => ipcRenderer.invoke('ai:memory:toggleRule', input),
  memoryDeleteRule: (input) => ipcRenderer.invoke('ai:memory:deleteRule', input),
  memoryVoteAgent: (input) => ipcRenderer.invoke('ai:memory:voteAgent', input),
  memorySetAgentDisabled: (input) => ipcRenderer.invoke('ai:memory:setAgentDisabled', input),
  memoryRemake: (input) => ipcRenderer.invoke('ai:memory:remake', input),
  testingLoadSalabin: () => ipcRenderer.invoke('ai:testing:loadSalabin'),
  testingRun: (input) => ipcRenderer.invoke('ai:testing:run', input),
  testingCancel: () => ipcRenderer.invoke('ai:testing:cancel'),
  onTestingEvent: (cb) => {
    const fn = (_e, ev) => cb(ev);
    ipcRenderer.on('ai:testing:event', fn);
    return () => ipcRenderer.removeListener('ai:testing:event', fn);
  },
  refmodsDelete: (input) => ipcRenderer.invoke('ai:refmods:delete', input),
  refmodsPickFiles: (kind) => ipcRenderer.invoke('ai:refmods:pickFiles', kind),
  refmodsBuild: (input) => ipcRenderer.invoke('ai:refmods:build', input),
  refmodsBatchPickFolder: () => ipcRenderer.invoke('ai:refmods:batchPickFolder'),
  refmodsBatchScan: (input) => ipcRenderer.invoke('ai:refmods:batchScan', input),
  refmodsBatchPrepare: (input) => ipcRenderer.invoke('ai:refmods:batchPrepare', input),
  refmodsBatchLaunchAgent: (input) => ipcRenderer.invoke('ai:refmods:batchLaunchAgent', input),
  refmodsBatchBuildRefmods: (input) => ipcRenderer.invoke('ai:refmods:batchBuildRefmods', input),
  onRefmodBatchProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('ai:refmodBatchProgress', listener);
    return () => ipcRenderer.removeListener('ai:refmodBatchProgress', listener);
  },
  refmodsGeneratePreview: (input) => ipcRenderer.invoke('ai:refmods:generatePreview', input),
  refmodsGenerateMissing: (input) => ipcRenderer.invoke('ai:refmods:generateMissing', input),
  refmodsCancelQueue: () => ipcRenderer.invoke('ai:refmods:cancelQueue'),
  onRefmodProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('ai:refmodProgress', listener);
    return () => ipcRenderer.removeListener('ai:refmodProgress', listener);
  },
  reveal: (filePath) => ipcRenderer.invoke('ai:reveal', filePath),
  mediaUrl: (filePath) => ipcRenderer.invoke('ai:mediaUrl', filePath),
  onJob: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('ai:job', listener);
    return () => ipcRenderer.removeListener('ai:job', listener);
  },
});

contextBridge.exposeInMainWorld('zaudeAdvisor', {
  analyze: (opts) => ipcRenderer.invoke('advisor:analyze', opts),
  research: (opts) => ipcRenderer.invoke('advisor:research', opts),
  cancelResearch: () => ipcRenderer.invoke('advisor:cancelResearch'),
  install: (opts) => ipcRenderer.invoke('advisor:install', opts),
  cancelInstall: () => ipcRenderer.invoke('advisor:cancelInstall'),
  onEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('advisor:event', listener);
    return () => ipcRenderer.removeListener('advisor:event', listener);
  },
});

contextBridge.exposeInMainWorld('zaudeXva', {
  getSettings: () => ipcRenderer.invoke('xva:getSettings'),
  saveSettings: (patch) => ipcRenderer.invoke('xva:saveSettings', patch),
  pickInstallDir: () => ipcRenderer.invoke('xva:pickInstallDir'),
  testConnection: (serverUrl) => ipcRenderer.invoke('xva:testConnection', serverUrl),
  listCharacters: () => ipcRenderer.invoke('xva:listCharacters'),
  cloneFromMic: (input) => ipcRenderer.invoke('xva:cloneFromMic', input),
  createCustomVoice: (input) => ipcRenderer.invoke('xva:createCustomVoice', input),
  pickVoiceWav: () => ipcRenderer.invoke('xva:pickVoiceWav'),
  pickVoiceImage: () => ipcRenderer.invoke('xva:pickVoiceImage'),
  deleteClonedVoice: (id) => ipcRenderer.invoke('xva:deleteClonedVoice', id),
  convertAudio: (input) => ipcRenderer.invoke('xva:convertAudio', input),
});

contextBridge.exposeInMainWorld('zaudeAudio', {
  listRoomPresets: () => ipcRenderer.invoke('audio:listRoomPresets'),
  listVoiceSpace: () => ipcRenderer.invoke('audio:listVoiceSpace'),
  previewVoiceSpace: (input) => ipcRenderer.invoke('audio:previewVoiceSpace', input),
  voiceSpaceProxy: (input) => ipcRenderer.invoke('audio:voiceSpaceProxy', input),
  generateRoomToneBed: (input) => ipcRenderer.invoke('audio:generateRoomToneBed', input),
});

contextBridge.exposeInMainWorld('zaudeMusic', {
  download: (url) => ipcRenderer.invoke('music:download', url),
  search: (query) => ipcRenderer.invoke('music:search', query),
  checkSpotify: (input) => ipcRenderer.invoke('music:checkSpotify', input),
  pickLocalAudio: () => ipcRenderer.invoke('music:pickLocalAudio'),
  openExternal: (url) => ipcRenderer.invoke('music:openExternal', url),
  recognize: (videoPath, opts) => ipcRenderer.invoke('music:recognize', videoPath, opts),
  align: (videoPath, audioPath, opts) => ipcRenderer.invoke('music:align', videoPath, audioPath, opts),
});

contextBridge.exposeInMainWorld('zaudePrompt', {
  advance: (input) => ipcRenderer.invoke('prompt:advance', input),
  cancel: () => ipcRenderer.invoke('prompt:cancel'),
  listMasters: () => ipcRenderer.invoke('prompt:masters'),
  listLibrary: () => ipcRenderer.invoke('prompt:library'),
  listDb: () => ipcRenderer.invoke('prompt:db:list'),
  saveDb: (input) => ipcRenderer.invoke('prompt:db:save', input),
  rateDb: (input) => ipcRenderer.invoke('prompt:db:rate', input),
  removeDb: (id) => ipcRenderer.invoke('prompt:db:remove', id),
  onEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('prompt:event', listener);
    return () => ipcRenderer.removeListener('prompt:event', listener);
  },
});

contextBridge.exposeInMainWorld('zaudeComposition', {
  list: () => ipcRenderer.invoke('composition:list'),
  compose: (input) => ipcRenderer.invoke('composition:compose', input),
  plan: (input) => ipcRenderer.invoke('composition:plan', input),
  validate: (input) => ipcRenderer.invoke('composition:validate', input),
  remember: (input) => ipcRenderer.invoke('composition:remember', input),
});

contextBridge.exposeInMainWorld('zaudeModal', {
  status: () => ipcRenderer.invoke('modal:status'),
  usage: () => ipcRenderer.invoke('modal:usage'),
  stopAll: () => ipcRenderer.invoke('modal:stopAll'),
  saveConfig: (input) => ipcRenderer.invoke('modal:saveConfig', input),
  plan: (input) => ipcRenderer.invoke('modal:plan', input),
  estimate: (input) => ipcRenderer.invoke('modal:estimate', input),
  deploy: (input) => ipcRenderer.invoke('modal:deploy', input),
  onEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('modal:event', listener);
    return () => ipcRenderer.removeListener('modal:event', listener);
  },
});

contextBridge.exposeInMainWorld('zaudeTouchpad', {
  status: () => ipcRenderer.invoke('touchpad:status'),
  onRotate: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('touchpad:rotate', listener);
    return () => ipcRenderer.removeListener('touchpad:rotate', listener);
  },
});

contextBridge.exposeInMainWorld('zaudeAgent', {
  info: () => ipcRenderer.invoke('agent:info'),
  chat: (input) => ipcRenderer.invoke('agent:chat', input),
  cancel: () => ipcRenderer.invoke('agent:cancel'),
  listTips: () => ipcRenderer.invoke('tips:list'),
  addTip: (input) => ipcRenderer.invoke('tips:add', input),
  removeTip: (id) => ipcRenderer.invoke('tips:remove', id),
  onTipsUpdated: (callback) => {
    const listener = (_event, tips) => callback(tips);
    ipcRenderer.on('tips:updated', listener);
    return () => ipcRenderer.removeListener('tips:updated', listener);
  },
  onGetState: (handler) => {
    const listener = async (_event, { reqId }) => {
      try {
        ipcRenderer.send('bridge:reply', { reqId, result: await handler() });
      } catch (err) {
        ipcRenderer.send('bridge:reply', { reqId, result: { ok: false, error: err.message || String(err) } });
      }
    };
    ipcRenderer.on('bridge:getState', listener);
    return () => ipcRenderer.removeListener('bridge:getState', listener);
  },
  onExecTool: (handler) => {
    const listener = async (_event, { reqId, payload }) => {
      try {
        ipcRenderer.send('bridge:reply', { reqId, result: await handler(payload) });
      } catch (err) {
        ipcRenderer.send('bridge:reply', { reqId, result: { ok: false, error: err.message || String(err) } });
      }
    };
    ipcRenderer.on('bridge:execTool', listener);
    return () => ipcRenderer.removeListener('bridge:execTool', listener);
  },
});

contextBridge.exposeInMainWorld('zaudeCircle', {
  say: (input) => ipcRenderer.invoke('circle:say', input),
  stop: () => ipcRenderer.invoke('circle:stop'),
  forget: () => ipcRenderer.invoke('circle:forget'),
  onEvent: (callback) => { const listener = (_e, ev) => callback(ev); ipcRenderer.on('circle:event', listener); return () => ipcRenderer.removeListener('circle:event', listener); },
});

contextBridge.exposeInMainWorld('zaudeCombat', {
  getMemory: () => ipcRenderer.invoke('combat:memory:get'),
  saveSettings: (patch) => ipcRenderer.invoke('combat:memory:saveSettings', patch),
  upsertMove: (move) => ipcRenderer.invoke('combat:move:upsert', move),
  deleteMove: (moveId) => ipcRenderer.invoke('combat:move:delete', moveId),
  listAgents: () => ipcRenderer.invoke('combat:agents:list'),
  auditClip: (input) => ipcRenderer.invoke('combat:audit:run', input),
  discoverMove: (input) => ipcRenderer.invoke('combat:discover:run', input),
  pickVideo: () => ipcRenderer.invoke('combat:pickVideo'),
  onEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('combat:event', listener);
    return () => ipcRenderer.removeListener('combat:event', listener);
  },
});

contextBridge.exposeInMainWorld('zaudeWorker', {
  list: () => ipcRenderer.invoke('worker:list'),
  configGet: () => ipcRenderer.invoke('worker:config:get'),
  configUpdate: (input) => ipcRenderer.invoke('worker:config:update', input),
  configAdd: (input) => ipcRenderer.invoke('worker:config:add', input),
  configRemove: (input) => ipcRenderer.invoke('worker:config:remove', input),
  routingSet: (patch) => ipcRenderer.invoke('worker:routing:set', patch),
  test: (input) => ipcRenderer.invoke('worker:test', input),
  route: (input) => ipcRenderer.invoke('worker:route', input),
});

contextBridge.exposeInMainWorld('zaudeMultishot', {
  defaults: () => ipcRenderer.invoke('multishot:defaults'),
  pick: () => ipcRenderer.invoke('multishot:pick'),
  pickOutDir: (startDir) => ipcRenderer.invoke('multishot:pickOutDir', startDir),
  inspect: (filePath) => ipcRenderer.invoke('multishot:inspect', filePath),
  check: (input) => ipcRenderer.invoke('multishot:check', input),
  start: (input) => ipcRenderer.invoke('multishot:start', input),
  cancel: () => ipcRenderer.invoke('multishot:cancel'),
  status: () => ipcRenderer.invoke('multishot:status'),
  storyboardList: (input) => ipcRenderer.invoke('multishot:storyboardList', input),
  refmodLibrary: () => ipcRenderer.invoke('multishot:refmodLibrary'),
  resolveRefmod: (input) => ipcRenderer.invoke('multishot:resolveRefmod', input),
  pickRefMod: () => ipcRenderer.invoke('multishot:pickRefMod'),
  pickRefImage: () => ipcRenderer.invoke('multishot:pickRefImage'),
  pickRecastOut: (input) => ipcRenderer.invoke('multishot:pickRecastOut', input),
  recast: (input) => ipcRenderer.invoke('multishot:recast', input),
  reveal: (filePath) => ipcRenderer.invoke('multishot:reveal', filePath),
  open: (filePath) => ipcRenderer.invoke('multishot:open', filePath),
  onEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('multishot:event', listener);
    return () => ipcRenderer.removeListener('multishot:event', listener);
  },
});

// QA seam for automated UI checks (only when launched with ZAUDE_QA=1)
contextBridge.exposeInMainWorld('zaudeQA', { enabled: process.env.ZAUDE_QA === '1' });

contextBridge.exposeInMainWorld('zaudeReview', { read: args => ipcRenderer.invoke('episode:review', args) });
