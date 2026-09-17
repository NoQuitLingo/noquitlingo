import { BrowserWindow } from "electron";
import { desktopColorTokens } from "./designTokens";

const DESKTOP_SCROLLBAR_CSS = `
  :root {
    --lumoralingo-shell-radius: 8px;
    --lumoralingo-titlebar-height: env(titlebar-area-height, 0px);
  }

  html {
    height: 100%;
    overflow: hidden;
    background: var(--color-surface-desktopCanvas, ${desktopColorTokens.surfaceDesktopCanvas});
  }

  body {
    margin: 0;
    height: 100%;
    overflow: hidden;
    padding-top: 0;
    background: var(--color-surface-desktopCanvas, ${desktopColorTokens.surfaceDesktopCanvas});
  }

  #root {
    position: fixed;
    top: var(--lumoralingo-titlebar-height);
    right: 0;
    bottom: 0;
    left: 0;
    min-height: 0;
    overflow: hidden;
  }

  .h-safe-viewport,
  .h-screen {
    height: 100%;
  }

  .min-h-screen {
    min-height: 100%;
  }

  #lumoralingo-desktop-shell-titlebar {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    height: var(--lumoralingo-titlebar-height);
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    gap: 8px;
    padding: 0 16px;
    border-bottom: 1px solid var(--color-surface-desktopCanvas, ${desktopColorTokens.surfaceDesktopCanvas});
    background: var(--color-surface-desktopCanvas, ${desktopColorTokens.surfaceDesktopCanvas});
    -webkit-user-select: none;
    user-select: none;
    z-index: 2147483000;
  }

  #lumoralingo-desktop-shell-drag {
    -webkit-app-region: drag;
    display: flex;
    align-items: center;
    height: 100%;
    min-width: 48px;
    color: var(--color-text-primary, ${desktopColorTokens.textPrimary});
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  #lumoralingo-desktop-shell-drag img {
    width: 36px;
    height: 36px;
    border-radius: 12px;
    object-fit: contain;
  }

  #lumoralingo-desktop-shell-controls {
    -webkit-app-region: no-drag;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 100%;
  }

  .lumoralingo-desktop-shell-btn {
    -webkit-app-region: no-drag;
    width: 32px;
    height: 32px;
    border: 1px solid transparent;
    border-radius: 8px;
    background: transparent;
    color: var(--color-text-muted, ${desktopColorTokens.textMuted});
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 120ms ease, color 120ms ease;
  }

  .lumoralingo-desktop-shell-btn:hover {
    background: var(--color-surface-raisedHover, ${desktopColorTokens.surfaceRaisedHover});
    color: var(--color-text-primary, ${desktopColorTokens.textPrimary});
  }

  .lumoralingo-desktop-shell-btn--close:hover {
    background: rgb(var(--color-status-error-fg-rgb, ${desktopColorTokens.statusErrorFgRgb}) / 0.14);
    color: rgb(var(--color-status-error-fg-rgb, ${desktopColorTokens.statusErrorFgRgb}));
  }

  .lumoralingo-desktop-shell-btn svg {
    width: 16px;
    height: 16px;
    stroke: currentColor;
    stroke-width: 2;
    fill: none;
  }

  .lumoralingo-desktop-shell-btn--max svg {
    width: 14px;
    height: 14px;
  }

  :root {
    scrollbar-color:
      rgb(var(--color-text-primary-rgb, ${desktopColorTokens.textPrimaryRgb}) / 0.16)
      transparent;
    scrollbar-width: thin;
  }

  ::-webkit-scrollbar {
    width: 8px;
    height: 8px;
  }

  ::-webkit-scrollbar-track {
    background: transparent;
    border-radius: 999px;
  }

  ::-webkit-scrollbar-thumb {
    background: rgb(var(--color-text-primary-rgb, ${desktopColorTokens.textPrimaryRgb}) / 0.16);
    border-radius: 999px;
    border: 1px solid rgb(var(--color-surface-desktopCanvas-rgb, ${desktopColorTokens.surfaceDesktopCanvasRgb}) / 0.85);
  }

  ::-webkit-scrollbar-thumb:hover {
    background: rgb(var(--color-text-primary-rgb, ${desktopColorTokens.textPrimaryRgb}) / 0.26);
    border-color: rgb(var(--color-surface-desktopCanvas-rgb, ${desktopColorTokens.surfaceDesktopCanvasRgb}) / 0.9);
  }
`;

