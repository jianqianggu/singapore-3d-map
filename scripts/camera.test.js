import { test } from "node:test";
import assert from "node:assert/strict";
import { framePadding, frameZoom, RouteCamera } from "../src/camera.js";

const phone = { width: 390, height: 844, sheet: { width: 390, top: 338 }, toolbar: { bottom: 54 } };
const desktop = { width: 1360, height: 800, sheet: { width: 400, height: 620, right: 416 }, toolbar: { bottom: 60 } };
const landscape = { width: 844, height: 390, sheet: { width: 365, height: 358, right: 381 }, toolbar: { bottom: 60 } };

test("Singapore fits above the mobile sheet, including the north and south coasts", () => {
  const { width, height, toolbar, sheet } = phone;
  const pad = framePadding(width, height, sheet, toolbar);
  const w = width - pad.left - pad.right;
  const h = height - pad.top - pad.bottom;
  const zoom = frameZoom(0.45 / 360, 0.258 / 360, w, h, height * 1.5, 0, 0);
  const scale = 512 * 2 ** zoom;
  const cy = pad.top + h / 2;
  const radius = (0.258 / 360) * scale / 2;
  assert.ok(cy + radius < sheet.top && cy - radius > toolbar.bottom);
  assert.ok(zoom > 8.5 && zoom < 9.5);
  assert.equal(frameZoom(0, 0, w, h, height * 1.5, 0, 0), 16.5);
});

test("projected route corners stay clear of controls throughout a pitched orbit", () => {
  for (const { width, height, toolbar, sheet } of [phone, desktop, landscape]) {
    const pad = framePadding(width, height, sheet, toolbar);
    const w = width - pad.left - pad.right;
    const h = height - pad.top - pad.bottom;
    assert.ok(pad.top > toolbar.bottom);
    if (sheet.right) assert.ok(pad.left > sheet.right);
    const focal = height * 1.5;
    const pitch = 34 * Math.PI / 180;
    for (const [dx, dy] of [[0.001, 0], [0, 0.00068], [0.0012, 0.00045], [0.00002, 0.00001]]) {
      const scale = 512 * 2 ** frameZoom(dx, dy, w, h, focal, 34, 10);
      for (let degrees = -10; degrees <= 10; degrees++) {
        const a = degrees * Math.PI / 180;
        for (const x of [-dx / 2, dx / 2]) {
          for (const y of [-dy / 2, dy / 2]) {
            const u = scale * (x * Math.cos(a) + y * Math.sin(a));
            const v = scale * (y * Math.cos(a) - x * Math.sin(a));
            const depth = 1 - v * Math.sin(pitch) / focal;
            assert.ok(Math.abs(u / depth) <= w / 2 + 1e-6);
            assert.ok(Math.abs(v * Math.cos(pitch) / depth) <= h / 2 + 1e-6);
          }
        }
      }
    }
  }
});

test("pausing cancels the next leg and prevents a late route from stealing the view", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const camera = Object.create(RouteCamera.prototype);
  const pending = new Set();
  const moves = [];
  const oldDocument = globalThis.document;
  globalThis.document = { hidden: false };
  t.after(() => {
    if (oldDocument === undefined) delete globalThis.document;
    else globalThis.document = oldDocument;
  });
  camera.map = {
    once: (_, handler) => pending.add(handler),
    off: (_, handler) => pending.delete(handler),
    stop() {
      for (const handler of pending) {
        pending.delete(handler);
        handler();
      }
    },
    getBearing: () => 10,
    easeTo: (opts) => moves.push(opts),
  };
  camera.motion = { matches: false };
  camera.toggle = { setAttribute() {} };
  camera.playing = true;
  camera.move({ bearing: 10 });
  camera.map.stop();
  t.mock.timers.tick(600);
  assert.equal(moves[1].bearing, -10);
  camera.pause();
  assert.equal(pending.size, 0);
  t.mock.timers.tick(20000);
  assert.equal(moves.length, 2);
  camera.playing = true;
  camera.move({ bearing: 10 });
  camera.map.stop();
  camera.pause();
  camera.fitRoute([[103.82, 1.32], [103.95, 1.34]]);
  t.mock.timers.tick(20000);
  assert.equal(moves.length, 3);
  assert.equal(camera.playing, false);
});

test("picking another pin exits the automatic close-up but leaves manual views alone", () => {
  const camera = Object.create(RouteCamera.prototype);
  let overview = false;
  camera.frame = (_, opts) => { overview = opts.overview; };
  camera.toggle = { setAttribute() {} };
  camera.motion = { matches: false };
  camera.pins = [[103.82, 1.32]];
  camera.framed = true;
  camera.beginPick();
  assert.ok(overview);
  overview = false;
  camera.pause();
  camera.beginPick();
  assert.equal(overview, false);
});
