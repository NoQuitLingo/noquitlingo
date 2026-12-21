import { useMMKVString } from "react-native-mmkv";
import { allTools, type Name } from "@lumoralingo/shared/assistant";
import { mobileMMKV } from "../../lib/mmkvStorage";

// Device-local, scoped to the signed-in account and server. This is not the Lab's selection.
const keyFor = (scope: string) => `live-assistant-tools:v1:${scope}`;

function decode(raw: string | undefined): readonly Name[] {
  // An unset preference preserves the original defaults; [] is an explicit opt-out.
  if (raw === undefined) return allTools;
  try {
    const saved: unknown = JSON.parse(raw);
    return Array.isArray(saved)
      ? allTools.filter((name) => saved.includes(name))
      : [];
  } catch {
    return [];
  }
}

export function readMobileAssistantTools(scope: string) {
  return decode(mobileMMKV.getString(keyFor(scope)));
}

export function useMobileAssistantToolSelection(scope: string) {
  const [raw, save] = useMMKVString(keyFor(scope), mobileMMKV);
  return {
    selected: decode(raw),
    setSelected: (names: readonly Name[]) => save(JSON.stringify(names)),
    setEnabled: (name: Name, enabled: boolean) =>
      save((previous) => {
        const selected = decode(previous);
        return JSON.stringify(
          allTools.filter((tool) =>
            tool === name ? enabled : selected.includes(tool),
          ),
        );
      }),
  };
}
