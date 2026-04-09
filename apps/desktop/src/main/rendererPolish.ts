import { BrowserWindow } from "electron";

const DESKTOP_SCROLLBAR_CSS = `
  :root {
    --lumoralingo-shell-radius: 8px;
    --lumoralingo-titlebar-height: env(titlebar-area-height, 0px);
    --lumoralingo-titlebar-bg-start: color-mix(in srgb, var(--color-bg-elevated, #ffffff) 84%, var(--color-bg-surface, #f9fafb) 16%);
    --lumoralingo-titlebar-bg-end: color-mix(in srgb, var(--color-bg-surface, #f9fafb) 78%, var(--color-bg-subtle, #eef1f5) 22%);
    --lumoralingo-titlebar-glow-primary: rgb(var(--color-accent-primary-rgb, 28 28 30) / 0.045);
    --lumoralingo-titlebar-border: rgb(var(--color-border-default-rgb, 221 225 231) / 0.92);
    --lumoralingo-titlebar-text: var(--color-text-primary, #1b1f24);
    --lumoralingo-titlebar-btn-hover: rgb(var(--color-accent-primary-rgb, 28 28 30) / 0.08);
    --lumoralingo-titlebar-btn-border: rgb(var(--color-border-hover-rgb, 27 31 36) / 0.18);
    --lumoralingo-titlebar-btn-color: color-mix(in srgb, var(--color-text-secondary, #4b5563) 82%, var(--color-text-primary, #1b1f24) 18%);
  }

  html {
    height: 100%;
    overflow: hidden;
    background: var(--color-bg-surface, #0a0f0d);
  }

  body {
    margin: 0;
    height: 100%;
    overflow: hidden;
    padding-top: 0;
    background: var(--color-bg-surface, #0a0f0d);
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
    padding: 0 6px 0 12px;
    background:
      radial-gradient(circle at 18% -60%, var(--lumoralingo-titlebar-glow-primary), transparent 56%),
      linear-gradient(180deg, var(--lumoralingo-titlebar-bg-start), var(--lumoralingo-titlebar-bg-end));
    border-bottom: 1px solid var(--lumoralingo-titlebar-border);
    border-radius: 0;
    box-shadow: inset 0 -1px 0 rgb(var(--color-border-subtle-rgb, 232 235 240) / 0.45);
    backdrop-filter: blur(6px);
    -webkit-user-select: none;
    user-select: none;
    z-index: 2147483000;
  }

  #lumoralingo-desktop-shell-drag {
    -webkit-app-region: drag;
    display: flex;
    align-items: center;
    min-width: 220px;
    height: 100%;
    color: var(--lumoralingo-titlebar-text);
    font-family: "Avenir Next", "Segoe UI", "Noto Sans", sans-serif;
    font-size: 12px;
    letter-spacing: 0.02em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    padding-left: 2px;
    opacity: 0.86;
  }

  #lumoralingo-desktop-shell-controls {
    -webkit-app-region: no-drag;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 100%;
    padding-right: 2px;
  }

  .lumoralingo-desktop-shell-btn {
    -webkit-app-region: no-drag;
    width: 34px;
    height: calc(var(--lumoralingo-titlebar-height) - 8px);
    border: 1px solid transparent;
    border-radius: 8px;
    background: transparent;
    color: var(--lumoralingo-titlebar-btn-color);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
  }

  .lumoralingo-desktop-shell-btn:hover {
    background: var(--lumoralingo-titlebar-btn-hover);
    border-color: var(--lumoralingo-titlebar-btn-border);
  }

  .lumoralingo-desktop-shell-btn:active {
    transform: translateY(1px);
  }

  .lumoralingo-desktop-shell-btn--close:hover {
    background: rgb(var(--color-accent-danger-rgb, 255 68 68) / 0.16);
    border-color: rgb(var(--color-accent-danger-rgb, 255 68 68) / 0.34);
    color: rgb(var(--color-accent-danger-rgb, 255 68 68) / 0.86);
  }

  .lumoralingo-desktop-shell-btn svg {
    width: 11px;
    height: 11px;
    stroke: currentColor;
    stroke-width: 1.9;
    fill: none;
  }

  :root {
    scrollbar-color:
      rgb(var(--color-accent-primary-rgb, 0 255 148) / 0.3)
      color-mix(in srgb, var(--color-bg-elevated, #121212) 90%, black 10%);
    scrollbar-width: thin;
  }

  ::-webkit-scrollbar {
    width: 8px;
    height: 8px;
  }

  ::-webkit-scrollbar-track {
    background: color-mix(in srgb, var(--color-bg-elevated, #121212) 90%, black 10%);
    border-radius: 999px;
  }

  ::-webkit-scrollbar-thumb {
    background: linear-gradient(
      180deg,
      color-mix(in srgb, var(--color-bg-elevated, #121212) 82%, rgb(var(--color-accent-primary-rgb, 0 255 148) / 0.35) 18%),
      color-mix(in srgb, var(--color-bg-surface, #0a0a0a) 86%, rgb(var(--color-accent-primary-rgb, 0 255 148) / 0.25) 14%)
    );
    border-radius: 999px;
    border: 1px solid rgb(var(--color-accent-primary-rgb, 0 255 148) / 0.16);
  }

  ::-webkit-scrollbar-thumb:hover {
    background: linear-gradient(
      180deg,
      color-mix(in srgb, var(--color-bg-elevated, #121212) 72%, rgb(var(--color-accent-primary-rgb, 0 255 148) / 0.42) 28%),
      color-mix(in srgb, var(--color-bg-surface, #0a0a0a) 78%, rgb(var(--color-accent-primary-rgb, 0 255 148) / 0.36) 22%)
    );
    border-color: rgb(var(--color-accent-primary-rgb, 0 255 148) / 0.3);
  }
`;

