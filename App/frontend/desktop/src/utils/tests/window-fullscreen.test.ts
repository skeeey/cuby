/** Window fullscreen tests. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WINDOWS_PLATFORM_BODY_CLASS,
  WINDOW_CHROME_BODY_CLASS,
  WINDOW_CHROME_HEIGHT_VAR,
  WINDOW_FULLSCREEN_BODY_CLASS,
  applyWindowPlatformClass,
  applyWindowChromeHeight,
  applyWindowFullScreenClass,
  subscribeMainWindowFullScreen
} from "../window-fullscreen.js";

const mainSourcePath = fileURLToPath(new URL("../../main.tsx", import.meta.url));

describe("window-fullscreen", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("toggles the fullscreen body class", () => {
    const body = { classList: { toggle: vi.fn() } };
    vi.stubGlobal("document", { body });

    applyWindowFullScreenClass(true);
    expect(body.classList.toggle).toHaveBeenCalledWith(WINDOW_FULLSCREEN_BODY_CLASS, true);

    applyWindowFullScreenClass(false);
    expect(body.classList.toggle).toHaveBeenCalledWith(WINDOW_FULLSCREEN_BODY_CLASS, false);
  });

  it("marks Windows before the renderer mounts so its sidebar toggle starts at the left edge", () => {
    const body = { classList: { toggle: vi.fn() } };
    vi.stubGlobal("document", { body });

    applyWindowPlatformClass("win32");
    expect(body.classList.toggle).toHaveBeenCalledWith(WINDOWS_PLATFORM_BODY_CLASS, true);
    // Both desktop platforms seed the reserved strip before first paint.
    expect(body.classList.toggle).toHaveBeenCalledWith(WINDOW_CHROME_BODY_CLASS, true);

    applyWindowPlatformClass("darwin");
    expect(body.classList.toggle).toHaveBeenCalledWith(WINDOWS_PLATFORM_BODY_CLASS, false);
    expect(body.classList.toggle).toHaveBeenLastCalledWith(WINDOW_CHROME_BODY_CLASS, true);

    applyWindowPlatformClass("linux");
    expect(body.classList.toggle).toHaveBeenLastCalledWith(WINDOW_CHROME_BODY_CLASS, false);

    const mainSource = readFileSync(mainSourcePath, "utf8");
    expect(mainSource).toContain("applyWindowPlatformClass(window.memmy?.platform);");
    expect(mainSource.indexOf("applyWindowPlatformClass(window.memmy?.platform);")).toBeLessThan(
      mainSource.indexOf("createRoot(root)")
    );
  });

  it("publishes the shell-reported chrome height as a CSS variable", () => {
    const setProperty = vi.fn();
    const removeProperty = vi.fn();
    const toggle = vi.fn();
    vi.stubGlobal("document", {
      body: { classList: { toggle } },
      documentElement: { style: { setProperty, removeProperty } }
    });

    applyWindowChromeHeight(46);
    expect(setProperty).toHaveBeenCalledWith(WINDOW_CHROME_HEIGHT_VAR, "46px");
    // The class is what the stylesheet gates the reserved strip on, so it must
    // track "chrome exists" and not just "a height was reported".
    expect(toggle).toHaveBeenLastCalledWith(WINDOW_CHROME_BODY_CLASS, true);

    applyWindowChromeHeight(0);
    expect(setProperty).toHaveBeenLastCalledWith(WINDOW_CHROME_HEIGHT_VAR, "0px");
    expect(toggle).toHaveBeenLastCalledWith(WINDOW_CHROME_BODY_CLASS, false);

    // A shell that does not report a height must not clear the platform seed.
    applyWindowChromeHeight(undefined);
    expect(removeProperty).not.toHaveBeenCalled();
    expect(toggle).toHaveBeenCalledTimes(2);
  });

  it("applies the chrome height reported alongside the fullscreen state", async () => {
    const setProperty = vi.fn();
    const removeProperty = vi.fn();
    const unsubscribe = vi.fn();
    const getMainWindowFullScreen = vi
      .fn()
      .mockResolvedValue({ isFullScreen: false, windowChromeHeight: 52 });
    const onMainWindowFullScreenChanged = vi.fn(() => unsubscribe);

    const toggle = vi.fn();
    vi.stubGlobal("document", {
      body: { classList: { toggle, contains: vi.fn().mockReturnValue(false) } },
      documentElement: { style: { setProperty, removeProperty } }
    });
    vi.stubGlobal("window", { memmy: { getMainWindowFullScreen, onMainWindowFullScreenChanged } });

    const dispose = subscribeMainWindowFullScreen(() => undefined);
    await Promise.resolve();

    expect(setProperty).toHaveBeenCalledWith(WINDOW_CHROME_HEIGHT_VAR, "52px");
    expect(toggle).toHaveBeenCalledWith(WINDOW_CHROME_BODY_CLASS, true);

    dispose();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(removeProperty).not.toHaveBeenCalled();
  });

  it("subscribes to preload fullscreen events and cleans up on dispose", async () => {
    const onChange = vi.fn();
    const unsubscribe = vi.fn();
    const getMainWindowFullScreen = vi.fn().mockResolvedValue({ isFullScreen: true });
    const onMainWindowFullScreenChanged = vi.fn((callback: (state: { isFullScreen: boolean }) => void) => {
      callback({ isFullScreen: true });
      return unsubscribe;
    });
    const body = { classList: { toggle: vi.fn(), contains: vi.fn().mockReturnValue(false) } };

    vi.stubGlobal("document", { body });
    vi.stubGlobal("window", {
      memmy: {
        getMainWindowFullScreen,
        onMainWindowFullScreenChanged
      }
    });

    const dispose = subscribeMainWindowFullScreen(onChange);
    await Promise.resolve();

    expect(getMainWindowFullScreen).toHaveBeenCalledTimes(1);
    expect(body.classList.toggle).toHaveBeenCalledWith(WINDOW_FULLSCREEN_BODY_CLASS, true);
    expect(onChange).toHaveBeenCalledWith(true);

    dispose();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(body.classList.toggle).toHaveBeenLastCalledWith(WINDOW_FULLSCREEN_BODY_CLASS, false);
    // A payload without a chrome height leaves the platform seed alone.
    expect(body.classList.toggle).not.toHaveBeenCalledWith(WINDOW_CHROME_BODY_CLASS, expect.anything());
  });

  it("falls back to non-fullscreen layout when preload bridge is unavailable", () => {
    const onChange = vi.fn();
    const body = { classList: { toggle: vi.fn() } };

    vi.stubGlobal("document", { body });
    vi.stubGlobal("window", {});

    const dispose = subscribeMainWindowFullScreen(onChange);

    expect(onChange).not.toHaveBeenCalled();
    expect(body.classList.toggle).toHaveBeenCalledWith(WINDOW_FULLSCREEN_BODY_CLASS, false);

    dispose();
  });
});
