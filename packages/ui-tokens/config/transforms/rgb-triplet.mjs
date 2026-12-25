export function hexToRgbTriplet(value) {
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

export const rgbTripletTransform = {
  name: "noquitlingo/color/rgb-triplet",
  type: "value",
  filter: (token) => token.$type === "color" || token.type === "color",
  transform: (token) => hexToRgbTriplet(token.$value ?? token.value),
};
