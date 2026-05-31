export function formatTailwindPreset(preset, { module = "cjs" } = {}) {
  if (preset?.dictionary) {
    module = preset.file?.options?.module ?? preset.options?.module ?? module;
    preset = buildPresetFromDictionary(preset.dictionary.allTokens);
  }
  const serialized = JSON.stringify(preset, null, 2);
  if (module === "esm") {
    return `const preset = ${serialized};\nexport default preset;\n`;
  }
  return `module.exports = ${serialized};\n`;
}

function buildPresetFromDictionary(tokens) {
  const colors = {};
  const spacing = {};
  const borderRadius = {};
  for (const token of tokens) {
    const path = token.path ?? token.name?.split("-") ?? [];
    const key = path.slice(1).join(".");
    const value = token.value ?? token.$value;
    if ((token.type ?? token.$type) === "color" && path[0] === "color") {
      colors[key] = value;
    } else if (path[0] === "spacing") {
      spacing[key] = value;
    } else if (path[0] === "radius") {
      borderRadius[key] = value;
    }
  }
  return { theme: { extend: { colors, spacing, borderRadius } } };
}

export default formatTailwindPreset;
