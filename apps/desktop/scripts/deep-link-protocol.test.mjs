import assert from "node:assert/strict";
import { registerProtocolClient } from "../src/main/deepLinkProtocol.ts";

const previous = process.env.LUMORALINGO_DESKTOP_PROTOCOL_REGISTRATION;
const calls = [];
const app = {
  isPackaged: true,
  setAsDefaultProtocolClient: (...args) => calls.push(args),
};
try {
  process.env.LUMORALINGO_DESKTOP_PROTOCOL_REGISTRATION = "false";
  registerProtocolClient(app);
  assert.deepEqual(
    calls,
    [],
    "Isolated automation must not change the OS handler",
  );
  delete process.env.LUMORALINGO_DESKTOP_PROTOCOL_REGISTRATION;
  registerProtocolClient(app);
  assert.deepEqual(
    calls,
    [["lumoralingo"]],
    "Ordinary packaged startup retains registration",
  );
} finally {
  if (previous === undefined)
    delete process.env.LUMORALINGO_DESKTOP_PROTOCOL_REGISTRATION;
  else process.env.LUMORALINGO_DESKTOP_PROTOCOL_REGISTRATION = previous;
}
console.log("Desktop protocol registration isolation passed.");
