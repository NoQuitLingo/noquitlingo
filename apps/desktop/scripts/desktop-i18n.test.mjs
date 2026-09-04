import assert from "node:assert/strict";

import {
  getDesktopLocaleResolution,
  initializeDesktopI18n,
  synchronizeDesktopI18n,
  translateDesktopMessage,
} from "../out/main/i18n.js";

const initial = await initializeDesktopI18n({
  preference: "system",
  preferredLanguages: ["zh-Hans-CN", "en-US"],
});
assert.equal(initial.locale, "zh-CN");
assert.equal(getDesktopLocaleResolution().locale, "zh-CN");
assert.equal(translateDesktopMessage("common:actions.retry"), "重试");
assert.equal(translateDesktopMessage("desktop:menu.file"), "文件");
assert.equal(
  translateDesktopMessage("desktop:tray.summary", {
    running: 2,
    failed: 1,
  }),
  "任务：2 个运行中，1 个失败",
);
assert.equal(
  translateDesktopMessage("desktop:updater.readyMessage", {
    version: "2.4.0",
  }),
  "LumoraLingo 2.4.0 已准备好安装。",
);

const explicit = await synchronizeDesktopI18n({
  preference: "en-US",
  preferredLanguages: ["zh-CN"],
});
assert.equal(explicit.locale, "en-US");
assert.equal(translateDesktopMessage("common:actions.retry"), "Try again");
assert.equal(translateDesktopMessage("desktop:menu.file"), "File");
assert.equal(
  translateDesktopMessage("desktop:tray.summary", {
    running: 2,
    failed: 1,
  }),
  "Tasks: 2 running, 1 failed",
);

const traditionalChinese = await synchronizeDesktopI18n({
  preference: "system",
  preferredLanguages: ["zh-TW"],
});
assert.equal(traditionalChinese.locale, "zh-TW");
assert.equal(traditionalChinese.direction, "ltr");

const arabic = await synchronizeDesktopI18n({
  preference: "system",
  preferredLanguages: ["ar-EG"],
});
assert.equal(arabic.locale, "ar-SA");
assert.equal(arabic.direction, "rtl");
assert.equal(getDesktopLocaleResolution().direction, "rtl");
assert.equal(translateDesktopMessage("common:actions.retry"), "إعادة المحاولة");
