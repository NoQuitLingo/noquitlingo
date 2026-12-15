import { rendererRegistry } from "./registry";
import { TEXT_SOURCE_TYPES } from "./types";
import { TextContentRenderer } from "./renderers/TextContentRenderer";
import { AudioContentRenderer } from "./renderers/AudioContentRenderer";

export function initializeRenderers(): void {
  const textRenderer = new TextContentRenderer();
  const audioRenderer = new AudioContentRenderer();

  for (const type of TEXT_SOURCE_TYPES) {
    rendererRegistry.register(type, textRenderer);
  }
  rendererRegistry.register("audiobook", audioRenderer);
  rendererRegistry.setFallback(textRenderer);
}

export { rendererRegistry } from "./registry";
export * from "./types";