const DESKTOP_POLISH_SCRIPT = `(() => {
  try {
    if (!/Win/i.test(navigator.platform || '')) {
      return;
    }

    const rootEl = document.getElementById('root');
    const rootStyle = window.getComputedStyle(document.documentElement);
    const rawHeight = rootStyle.getPropertyValue('--lumoralingo-titlebar-height') || '0px';
    const fromVar = Number.parseFloat(rawHeight);
    const fromRootTop = rootEl ? rootEl.getBoundingClientRect().top : 0;
    let height = fromRootTop > 0 ? fromRootTop : fromVar;
    if (!Number.isFinite(height) || height <= 0) {
      height = 38;
    }
    height = Math.max(34, Math.min(48, Math.round(height)));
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

    if (document.getElementById('lumoralingo-desktop-shell-titlebar')) {
      return;
    }

    const shell = window.lumoraDesktop;
    if (!shell?.minimizeWindow || !shell?.toggleMaximizeWindow || !shell?.closeWindow) {
      return;
    }

    const titlebar = document.createElement('div');
    titlebar.id = 'lumoralingo-desktop-shell-titlebar';
    titlebar.setAttribute('aria-hidden', 'true');
    titlebar.style.height = String(height) + 'px';

    const drag = document.createElement('div');
    drag.id = 'lumoralingo-desktop-shell-drag';
    drag.textContent = 'LumoraLingo';

    const controls = document.createElement('div');
    controls.id = 'lumoralingo-desktop-shell-controls';

    const mkBtn = (cls, title, svgPath, onClick) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lumoralingo-desktop-shell-btn ' + cls;
      btn.setAttribute('title', title);
      btn.setAttribute('tabindex', '-1');
      btn.innerHTML = "<svg viewBox='0 0 12 12' aria-hidden='true'><path d='" + svgPath + "'/></svg>";
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        void onClick();
      });
      return btn;
    };

    controls.appendChild(
      mkBtn('lumoralingo-desktop-shell-btn--min', 'Minimize', 'M2 6h8', () => shell.minimizeWindow()),
    );
    controls.appendChild(
      mkBtn('lumoralingo-desktop-shell-btn--max', 'Maximize', 'M2.5 2.5h7v7h-7z', () => shell.toggleMaximizeWindow()),
    );
    controls.appendChild(
      mkBtn('lumoralingo-desktop-shell-btn--close', 'Close', 'M2.2 2.2l7.6 7.6M9.8 2.2L2.2 9.8', () => shell.closeWindow()),
    );

    titlebar.appendChild(drag);
    titlebar.appendChild(controls);
    document.body.appendChild(titlebar);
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
