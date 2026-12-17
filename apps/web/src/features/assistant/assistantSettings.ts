import { useSyncExternalStore } from "react";
import { allTools, type Name } from "@lumoralingo/shared/assistant";

// Unlike the synced provider, these grants belong to one account/server on this device.
interface AssistantSettings {
  enabled: boolean;
  textChat: boolean;
  tools: readonly Name[];
}

export type AssistantSettingsUpdate =
  Partial<AssistantSettings> | { tool: Name; checked: boolean };

const changed = "live-assistant-settings-changed";
// Match the delegated-owner suffix used by account deletion.
const key = (scope: string) =>
  `live-assistant:v1::${encodeURIComponent(scope)}`;

function read(scope: string | null) {
  try {
    return scope ? localStorage.getItem(key(scope)) : null;
  } catch {
    return null;
  }
}

function decode(raw: string | null): AssistantSettings {
  if (raw !== null) {
    try {
      const saved = JSON.parse(raw);
      return {
        enabled: saved.enabled === true,
        textChat: saved.textChat === true,
        tools: Array.isArray(saved.tools)
          ? allTools.filter((name) => saved.tools.includes(name))
          : [],
      };
    } catch {
      // Never restore permissions from damaged data.
      return { enabled: false, textChat: false, tools: [] };
    }
  }
  return { enabled: false, textChat: false, tools: allTools };
}

function subscribe(notify: () => void) {
  window.addEventListener(changed, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(changed, notify);
    window.removeEventListener("storage", notify);
  };
}

export function useAssistantSettings(scope: string | null) {
  return decode(useSyncExternalStore(subscribe, () => read(scope)));
}

export function readAssistantSettings(scope: string) {
  return decode(read(scope));
}

export function saveAssistantSettings(
  scope: string,
  update: AssistantSettingsUpdate,
) {
  try {
    const settings = decode(localStorage.getItem(key(scope)));
    // A different tab may have revoked another tool since this list rendered.
    if ("tool" in update) {
      settings.tools = allTools.filter((name) =>
        name === update.tool ? update.checked : settings.tools.includes(name),
      );
    } else Object.assign(settings, update);
    localStorage.setItem(key(scope), JSON.stringify(settings));
    window.dispatchEvent(new Event(changed));
    return true;
  } catch {
    return false;
  }
}
