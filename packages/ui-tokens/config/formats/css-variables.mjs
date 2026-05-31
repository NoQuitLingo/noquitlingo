export function formatCssVariables(tokens, { includeRgb = false } = {}) {
  const lines = [':root, [data-theme="light"] {'];
  for (const token of tokens) {
    const name = token.name ?? token.path?.join("-");
    const value = token.resolvedValue ?? token.value ?? token.$value;
    if (includeRgb) {
      const rgbTriplet = token.rgbTriplet ?? hexToRgbTriplet(value);
      if (rgbTriplet) lines.push(`  --${name}-rgb: ${rgbTriplet};`);
      continue;
    }
    lines.push(`  --${name}: ${formatCssValue(value)};`);
  }
  lines.push("}");
  return `${lines.join("\n")}\n`;
}

function formatCssValue(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  if (Object.hasOwn(value, "x") && Object.hasOwn(value, "y")) {
    return `${value.x} ${value.y} ${value.blur} ${value.spread ?? "0px"} ${value.color}`;
  }
  return JSON.stringify(value);
}

function hexToRgbTriplet(value) {
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^#([\da-f]{3}|[\da-f]{6})$/i);
  if (!match) return null;
  const hex =
    match[1].length === 3
      ? match[1]
          .split("")
          .map((char) => `${char}${char}`)
          .join("")
      : match[1];
  const numeric = Number.parseInt(hex, 16);
  return `${(numeric >> 16) & 255} ${(numeric >> 8) & 255} ${numeric & 255}`;
}

export default formatCssVariables;
