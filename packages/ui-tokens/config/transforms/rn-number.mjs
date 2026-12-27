export function toRnNumber(value) {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return value;
  if (value.endsWith("rem")) {
    throw new Error(`RN numeric tokens do not support rem values: ${value}`);
  }
  if (value.endsWith("px")) return Number.parseFloat(value.slice(0, -2));
  return value;
}

export const rnNumberTransform = {
  name: "noquitlingo/rn/number",
  type: "value",
  filter: (token) =>
    ["dimension", "number"].includes(token.$type ?? token.type),
  transform: (token) => toRnNumber(token.$value ?? token.value),
};
