import { apiPost } from "../auth";
import type { components } from "../schema";

export type ContinueVisibility = components["schemas"]["ContinueVisibility"];

export function setContinueVisibility(
  input: components["schemas"]["ContinueVisibilityCommand"],
  options?: RequestInit,
): Promise<components["schemas"]["ContinueVisibilityReceipt"]> {
  return apiPost("/api/content/continue/visibility", input, options);
}
