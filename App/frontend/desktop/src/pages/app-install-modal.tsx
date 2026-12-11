import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { FileArchive, Upload } from "lucide-react";
import { Button } from "../components/button.js";
import { Modal } from "../components/modal.js";
import { useTranslation } from "../i18n/use-translation.js";

export interface AppInstallModalProps {
  open: boolean;
  onClose: () => void;
  /** Uploads and installs the package, resolving with the installed app id. */
  onInstall: (file: File) => Promise<string>;
  onInstalled?: (appId: string) => void;
}

function isZipFile(file: File): boolean {
  return file.name.toLowerCase().endsWith(".zip");
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function AppInstallModal(props: AppInstallModalProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A reopened dialog must not show the previous attempt's file or error.
  useEffect(() => {
    if (!props.open) return;
    setFile(null);
    setError(null);
    setBusy(false);
    setDragging(false);
  }, [props.open]);

  function pick(next: File | null | undefined) {
    if (!next) return;
    if (!isZipFile(next)) {
      setFile(null);
      setError(t("appInstall.error.zipOnly"));
      return;
    }
    setFile(next);
    setError(null);
  }

  function handleInputChange(event: ChangeEvent<HTMLInputElement>) {
    pick(event.target.files?.[0]);
    event.target.value = "";
  }

  function handleDragOver(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    if (!busy) setDragging(true);
  }

  function handleDrop(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    pick(event.dataTransfer.files?.[0]);
  }

  async function handleInstall() {
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    try {
      const appId = await props.onInstall(file);
      props.onInstalled?.(appId);
      props.onClose();
    } catch (installError) {
      setError(installError instanceof Error ? installError.message : String(installError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={props.open}
      title={t("appInstall.title")}
      subtitle={t("appInstall.subtitle")}
      onClose={busy ? undefined : props.onClose}
      closeLabel={t("appInstall.close")}
      closeDisabled={busy}
      className="app-install-modal"
      footer={(
        <>
          <Button variant="ghost" type="button" disabled={busy} onClick={props.onClose}>
            {t("appInstall.cancel")}
          </Button>
          <Button
            variant="primary"
            type="button"
            data-app-install-submit
            disabled={!file || busy}
            onClick={() => void handleInstall()}
          >
            {busy ? t("appInstall.installing") : t("appInstall.install")}
          </Button>
        </>
      )}
    >
      <div data-app-install-modal>
        <button
          type="button"
          data-app-install-dropzone
          className={`app-install-dropzone${dragging ? " is-dragging" : ""}`}
          disabled={busy}
          onClick={() => inputRef.current?.click()}
          onDragOver={handleDragOver}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
        >
          <Upload size={20} aria-hidden="true" />
          <span className="app-install-dropzone-title">{t("appInstall.dropzone")}</span>
          <span className="app-install-dropzone-hint">{t("appInstall.dropzoneHint")}</span>
        </button>
        <input
          ref={inputRef}
          type="file"
          accept=".zip,application/zip,application/x-zip-compressed"
          style={{ display: "none" }}
          tabIndex={-1}
          aria-hidden="true"
          onChange={handleInputChange}
        />
        {file ? (
          <div className="app-install-file">
            <FileArchive size={14} aria-hidden="true" />
            <span className="app-install-file-name" title={file.name}>{file.name}</span>
            <span className="app-install-file-size">{formatFileSize(file.size)}</span>
          </div>
        ) : null}
        {busy ? (
          <p className="app-install-hint" data-app-install-hint>{t("appInstall.installingHint")}</p>
        ) : null}
        {error ? (
          <p className="app-install-error" role="alert">{error}</p>
        ) : null}
      </div>
    </Modal>
  );
}
