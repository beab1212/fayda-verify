import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CaptureGate, type GateFrame, type GateSymbol, type SymbolStatus } from '../src/gate.js';
import type { Quad, Rect } from '../src/types.js';

const VISIBLE: Rect = { x: 0, y: 0, width: 1920, height: 1080 };

/** An axis-aligned QR of side `size` with its top-left corner at (x, y). */
function quad(x: number, y: number, size: number): Quad {
  return [
    { x, y },
    { x: x + size, y },
    { x: x + size, y: y + size },
    { x, y: y + size },
  ];
}

function sym(status: SymbolStatus, q: Quad = quad(700, 300, 400), key: string | null = 'card-a'): GateSymbol {
  return { quad: q, status, key: status === 'unreadable' ? null : key };
}

function frame(t: number, symbols: GateSymbol[], luma: number | null = 120, visible: Rect = VISIBLE): GateFrame {
  return { t, visible, symbols, luma };
}

/** Feeds frames 100 ms apart and returns every output. */
function run(gate: CaptureGate, frames: GateSymbol[][], start = 0): ReturnType<CaptureGate['push']>[] {
  return frames.map((symbols, i) => gate.push(frame(start + i * 100, symbols)));
}

test('never captures without a QR code, however long it waits', () => {
  const gate = new CaptureGate();
  for (let t = 0; t <= 60_000; t += 100) {
    const out = gate.push(frame(t, []));
    assert.equal(out.capture, false);
    assert.equal(out.progress, 0);
    assert.equal(out.target, null);
  }
});

test('never captures a QR code that was located but not decoded', () => {
  const gate = new CaptureGate();
  for (const out of run(gate, Array.from({ length: 100 }, () => [sym('unreadable')]))) {
    assert.equal(out.capture, false);
    assert.equal(out.progress, 0);
  }
});

test('never captures a decoded QR code that is not a Fayda credential', () => {
  const gate = new CaptureGate();
  for (const out of run(gate, Array.from({ length: 100 }, () => [sym('foreign')]))) {
    assert.equal(out.capture, false);
    assert.equal(out.hint, 'not-fayda');
  }
});

test('never captures a rejected credential, nor one whose check is still pending', () => {
  for (const status of ['rejected', 'pending'] as const) {
    const gate = new CaptureGate();
    for (const out of run(gate, Array.from({ length: 100 }, () => [sym(status)]))) assert.equal(out.capture, false, status);
  }
  assert.equal(new CaptureGate().push(frame(0, [sym('rejected')])).hint, 'signature-invalid');
  assert.equal(new CaptureGate().push(frame(0, [sym('pending')])).hint, 'reading');
});

test('captures an accepted, still QR code once both the hold time and the frame count are met', () => {
  const gate = new CaptureGate({ holdMs: 600, minGoodFrames: 3 });
  const outs = run(gate, Array.from({ length: 8 }, () => [sym('accepted')]));
  // Frames at 0, 100 ... 600 ms: the first frame at or past 600 ms captures.
  assert.deepEqual(outs.map((o) => o.capture), [false, false, false, false, false, false, true, true]);
  assert.equal(outs[0]!.hint, 'hold-steady');
  assert.equal(outs[6]!.hint, 'captured');
  assert.equal(outs[6]!.progress, 1);
  for (let i = 1; i < 6; i++) assert.ok(outs[i]!.progress >= outs[i - 1]!.progress, 'progress only grows while holding');
  assert.ok(outs[5]!.progress < 1);
});

test('a slow device still needs the minimum number of good frames', () => {
  const gate = new CaptureGate({ holdMs: 600, minGoodFrames: 3 });
  assert.equal(gate.push(frame(0, [sym('accepted')])).capture, false);
  assert.equal(gate.push(frame(900, [sym('accepted')])).capture, false, 'two frames are not enough, even after 900 ms');
  assert.equal(gate.push(frame(1800, [sym('accepted')])).capture, true);
});

test('movement restarts the countdown', () => {
  const gate = new CaptureGate({ holdMs: 600, minGoodFrames: 3 });
  const still = sym('accepted', quad(700, 300, 400));
  const moved = sym('accepted', quad(790, 300, 400)); // 90 px = 22% of its size; the limit is 10%
  const outs = run(gate, [[still], [still], [still], [still], [still], [moved], [moved], [moved], [moved], [moved], [moved], [moved]]);
  assert.equal(outs[5]!.progress < outs[4]!.progress, true, 'progress drops when the card moves');
  assert.deepEqual(
    outs.map((o) => o.capture),
    [false, false, false, false, false, false, false, false, false, false, false, true],
    'captures 600 ms after the movement, not 600 ms after the first sighting',
  );
});

test('small jitter does not restart the countdown', () => {
  const gate = new CaptureGate({ holdMs: 600, minGoodFrames: 3 });
  const outs = run(gate, Array.from({ length: 7 }, (_, i) => [sym('accepted', quad(700 + (i % 2) * 12, 300 - (i % 2) * 8, 400))]));
  assert.equal(outs[6]!.capture, true);
});

test('a different card restarts the countdown', () => {
  const gate = new CaptureGate({ holdMs: 600, minGoodFrames: 3 });
  const a = sym('accepted', quad(700, 300, 400), 'card-a');
  const b = sym('accepted', quad(700, 300, 400), 'card-b');
  const outs = run(gate, [[a], [a], [a], [a], [a], [b], [b], [b], [b], [b], [b], [b]]);
  assert.equal(outs.findIndex((o) => o.capture), 11);
  assert.equal(outs[11]!.target?.key, 'card-b');
});

