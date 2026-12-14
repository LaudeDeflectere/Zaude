import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as T from '../src/timeline.js';

const require = createRequire(import.meta.url);
const render = require('../electron/render.cjs');
const maskTool = require('../electron/mask.cjs');

test('buildCssMask returns none when unset and SVG data URI for rect/ellipse/invert', () => {
  assert.equal(T.hasShapeMask({ id: 'v1' }), false);
  assert.equal(T.buildCssMask({ id: 'v1' }), 'none');

  const rectMask = T.buildCssMask({
    id: 'v2',
    maskShape: 'rect',
    maskX: 10,
    maskY: -5,
    maskW: 50,
    maskH: 70,
    maskFeather: 6,
    maskInvert: false,
  });
  assert.equal(T.hasShapeMask({ maskShape: 'rect' }), true);
  assert.match(rectMask, /^url\("data:image\/svg\+xml;utf8,/);
  assert.match(decodeURIComponent(rectMask), /<rect /);
  assert.match(decodeURIComponent(rectMask), /feGaussianBlur/);

  const ellipseInv = T.buildCssMask({
    id: 'v2',
    maskShape: 'ellipse',
    maskFeather: 0,
    maskInvert: true,
  });
  const decoded = decodeURIComponent(ellipseInv);
  assert.match(decoded, /<ellipse /);
  assert.match(decoded, /fill="black"/);
  assert.match(decoded, /<rect x="0" y="0" width="100" height="100" fill="white"\/>/);
});

test('resetMask clears shape, invert, and restores default mask dimensions', () => {
  const clips = [{
    id: 'v2-001',
    maskShape: 'ellipse',
    maskInvert: true,
    maskX: 25,
    maskY: -15,
    maskW: 30,
    maskH: 40,
    maskFeather: 20,
  }];
  const next = T.resetMask(clips, 'v2-001');
  assert.equal(next[0].maskShape, 'none');
  assert.equal(next[0].maskInvert, false);
  assert.equal(next[0].maskX, 0);
  assert.equal(next[0].maskY, 0);
  assert.equal(next[0].maskW, 60);
  assert.equal(next[0].maskH, 80);
  assert.equal(next[0].maskFeather, 4);
});

test('render.maskFilter and buildRenderArgs emit RGBA alpha-multiplying geq mask for V2 overlays', () => {
  assert.equal(render.maskFilter({ maskShape: 'none' }), null);
  const fEllipse = render.maskFilter({ maskShape: 'ellipse', maskX: 10, maskY: 0, maskW: 50, maskH: 60, maskFeather: 5, maskInvert: false });
  assert.match(fEllipse, /^format=rgba,geq=.*alpha\(X,Y\)\*clip/);
  assert.match(fEllipse, /hypot\(/);

  const fRectInv = render.maskFilter({ maskShape: 'rect', maskInvert: true });
  assert.match(fRectInv, /max\(abs\(/);
  assert.match(fRectInv, /\(1-clip/);

  const built = render.buildRenderArgs({
    clips: [
      { id: 'v1-001', track: 'V1', kind: 'video', path: '/tmp/bg.mp4', start: 0, dur: 5, srcIn: 0, srcDur: 5, hasAudio: false, muted: true },
      { id: 'v2-001', track: 'V2', kind: 'video', path: '/tmp/sb.webm', start: 0, dur: 5, srcIn: 0, srcDur: 5, hasAudio: false, muted: true, maskShape: 'ellipse', posX: 12, posY: -4, scale: 90 },
    ],
    resolution: '1440 × 1920',
    output: '/tmp/out.mp4',
  });
  assert.ok(!built.error, built.error);
  const fcIdx = built.args.indexOf('-filter_complex');
  assert.ok(fcIdx >= 0);
  const graph = built.args[fcIdx + 1];
  assert.ok(built.args.includes('libvpx-vp9'), 'VP9 alpha decoder should be used for .webm');
  assert.match(graph, /geq=.*alpha\(X,Y\)/, 'Shape mask should multiply existing alpha channel');
  assert.match(graph, /overlay=x=\(W-w\)\/2\+\(173\):y=\(H-h\)\/2\+\(-77\)/, 'Transform posX/posY should be preserved');
});

test('mask.buildMaskCommand sanitizes model and clamps feather/erode', () => {
  assert.equal(maskTool.sanitizeModel('bria-rmbg'), 'bria-rmbg');
  assert.equal(maskTool.sanitizeModel('invalid-model'), 'birefnet-general');
  const built = maskTool.buildMaskCommand({
    pythonPath: '/usr/bin/python3',
    inputPath: '/tmp/in.mp4',
    outputPath: '/tmp/out.webm',
    model: 'birefnet-general-lite',
    feather: 99,
    erode: -99,
  });
  assert.equal(built.cmd, '/usr/bin/python3');
  assert.ok(built.args.includes('birefnet-general-lite'));
  assert.equal(built.args[built.args.indexOf('--feather') + 1], '20');
  assert.equal(built.args[built.args.indexOf('--erode') + 1], '-10');
});
