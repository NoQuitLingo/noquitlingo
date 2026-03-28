type LinkSnapshot = {
  element: HTMLLinkElement;
  existed: boolean;
  href: string;
  rel: string;
};

const ICON_RELS = ["icon", "shortcut icon", "apple-touch-icon"];

const queryLinkByRel = (rel: string): HTMLLinkElement | null => {
  const selector = `link[rel='${rel}']`;
  return document.head.querySelector<HTMLLinkElement>(selector);
};

/**
 * Temporarily replaces page icons and restores previous state on cleanup.
 */
export const applyTemporaryPageIcons = (iconUrl: string): (() => void) => {
  if (typeof document === "undefined" || !iconUrl.trim()) {
    return () => {};
  }

  const snapshots: LinkSnapshot[] = ICON_RELS.map((rel) => {
    const existing = queryLinkByRel(rel);
    const element = existing || document.createElement("link");

    if (!existing) {
      element.rel = rel;
      document.head.appendChild(element);
    }

    const snapshot: LinkSnapshot = {
      element,
      existed: Boolean(existing),
      href: element.getAttribute("href") || "",
      rel: element.getAttribute("rel") || rel,
    };

    element.setAttribute("href", iconUrl);
    return snapshot;
  });

  return () => {
    for (const snapshot of snapshots) {
      if (!snapshot.existed) {
        snapshot.element.remove();
        continue;
      }
      snapshot.element.setAttribute("rel", snapshot.rel);
      if (snapshot.href) {
        snapshot.element.setAttribute("href", snapshot.href);
      } else {
        snapshot.element.removeAttribute("href");
      }
    }
  };
};
