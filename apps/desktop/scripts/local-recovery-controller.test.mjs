import assert from "node:assert/strict";
import { createLocalRecoveryController } from "../out/main/localRecoveryController.js";

function fixture(overrides = {}) {
  const calls = [];
  let allowed = true;
  const context = {
    profileId: "old-profile",
    profileName: "Old identity",
    backendBaseUrl: "http://127.0.0.1:8000",
    contentRoot: "/owned/content",
    dictionaryRoot: "/owned/dictionary",
  };
  const options = {
    isAllowed: () => allowed,
    freezeSettings: async () => {
      calls.push(["freeze"]);
      return () => calls.push(["release"]);
    },
    getContext: async () => context,
    run: async (request) => {
      calls.push(["run", request]);
      return {
        ok: true,
        result:
          request.operation === "stage"
            ? {
                stage_id: "local-recovery-stage-abcdefgh",
                profile: {
                  local_profile_id: "restored-profile",
                  display_name: "Restored identity",
                },
              }
            : {},
      };
    },
    install: async (...args) => {
      calls.push(["install", ...args]);
    },
    translate: (key, values) => `${key}${values ? JSON.stringify(values) : ""}`,
    dialogs: {
      save: async () => {
        calls.push(["save"]);
        return { canceled: false, filePath: "/chosen/new.lumora-recovery" };
      },
      open: async () => {
        calls.push(["open"]);
        return { canceled: false, filePaths: ["/chosen/old.lumora-recovery"] };
      },
      confirm: async (options) => {
        calls.push(["confirm", options]);
        return { response: 1 };
      },
    },
    ...overrides,
  };
  return {
    controller: createLocalRecoveryController(options),
    calls,
    options,
    context,
    setAllowed: (value) => {
      allowed = value;
    },
  };
}

{
  const f = fixture();
  assert.deepEqual(await f.controller.backup(), { status: "completed" });
  assert.deepEqual(
    f.calls.map((call) => call[0]),
    ["save", "freeze", "run", "release"],
  );
  assert.deepEqual(f.calls[2][1], {
    operation: "backup",
    destination: "/chosen/new.lumora-recovery",
    profile_id: "old-profile",
    content_root: "/owned/content",
    dictionary_root: "/owned/dictionary",
  });
}
{
  const f = fixture();
  f.setAllowed(false);
  assert.deepEqual(await f.controller.restore(), {
    status: "failed",
    reason: "unavailable",
  });
  assert.deepEqual(f.calls, []);
}
{
  const f = fixture();
  f.options.dialogs.save = async () => ({ canceled: true });
  assert.deepEqual(await f.controller.backup(), { status: "cancelled" });
  assert.deepEqual(f.calls, []);
}
{
  const f = fixture();
  f.options.dialogs.confirm = async () => ({ response: 0 });
  assert.deepEqual(await f.controller.restore(), { status: "cancelled" });
  assert.deepEqual(
    f.calls
      .filter((call) => call[0] === "run")
      .map((call) => call[1].operation),
    ["stage", "discard"],
  );
  assert.equal(
    f.calls.some((call) => call[0] === "install"),
    false,
  );
  assert.equal(f.calls.at(-1)[0], "release");
}
{
  const f = fixture();
  assert.deepEqual(await f.controller.restore(), { status: "completed" });
  const confirmation = f.calls.find((call) => call[0] === "confirm")[1];
  assert.equal(confirmation.defaultId, 0);
  assert.equal(confirmation.cancelId, 0);
  assert.match(confirmation.message, /Old identity/);
  assert.match(confirmation.message, /Restored identity/);
  assert.deepEqual(
    f.calls.find((call) => call[0] === "install"),
    ["install", "local-recovery-stage-abcdefgh", f.context, "restored-profile"],
  );
  assert.equal(
    f.calls.some((call) => call[1]?.operation === "discard"),
    false,
  );
}
{
  const f = fixture();
  f.options.dialogs.confirm = async () => {
    f.setAllowed(false);
    return { response: 1 };
  };
  assert.deepEqual(await f.controller.restore(), {
    status: "failed",
    reason: "unavailable",
  });
  assert.equal(
    f.calls.some((call) => call[0] === "install"),
    false,
  );
  assert.equal(
    f.calls.some((call) => call[1]?.operation === "discard"),
    true,
  );
}
{
  let releaseWorker;
  const f = fixture({
    run: () =>
      new Promise((resolve) => {
        releaseWorker = resolve;
      }),
  });
  const first = f.controller.backup();
  while (!releaseWorker) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(await f.controller.restore(), {
    status: "failed",
    reason: "busy",
  });
  releaseWorker({ ok: true, result: {} });
  assert.deepEqual(await first, { status: "completed" });
  assert.equal(f.controller.isBusy(), false);
}
{
  const f = fixture({
    install: async () => {
      throw new Error("C:\\private\\failure");
    },
  });
  assert.deepEqual(await f.controller.restore(), {
    status: "failed",
    reason: "failed",
  });
  assert.equal(
    f.calls.some((call) => call[1]?.operation === "discard"),
    false,
    "must not delete staging while installation ownership is uncertain",
  );
}
{
  let releaseWorker;
  const f = fixture({
    run: () =>
      new Promise((resolve) => {
        releaseWorker = resolve;
      }),
  });
  const operation = f.controller.backup();
  while (!releaseWorker) await new Promise((resolve) => setTimeout(resolve, 0));
  await assert.rejects(
    f.controller.waitForIdle(10),
    /recovery.owner_stop_failed/,
  );
  assert.equal(f.controller.isBusy(), true);
  assert.equal(
    f.calls.some((call) => call[0] === "release"),
    false,
  );
  let idle = false;
  const waiting = f.controller.waitForIdle().then(() => {
    idle = true;
    assert.equal(f.calls.at(-1)[0], "release");
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    idle,
    false,
    "Quit must await the active worker and its cleanup",
  );
  releaseWorker({ ok: true, result: {} });
  assert.deepEqual(await operation, { status: "completed" });
  await waiting;
  assert.equal(idle, true);
  await f.controller.waitForIdle(0);
}
{
  let releaseDiscard;
  const f = fixture();
  const run = f.options.run;
  f.options.run = async (request) => {
    if (request.operation === "discard")
      await new Promise((resolve) => {
        releaseDiscard = resolve;
      });
    return run(request);
  };
  f.options.dialogs.confirm = async () => ({ response: 0 });
  const operation = f.controller.restore();
  while (!releaseDiscard)
    await new Promise((resolve) => setTimeout(resolve, 0));
  let idle = false;
  const waiting = f.controller.waitForIdle().then(() => (idle = true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(idle, false, "Cancelled restore must finish staging cleanup");
  releaseDiscard();
  assert.deepEqual(await operation, { status: "cancelled" });
  await waiting;
  assert.equal(f.calls.at(-1)[0], "release");
}
console.log(
  "Local recovery dialogs, cancellation, ownership and serialization passed.",
);
