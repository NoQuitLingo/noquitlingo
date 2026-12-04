import assert from "node:assert/strict";
import login from "./login.mjs";
import loginToPodcasts from "./login-to-podcasts.mjs";

export const scenarios = new Map();
for (const scenario of [login, loginToPodcasts]) {
  assert.match(scenario.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert(!scenarios.has(scenario.id), `Duplicate scenario ID ${scenario.id}`);
  scenarios.set(scenario.id, scenario);
}
