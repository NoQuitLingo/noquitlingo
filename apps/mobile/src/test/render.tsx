import type React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

export function renderWithAct(element: React.ReactElement): ReactTestRenderer {
  let tree!: ReactTestRenderer;

  act(() => {
    tree = create(element);
  });

  return tree;
}

export function suppressReactTestRendererDeprecationWarning(): () => void {
  const originalConsoleError = console.error;

  console.error = (...args: Parameters<typeof console.error>) => {
    if (
      typeof args[0] === "string" &&
      args[0].includes("react-test-renderer is deprecated")
    ) {
      return;
    }

    originalConsoleError(...args);
  };

  return () => {
    console.error = originalConsoleError;
  };
}