const DESKTOP_POLISH_SCRIPT = `(() => {
  try {
    const shell = window.lumoraDesktop;
    const platform = shell?.platform || navigator.platform || '';
    const isWindows = platform === 'win32' || /Win/i.test(platform);
    const isMac = platform === 'darwin' || /Mac/i.test(platform);
    const isLinux = platform === 'linux' || /Linux/i.test(platform);
    if (!isWindows && !isMac && !isLinux) {
      return;
    }
    if (!shell?.minimizeWindow || !shell?.toggleMaximizeWindow || !shell?.closeWindow) {
      return;
    }

    const fallbackHeight = isMac ? 40 : 61;

    const setRootTop = (height) => {
      const rootEl = document.getElementById('root');
      document.documentElement.style.setProperty('--lumoralingo-titlebar-height', String(height) + 'px');

      if (rootEl) {
        rootEl.style.position = 'fixed';
        rootEl.style.top = String(height) + 'px';
        rootEl.style.right = '0';
        rootEl.style.bottom = '0';
        rootEl.style.left = '0';
        rootEl.style.minHeight = '0';
        rootEl.style.overflow = 'hidden';
      }
    };

    const removeFallbackTitlebar = () => {
      document.getElementById('lumoralingo-desktop-shell-titlebar')?.remove();
    };

    const ensureFallbackTitlebar = () => {
      if (document.getElementById('lumoralingo-desktop-shell-titlebar')) {
        return;
      }

      const titlebar = document.createElement('div');
      titlebar.id = 'lumoralingo-desktop-shell-titlebar';
      titlebar.setAttribute('aria-hidden', 'true');

      const drag = document.createElement('div');
      drag.id = 'lumoralingo-desktop-shell-drag';

      const icon = document.createElement('img');
      icon.src = '/lumoralingo-icon-bubble.svg';
      icon.alt = '';
      icon.setAttribute('aria-hidden', 'true');
      drag.appendChild(icon);

      const controls = document.createElement('div');
      controls.id = 'lumoralingo-desktop-shell-controls';

      const mkBtn = (cls, title, svgPaths, onClick) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'lumoralingo-desktop-shell-btn ' + cls;
        btn.setAttribute('title', title);
        btn.setAttribute('tabindex', '-1');
        btn.innerHTML = "<svg viewBox='0 0 24 24' aria-hidden='true'>" + svgPaths.map((svgPath) => "<path d='" + svgPath + "'/>").join('') + "</svg>";
        btn.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          void onClick();
        });
        return btn;
      };

      controls.appendChild(
        mkBtn('lumoralingo-desktop-shell-btn--min', 'Minimize', ['M5 12h14'], () => shell.minimizeWindow()),
      );
      controls.appendChild(
        mkBtn('lumoralingo-desktop-shell-btn--max', 'Maximize', ['M15 3h6v6', 'm21 3-7 7', 'm3 21 7-7', 'M9 21H3v-6'], () => shell.toggleMaximizeWindow()),
      );
      controls.appendChild(
        mkBtn('lumoralingo-desktop-shell-btn--close', 'Close', ['M18 6 6 18', 'm6 6 12 12'], () => shell.closeWindow()),
      );

      titlebar.appendChild(drag);
      titlebar.appendChild(controls);
      document.body.appendChild(titlebar);
    };

    const syncTitlebarMode = () => {
      const appTopNav = document.querySelector('[data-lumoralingo-app-top-nav="true"]');
      const hasMergedNav = Boolean(
        appTopNav &&
          window.getComputedStyle(appTopNav).display !== 'none' &&
          appTopNav.getClientRects().length > 0,
      );
      document.documentElement.classList.toggle('lumoralingo-desktop-merged-titlebar', hasMergedNav);

      if (hasMergedNav) {
        removeFallbackTitlebar();
        setRootTop(0);
        return;
      }

      setRootTop(fallbackHeight);
      if (isMac) {
        removeFallbackTitlebar();
        return;
      }
      ensureFallbackTitlebar();
    };

    syncTitlebarMode();

    const observer = new MutationObserver(syncTitlebarMode);
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', syncTitlebarMode);
  } catch {
    // no-op
  }
})();`;

export function applyDesktopRendererPolish(
  win: BrowserWindow,
  logDesktop: (message: string) => void,
): void {
  const applyPolish = () => {
    void (async () => {
      try {
        await win.webContents.insertCSS(DESKTOP_SCROLLBAR_CSS);
      } catch (error) {
        logDesktop(
          `Failed to apply desktop renderer polish CSS: ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
      }

      try {
        await win.webContents.executeJavaScript(DESKTOP_POLISH_SCRIPT);
      } catch (error) {
        logDesktop(
          `Failed to apply desktop renderer polish script: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    })();
  };

  win.webContents.on("dom-ready", applyPolish);
}
