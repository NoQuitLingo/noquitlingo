import { createContext, useContext } from "react";

import { defaultWebTheme, type WebTheme } from "./webTheme";

export const WebThemeContext = createContext<WebTheme>(defaultWebTheme);

export function useWebTheme(): WebTheme {
  return useContext(WebThemeContext);
}
