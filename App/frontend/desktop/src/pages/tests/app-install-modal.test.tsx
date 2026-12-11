// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n/i18n-provider.js";
import { AppInstallModal } from "../app-install-modal.js";

function selectFile(container: HTMLElement, file: File): void {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  act(() => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("AppInstallModal", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("keeps the submit button disabled until a zip is chosen", () => {
    act(() => root.render(
      <I18nProvider>
        <AppInstallModal open onClose={vi.fn()} onInstall={vi.fn()} />
      </I18nProvider>
    ));

    const submit = container.querySelector("[data-app-install-submit]") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    selectFile(container, new File(["x"], "notes.txt", { type: "text/plain" }));
    expect(container.textContent).toContain("zip");
    expect(submit.disabled).toBe(true);
  });

  it("uploads the chosen zip and reports the installed app", async () => {
    const onInstall = vi.fn(async () => "uploaded");
    const onInstalled = vi.fn();
    const onClose = vi.fn();

    act(() => root.render(
      <I18nProvider>
        <AppInstallModal open onClose={onClose} onInstall={onInstall} onInstalled={onInstalled} />
      </I18nProvider>
    ));

    const file = new File(["PK"], "demo.zip", { type: "application/zip" });
    selectFile(container, file);

    const submit = container.querySelector("[data-app-install-submit]") as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    await act(async () => submit.click());
    await act(async () => undefined);

    expect(onInstall).toHaveBeenCalledWith(file);
    expect(onInstalled).toHaveBeenCalledWith("uploaded");
    expect(onClose).toHaveBeenCalled();
  });

  it("shows the agent's message when the install fails", async () => {
    const onClose = vi.fn();

    act(() => root.render(
      <I18nProvider>
        <AppInstallModal
          open
          onClose={onClose}
          onInstall={vi.fn(async () => { throw new Error("应用包根目录缺少 app.json"); })}
        />
      </I18nProvider>
    ));

    selectFile(container, new File(["PK"], "demo.zip", { type: "application/zip" }));
    const submit = container.querySelector("[data-app-install-submit]") as HTMLButtonElement;
    await act(async () => submit.click());
    await act(async () => undefined);

    expect(container.textContent).toContain("应用包根目录缺少 app.json");
    expect(onClose).not.toHaveBeenCalled();
  });
});
