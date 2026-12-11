import { ChevronDown, LayoutGrid, Plus, Puzzle } from "lucide-react";
import type { ReactNode } from "react";
import type { AppHostSummary } from "@memmy/local-api-contracts";
import { useTranslation } from "../i18n/use-translation.js";

export interface AppsSidebarSectionProps {
  apps: AppHostSummary[];
  activeAppId: string | null;
  loading?: boolean;
  error?: string | null;
  /** Mirrors the project section: the header collapses the whole list. */
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  onOpen: (appId: string) => void;
  onRetry: () => void;
  /** Opens the "add app" upload dialog. Omitted only in tests and read-only hosts. */
  onAddApp?: () => void;
}

function statusColor(state: AppHostSummary["state"]): string {
  if (state === "ready") return "var(--color-status-success)";
  if (state === "starting") return "var(--color-status-warning)";
  if (state === "failed" || state === "missing_credentials") return "var(--color-status-error)";
  return "var(--color-text-ink)";
}

export function AppsSidebarSection(props: AppsSidebarSectionProps) {
  const { t } = useTranslation();
  const visibleApps = props.apps.filter((app) => app.hasUi);
  const collapsed = Boolean(props.collapsed);

  // Same structure as the project section: a toggle row whose bare "+" action
  // fades in on hover, then a collapsible body with a single quiet empty line.
  const header = (
    <div
      className="app-frame-task-section-header app-frame-task-section-header--toggle apps-sidebar-header"
      onClick={props.onToggleCollapsed}
    >
      <button
        type="button"
        className="app-frame-task-section-header__trigger"
        aria-expanded={!collapsed}
      >
        <span className="app-frame-task-section-header__title apps-sidebar-title min-w-0">
          <span className="apps-sidebar-title-icon shrink-0" aria-hidden="true">
            <LayoutGrid size={16} />
          </span>
          <span className="truncate">{t("appFrame.apps.title")}</span>
          <ChevronDown
            size={14}
            aria-hidden="true"
            className={`app-frame-task-section-header__toggle-icon shrink-0${collapsed ? " is-collapsed" : ""}`}
          />
        </span>
      </button>
      {props.onAddApp ? (
        <div
          className="app-frame-task-section-header__trailing"
          onClick={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            data-apps-add
            aria-label={t("appFrame.apps.add")}
            title={t("appFrame.apps.add")}
            onClick={props.onAddApp}
            className="app-frame-task-section-action"
          >
            <Plus size={14} />
          </button>
        </div>
      ) : null}
    </div>
  );

  const body = (children: ReactNode) => (
    <div
      className={`app-frame-collapsible${collapsed ? " is-collapsed" : ""}`}
      aria-hidden={collapsed || undefined}
    >
      <div className="app-frame-collapsible__inner">
        <div className="app-frame-task-section-body apps-sidebar-body">{children}</div>
      </div>
    </div>
  );

  const errorBlock = props.error ? (
    <div className="apps-sidebar-error">
      <div className="apps-sidebar-error__row">
        <span className="apps-sidebar-error__text">{props.error}</span>
        <button
          type="button"
          data-apps-retry
          className="apps-sidebar-retry"
          onClick={props.onRetry}
        >
          {t("appFrame.apps.retry")}
        </button>
      </div>
      <div className="apps-sidebar-error__hint">{t("appFrame.apps.loadFailed")}</div>
    </div>
  ) : null;

  if (props.loading) {
    return (
      <section className="app-frame-task-section apps-sidebar-section">
        {header}
        {body(
          <div className="apps-sidebar-skeleton-group" aria-hidden="true">
            {[0, 1].map((row) => (
              <div key={row} className="apps-sidebar-skeleton animate-pulse" />
            ))}
          </div>
        )}
      </section>
    );
  }

  if (props.error && !visibleApps.length) {
    return (
      <section className="app-frame-task-section apps-sidebar-section">
        {header}
        {body(errorBlock)}
      </section>
    );
  }

  if (!visibleApps.length) {
    return (
      <section className="app-frame-task-section apps-sidebar-section">
        {header}
        {body(<div className="app-frame-task-empty">{t("appFrame.apps.empty")}</div>)}
      </section>
    );
  }

  return (
    <section className="app-frame-task-section apps-sidebar-section">
      {header}
      {body(
        <>
          {errorBlock}
          {visibleApps.map((app) => {
            const disabled = app.state === "disabled";
            const active = app.id === props.activeAppId;
            return (
              <button
                key={app.id}
                type="button"
                data-app-id={app.id}
                disabled={disabled}
                title={app.error ?? undefined}
                aria-current={active ? "page" : undefined}
                onClick={() => props.onOpen(app.id)}
                className={`apps-sidebar-row${active ? " apps-sidebar-row--active" : ""}`}
              >
                <span className="apps-sidebar-row__icon shrink-0" aria-hidden="true">
                  <Puzzle size={16} />
                </span>
                <span className="min-w-0 flex-1 truncate text-left">{app.name}</span>
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{
                    backgroundColor: statusColor(app.state),
                    opacity: app.state === "disabled" ? 0.35 : 1
                  }}
                />
              </button>
            );
          })}
        </>
      )}
    </section>
  );
}
