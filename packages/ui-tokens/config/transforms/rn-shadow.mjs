import { toRnNumber } from "./rn-number.mjs";

export function toRnShadow(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return {
    shadowColor: value.color,
    shadowOpacity: value.opacity ?? 1,
    shadowRadius: toRnNumber(value.blur),
    shadowOffset: {
      width: toRnNumber(value.x),
      height: toRnNumber(value.y),
    },
    elevation: value.elevation ?? 0,
  };
}

export const rnShadowTransform = {
  name: "lumoralingo/rn/shadow",
  type: "value",
  filter: (token) => (token.$type ?? token.type) === "shadow",
  transform: (token) => toRnShadow(token.$value ?? token.value),
};