test('one dropped frame costs a step, not the whole countdown', () => {
  const gate = new CaptureGate({ holdMs: 600, minGoodFrames: 3 });
  const ok = [sym('accepted')];
  const outs = run(gate, [ok, ok, ok, [], ok, ok, ok, ok]);
  assert.equal(outs[3]!.capture, false);
  assert.equal(outs[3]!.hint, 'searching');
  assert.equal(outs.findIndex((o) => o.capture), 6, 'still captures at 600 ms');
});

test('the capture frame itself must be a good one', () => {
  const gate = new CaptureGate({ holdMs: 300, minGoodFrames: 3 });
  const ok = [sym('accepted')];
  // The hold time passes during frames in which the QR code is not decodable: no capture on those.
  // The two dropouts also cost two of the three good frames, which must be earned back first.
  const outs = run(gate, [ok, ok, ok, [sym('unreadable')], [], ok]);
  assert.deepEqual(outs.map((o) => o.capture), [false, false, false, false, false, false]);
  assert.equal(gate.push(frame(600, [sym('accepted')])).capture, true);
});

test('a lost QR code decays to nothing', () => {
  const gate = new CaptureGate({ holdMs: 600, minGoodFrames: 3 });
  const ok = [sym('accepted')];
  const outs = run(gate, [ok, ok, ok, [], [], [], [], ok]);
  assert.equal(outs[6]!.progress, 0);
  assert.equal(outs[7]!.capture, false);
  assert.ok(outs[7]!.progress < 0.5, 'starts over');
});

test('the QR code must be inside what the user sees', () => {
  // A 1920x1080 frame shown in a portrait view: only the middle 608 px are visible.
  const visible: Rect = { x: 656, y: 0, width: 608, height: 1080 };
  const gate = new CaptureGate({ holdMs: 0, minGoodFrames: 1 });
  const outside = gate.push(frame(0, [sym('accepted', quad(300, 300, 400))], 120, visible));
  assert.equal(outside.capture, false);
  assert.equal(outside.hint, 'keep-in-frame');
  const cut = gate.push(frame(100, [sym('accepted', quad(900, 300, 400))], 120, visible));
  assert.equal(cut.capture, false, 'partly outside is outside');
  const inside = gate.push(frame(200, [sym('accepted', quad(700, 300, 400))], 120, visible));
  assert.equal(inside.capture, true);
});

test('a QR code that is too small asks the user to move closer', () => {
  const gate = new CaptureGate({ holdMs: 0, minGoodFrames: 1, minQrSize: 0.12 });
  const tiny = gate.push(frame(0, [sym('accepted', quad(900, 500, 100))])); // 100 / 1080 = 9%
  assert.equal(tiny.capture, false);
  assert.equal(tiny.hint, 'move-closer');
  assert.equal(gate.push(frame(100, [sym('accepted', quad(900, 500, 140))])).capture, true); // 13%
});

test('hints for an unreadable QR code depend on its size and position', () => {
  const gate = new CaptureGate();
  assert.equal(gate.push(frame(0, [sym('unreadable', quad(900, 400, 280))])).hint, 'move-closer', 'too few pixels to read');
  assert.equal(gate.push(frame(100, [sym('unreadable', quad(700, 300, 400))])).hint, 'hold-steady');
  assert.equal(gate.push(frame(200, [sym('unreadable', quad(1700, 300, 400))])).hint, 'keep-in-frame');
});

test('hints with nothing in view: searching, then which side, and too dark', () => {
  const gate = new CaptureGate({ showSideAfterMs: 4000 });
  assert.equal(gate.push(frame(0, [])).hint, 'searching');
  assert.equal(gate.push(frame(3900, [])).hint, 'searching');
  assert.equal(gate.push(frame(4000, [])).hint, 'show-qr-side');
  assert.equal(gate.push(frame(4100, [], 20)).hint, 'too-dark');
  assert.equal(gate.push(frame(4200, [], null)).hint, 'show-qr-side', 'unknown brightness is not darkness');
  // Seeing a QR code restarts the "which side" timer.
  assert.equal(gate.push(frame(5000, [sym('unreadable')])).hint, 'hold-steady');
  assert.equal(gate.push(frame(6000, [])).hint, 'searching');
  assert.equal(gate.push(frame(9000, [])).hint, 'show-qr-side');
});

test('with several QR codes in view, the capturable one wins', () => {
  const gate = new CaptureGate({ holdMs: 0, minGoodFrames: 1 });
  const out = gate.push(frame(0, [sym('foreign', quad(100, 100, 600), 'url'), sym('accepted', quad(900, 300, 300), 'card-a'), sym('unreadable', quad(1400, 600, 200))]));
  assert.equal(out.target?.key, 'card-a');
  assert.equal(out.capture, true);
});

test('reset forgets the countdown', () => {
  const gate = new CaptureGate({ holdMs: 600, minGoodFrames: 3 });
  run(gate, Array.from({ length: 6 }, () => [sym('accepted')]));
  gate.reset();
  const out = gate.push(frame(600, [sym('accepted')]));
  assert.equal(out.capture, false);
  assert.equal(out.progress, 0);
});
