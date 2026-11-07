import { createContext } from "react";

/** The screen owner publishes whether visual content is still in use. Leaf
 * resources can retire before a retained subtree freezes, without owning routes. */
export const ScreenContentActivityContext = createContext(true);
