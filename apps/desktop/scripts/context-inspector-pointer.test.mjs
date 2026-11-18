import assert from "node:assert/strict";
import { test } from "node:test";
import { createContextInspectorPointer } from "../src/main/contextInspectorPointer.ts";

function fixture(t, platform = "win32") {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const ignores = [];
  const bounds = { x: 800, y: -200, width: 1200, height: 900 };
  let cursor = { x: 900, y: -160 };
  let cursorReads = 0;
  const pointer = createContextInspectorPointer(
    {
      getContentBounds: () => bounds,
      setIgnoreMouseEvents: (...args) => ignores.push(args),
      setShape: () =>
        assert.fail("Input policy must never clip sprite rendering"),
      setBounds: () =>
        assert.fail("Input policy must never move the native window"),
    },
    platform,
    () => {
      cursorReads++;
      return cursor;
    },
  );
  t.after(() => pointer.dispose());
  return {
    pointer,
    ignores,
    bounds,
    get cursorReads() {
      return cursorReads;
    },
    move(x, y) {
      cursor = { x: bounds.x + x, y: bounds.y + y };
    },
    tick() {
      t.mock.timers.tick(16);
    },
  };
}

const lumen = { x: 1080, y: 780, width: 72, height: 72 };
const panel = { x: 760, y: 100, width: 400, height: 600 };

test("Windows invisible areas never forward mouse movement or change sprite painting", (t) => {
  const f = fixture(t);
  assert.deepEqual(f.ignores, [[true]]);
  f.pointer.setRegions([lumen]);
  f.pointer.setVisible(true);
  f.tick();
  assert.deepEqual(f.ignores, [[true]]);
  f.move(1110, 810);
  f.tick();
  assert.deepEqual(f.ignores.at(-1), [false]);
  f.pointer.setMode("passthrough");
  f.tick();
  assert.deepEqual(
    f.ignores.at(-1),
    [false],
    "OS position, not stale renderer hover, owns Windows input",
  );
  f.move(600, 40);
  f.tick();
  assert.deepEqual(f.ignores.at(-1), [true]);
  f.pointer.setMode("interactive");
  assert.deepEqual(f.ignores.at(-1), [true]);
  assert(
    f.ignores.every((args) => args.length === 1),
    "Windows must never enable forwarding",
  );
});

test("narration and collapse immediately replace invisible hit areas", (t) => {
  const f = fixture(t);
  f.move(800, 120);
  f.pointer.setVisible(true);
  f.pointer.setRegions([lumen, panel]);
  assert.deepEqual(f.ignores.at(-1), [false]);
  f.pointer.setRegions([lumen]);
  assert.deepEqual(f.ignores.at(-1), [true]);
});

test("held drag retains input outside the surfaces; drop resumes OS hit testing", (t) => {
  const f = fixture(t);
  f.pointer.setRegions([lumen]);
  f.pointer.setVisible(true);
  f.pointer.setMode("dragging");
  assert.deepEqual(f.ignores.at(-1), [false]);
  f.move(20, 20);
  f.tick();
  f.pointer.setRegions([{ ...lumen, x: 200, y: 200 }]);
  assert.deepEqual(f.ignores.at(-1), [false]);
  f.pointer.setMode("passthrough");
  assert.deepEqual(f.ignores.at(-1), [true]);
  f.move(220, 220);
  f.tick();
  assert.deepEqual(f.ignores.at(-1), [false]);
});

test("hidden/disposed Inspector stops polling, and showing never creates duplicate timers", (t) => {
  const f = fixture(t);
  f.pointer.setRegions([lumen]);
  f.pointer.setVisible(true);
  f.pointer.setVisible(true);
  let reads = f.cursorReads;
  f.tick();
  assert.equal(f.cursorReads, reads + 1);
  f.pointer.setMode("dragging");
  f.pointer.setVisible(false);
  assert.deepEqual(f.ignores.at(-1), [true]);
  reads = f.cursorReads;
  f.tick();
  assert.equal(f.cursorReads, reads);
  f.pointer.setVisible(true);
  f.tick();
  assert.equal(f.cursorReads, reads + 2); // immediate hit test + one tick
  f.pointer.dispose();
  reads = f.cursorReads;
  f.tick();
  assert.equal(f.cursorReads, reads);
});

test("reload clears stale surfaces and drag input until the next layout", (t) => {
  const f = fixture(t);
  f.pointer.setVisible(true);
  f.pointer.setRegions([lumen]);
  f.pointer.setMode("dragging");
  f.pointer.reset();
  assert.deepEqual(f.ignores.at(-1), [true]);
  f.move(1110, 810);
  f.tick();
  assert.deepEqual(f.ignores.at(-1), [true]);
  f.pointer.setRegions([lumen]);
  assert.deepEqual(f.ignores.at(-1), [false]);
});

test("region IPC rejects malformed/unbounded payloads without changing input ownership", (t) => {
  const f = fixture(t);
  f.move(1110, 810);
  f.pointer.setVisible(true);
  f.pointer.setRegions([lumen]);
  const count = f.ignores.length;
  for (const bad of [
    null,
    {},
    [null],
    [lumen, lumen, lumen, lumen],
    [{ ...lumen, x: NaN }],
    [{ ...lumen, y: Infinity }],
    [{ ...lumen, x: "1080" }],
    [{ ...lumen, width: -1 }],
    [{ ...lumen, width: 1201 }],
    [{ ...lumen, height: 901 }],
  ]) {
    f.pointer.setRegions(bad);
  }
  f.tick();
  assert.equal(f.ignores.length, count);
  assert.deepEqual(f.ignores.at(-1), [false]);
});

test("hit testing uses local DIPs, excludes edges and follows changed display origin", (t) => {
  const f = fixture(t);
  f.pointer.setVisible(true);
  f.pointer.setRegions([{ x: 2.5, y: 3.5, width: 20.5, height: 30.5 }]);
  f.move(3, 4);
  f.tick();
  assert.deepEqual(f.ignores.at(-1), [false]);
  f.move(23, 34);
  f.tick();
  assert.deepEqual(f.ignores.at(-1), [true]);
  f.bounds.x = -1200;
  f.bounds.y = 0;
  f.move(3, 4);
  f.tick();
  assert.deepEqual(f.ignores.at(-1), [false]);
});

for (const platform of ["darwin", "linux"]) {
  test(`${platform} retains existing passthrough behavior without polling`, (t) => {
    const f = fixture(t, platform);
    f.pointer.setRegions([lumen]);
    f.pointer.setVisible(true);
    f.pointer.setMode("interactive");
    f.pointer.setMode("dragging");
    f.pointer.setMode("passthrough");
    f.tick();
    assert.equal(f.cursorReads, 0);
    assert.deepEqual(f.ignores, [
      [true, { forward: true }],
      [false],
      [true, { forward: true }],
    ]);
  });
}
