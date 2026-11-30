// Unit test of the character pixelator: `node --test crates/intelligence/pixelator/` (from
// life-manager/backend). Draws small synthetic "AI images" (a figure on the magenta chroma-key) with
// the codixel core and checks the sheet / portrait sizes, the anchor, transparency and the palette.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { DEFAULT_LAYOUT, P, ROWS, handle } from './pixelate.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MAGENTA = P.rgb(255, 0, 255);

/** A w×h image: magenta background, a two-tone figure (head + body + legs) of `fig` height. */
function figure(w, h, { fig = 0.7, wide = 0.3, lie = false } = {}) {
  const buf = new P.Buf(w, h);
  buf.px.fill(MAGENTA);
  const skin = P.rgb(230, 190, 150);
  const armour = P.rgb(60, 90, 160);
  const dark = P.rgb(20, 20, 30);
  const fh = Math.round(h * fig);
  const fw = Math.round(w * wide);
  const x0 = Math.round((w - (lie ? fh : fw)) / 2);
  const y0 = h - Math.round(h * 0.08) - (lie ? fw : fh);
  for (let j = 0; j < (lie ? fw : fh); j += 1) {
    for (let i = 0; i < (lie ? fh : fw); i += 1) {
      const along = lie ? i : j;
      const across = lie ? j : i;
      const edge = across === 0 || across === (lie ? fw : fw) - 1 || along === 0 || along === fh - 1;
      const c = edge ? dark : along < fh * 0.3 ? skin : armour;
      buf.px[(y0 + j) * w + x0 + i] = c;
    }
  }
  return P.png(buf).toString('base64');
}

const decode = (b64) => P.unpng(Buffer.from(b64, 'base64'));

test('a character sheet and portrait come out at the guild sizes', () => {
  const reply = handle({
    op: 'character',
    params: { colors: 8, outline: true, tolerance: 48, erode: 0 },
    reference: figure(256, 256),
    poses: { walk_se: figure(256, 256, { wide: 0.38 }), sleep: figure(256, 256, { lie: true }) },
  });
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(reply.poses_used, ['walk_se', 'sleep']);
  assert.deepEqual(reply.pose_errors, {});
  assert.equal(reply.portrait_from, 'reference');
  assert.ok(reply.palette.length <= 8);

  const sheet = decode(reply.sheet);
  assert.equal(sheet.w, 288);
  assert.equal(sheet.h, 384);
  const portrait = decode(reply.portrait);
  assert.equal(portrait.w, 96);
  assert.equal(portrait.h, 96);

  // Transparent background (the corners), opaque figure.
  assert.equal(sheet.px[0] >>> 24, 0);
  assert.equal(portrait.px[0] >>> 24, 0);
  assert.ok(P.bounds(portrait), 'the portrait has a figure');
  // No magenta left.
  for (const c of sheet.px) assert.notEqual(c, MAGENTA);

  // Every used frame stands on the anchor; unused cells stay empty.
  const bottom = DEFAULT_LAYOUT.anchor.y + DEFAULT_LAYOUT.foot_drop;
  ROWS.forEach(([name, count], row) => {
    for (let col = 0; col < 6; col += 1) {
      const b = P.bounds(P.crop(sheet, col * 48, row * 48, 48, 48));
      if (col >= count) {
        assert.equal(b, null, `${name} col ${col} must be empty`);
        continue;
      }
      assert.ok(b, `${name} col ${col} has a figure`);
      assert.ok(b.y + b.h - 1 <= bottom + 1, `${name} col ${col} bottom ${b.y + b.h - 1}`);
      assert.ok(b.y >= 0 && b.x >= 0 && b.x + b.w <= 48);
    }
  });
  // The idle frame's feet are on the anchor row, centred.
  const idle = P.bounds(P.crop(sheet, 0, 0, 48, 48));
  assert.equal(idle.y + idle.h - 1, bottom);
  assert.ok(Math.abs(idle.x + idle.w / 2 - DEFAULT_LAYOUT.anchor.x) <= 1);
  assert.ok(idle.h <= DEFAULT_LAYOUT.fit.h);
  // The walk bobs: frame 1 is one pixel lower than frame 0.
  const w0 = P.bounds(P.crop(sheet, 0, 48, 48, 48));
  const w1 = P.bounds(P.crop(sheet, 48, 48, 48, 48));
  assert.equal(w1.y, w0.y + 1);
});

test('a portrait image is used when given; bad poses are reported, not fatal', () => {
  const reply = handle({
    op: 'character',
    params: {},
    reference: figure(200, 300),
    portrait: figure(300, 300, { fig: 0.9, wide: 0.6 }),
    poses: { kneel: Buffer.from('not a png').toString('base64') },
  });
  assert.equal(reply.ok, true, reply.error);
  assert.equal(reply.portrait_from, 'portrait');
  assert.deepEqual(reply.poses_used, []);
  assert.match(reply.pose_errors.kneel, /kneel: not a PNG/);
  assert.equal(reply.params.colors, 16);
});

test('an empty reference fails with the step named', () => {
  const blank = new P.Buf(64, 64);
  blank.px.fill(MAGENTA);
  const reply = handle({ op: 'character', reference: P.png(blank).toString('base64') });
  assert.equal(reply.ok, false);
  assert.equal(reply.failed, 'reference');
  assert.match(reply.error, /nothing is left/);
});

test('the script speaks JSON over stdin / stdout', () => {
  const run = (input) => spawnSync(process.execPath, [path.join(here, 'pixelate.mjs')], { input, encoding: 'utf8' });
  const ping = run(JSON.stringify({ op: 'ping' }));
  assert.equal(ping.status, 0, ping.stderr);
  assert.equal(JSON.parse(ping.stdout).ok, true);
  const blank = JSON.parse(run(JSON.stringify({ op: 'blank', width: 288, height: 384 })).stdout);
  const img = decode(blank.png);
  assert.equal(img.w, 288);
  assert.equal(img.h, 384);
  assert.ok(img.px.every((c) => c === 0));
  assert.equal(JSON.parse(run('{oops').stdout).ok, false);
  assert.match(JSON.parse(run(JSON.stringify({ op: 'nope' })).stdout).error, /unknown op/);
});
