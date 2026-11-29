/** Window fullscreen module. */
import { useEffect } from "react";

export const WINDOW_FULLSCREEN_BODY_CLASS = "cuby-window-fullscreen";
export const WINDOWS_PLATFORM_BODY_CLASS = "cuby-platform-windows";
/**
 * Custom property carrying the height of the native window chrome the page has to
 * avoid. The desktop shell publishes the live value so CSS never repeats the
 * title-bar overlay height; `tokens.css` keeps a fallback for the browser dev
 * server and for the first paint.
 */
export const WINDOW_CHROME_HEIGHT_VAR = "--cuby-window-chrome-height";
/**
 * Body class marking that the window draws chrome over the top of the page, so
 * content that paints up to the window edge has to start below
 * `--cuby-window-chrome-height`. A class rather than a `> 0` CSS check keeps the
 * rule readable and lets non-desktop builds opt out simply by never setting it.
 */
export const WINDOW_CHROME_BODY_CLASS = "cuby-window-chrome";

type WindowChromeState = { isFullScreen: boolean; windowChromeHeight?: number };

/** Applies the desktop platform class used by native window chrome layout. */
export function applyWindowPlatformClass(platform: string | null | undefined): void {
  if (typeof document === "undefined") {
    return;
  }

  document.body.classList.toggle(WINDOWS_PLATFORM_BODY_CLASS, platform === "win32");
  // Both desktop platforms draw chrome over the top of the page, so seed the
  // reserved strip before first paint; the shell refines it once it reports the
  // real height (0 in fullscreen and for frameless windows).
  document.body.classList.toggle(
    WINDOW_CHROME_BODY_CLASS,
    platform === "win32" || platform === "darwin"
  );
}

/**
 * Publishes the height covered by native window chrome to CSS.
 *
 * A reported `0` means "no chrome to avoid" (fullscreen, frameless windows) and
 * releases the reserved strip. A missing value means the shell does not report
 * heights at all, so the platform seed from `applyWindowPlatformClass` is kept
 * rather than guessed away.
 *
 * @param height Chrome height in CSS pixels, when the shell reports one.
 * @returns Nothing.
 */
export function applyWindowChromeHeight(height: number | null | undefined): void {
  if (typeof document === "undefined" || typeof height !== "number" || !Number.isFinite(height) || height < 0) {
    return;
  }

  if (typeof document.documentElement !== "undefined") {
    document.documentElement.style.setProperty(WINDOW_CHROME_HEIGHT_VAR, `${height}px`);
  }

  document.body?.classList.toggle(WINDOW_CHROME_BODY_CLASS, height > 0);
}

/** Handles apply window full screen class. */
export function applyWindowFullScreenClass(isFullScreen: boolean): void {
  if (typeof document === "undefined") {
    return;
  }

  document.body.classList.toggle(WINDOW_FULLSCREEN_BODY_CLASS, isFullScreen);
}

/** Handles subscribe main window full screen. */
export function subscribeMainWindowFullScreen(onChange: (isFullScreen: boolean) => void): () => void {
  const bridge = typeof window !== "undefined" ? window.memmy : undefined;
  if (!bridge?.getMainWindowFullScreen || !bridge.onMainWindowFullScreenChanged) {
    applyWindowFullScreenClass(false);
    return () => undefined;
  }

  let disposed = false;

  const applyState = (state: WindowChromeState): void => {
    applyWindowFullScreenClass(state.isFullScreen);
    applyWindowChromeHeight(state.windowChromeHeight);
  };

  void bridge.getMainWindowFullScreen().then((state) => {
    if (disposed) {
      return;
    }

    applyState(state);
    onChange(state.isFullScreen);
  }).catch(() => {
    if (!disposed) {
      applyWindowFullScreenClass(false);
      onChange(false);
    }
  });

  const unsubscribe = bridge.onMainWindowFullScreenChanged((state) => {
    applyState(state);
    onChange(state.isFullScreen);
  });

  return () => {
    disposed = true;
    unsubscribe();
    applyWindowFullScreenClass(false);
  };
}

/** Handles use window full screen sync. */
export function useWindowFullScreenSync(): void {
  useEffect(() => subscribeMainWindowFullScreen(() => undefined), []);
}
