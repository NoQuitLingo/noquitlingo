import { createContext, useContext, type ReactNode } from "react";

export type BookFinalePresentation = (
  dismiss: () => void,
  isCurrent: () => boolean,
) => ReactNode;

export const BookFinaleContext = createContext<
  ((render: BookFinalePresentation) => void) | null
>(null);

export const useBookFinale = () => useContext(BookFinaleContext);
