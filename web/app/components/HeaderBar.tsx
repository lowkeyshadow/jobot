import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { RadarTelemetry } from "../db/queries";
import { formatRelativeTime } from "../lib/format";
import {
  formatRadarSummary,
  type Radar,
  type RadarView,
  type ThemeMode,
} from "../lib/radars";

export interface HeaderUser {
  id: string;
  name: string;
  email: string;
  avatarUrl: string;
}

interface HeaderBarProps {
  telemetry: RadarTelemetry;
  radars: Radar[];
  activeRadarId: string | null;
  canSaveRadar: boolean;
  view: RadarView;
  savedCount: number;
  hiddenCount: number;
  theme: ThemeMode;
  user?: HeaderUser | null;
  isNavigating?: boolean;
  isNavigatingProfile?: boolean;
  onSelectRadar: (id: string) => void;
  onSaveRadar: () => void;
  onDeleteRadar: (id: string) => void;
  onViewChange: (view: RadarView) => void;
  onClearHidden: () => void;
  onToggleTheme: () => void;
}

const VIEW_TABS: Array<{ id: RadarView; label: string }> = [
  { id: "all", label: "All" },
  { id: "saved", label: "Saved" },
  { id: "hidden", label: "Hidden" },
];

export function HeaderBar({
  telemetry,
  radars,
  activeRadarId,
  canSaveRadar,
  view,
  savedCount,
  hiddenCount,
  theme,
  user = null,
  isNavigating = false,
  isNavigatingProfile = false,
  onSelectRadar,
  onSaveRadar,
  onDeleteRadar,
  onViewChange,
  onClearHidden,
  onToggleTheme,
}: HeaderBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const headerRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const starterRadars = radars.filter((radar) => radar.builtin);
  const customRadars = radars.filter((radar) => !radar.builtin);
  const activeRadar =
    radars.find((radar) => radar.id === activeRadarId) ?? null;

  useEffect(() => {
    const header = headerRef.current;
    const root = document.documentElement;
    if (!header) {
      root.style.setProperty("--header-h", "49px");
      return;
    }
    const updateHeight = () => {
      const measured = Math.ceil(header.getBoundingClientRect().height);
      root.style.setProperty("--header-h", `${measured > 0 ? measured : 49}px`);
    };
    updateHeight();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(updateHeight);
    observer.observe(header);
    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) {
      setConfirmDeleteId(null);
      return;
    }

    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
        setConfirmDeleteId(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        if (confirmDeleteId !== null) {
          setConfirmDeleteId(null);
          return;
        }
        setMenuOpen(false);
      }
    };

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen, confirmDeleteId]);

  const selectAndClose = (id: string) => {
    onSelectRadar(id);
    setConfirmDeleteId(null);
    setMenuOpen(false);
  };

  return (
    <header
      ref={headerRef}
      className="sticky top-0 z-30 border-b border-hairline bg-surface/95 backdrop-blur"
    >
      <div className="mx-auto flex w-full max-w-[1600px] flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2 sm:px-5">
        <div className="flex items-baseline gap-2">
          <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.28em] text-accent">
            Jobot
          </span>
          <span className="text-[11px] uppercase tracking-[0.2em] text-muted">
            Radar
          </span>
        </div>

        <div
          aria-label="Radar telemetry"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums text-muted"
        >
          <span suppressHydrationWarning className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${
                telemetry.lastIngestAt ? "bg-fresh" : "bg-warn"
              }`}
            />
            {telemetry.lastIngestAt
              ? `ingest ${formatRelativeTime(telemetry.lastIngestAt)}`
              : "no ingest yet"}
          </span>
          <span>{telemetry.activeJobs.toLocaleString("en-US")} active</span>
          <span>
            {telemetry.activeSources}/{telemetry.totalSources} sources
          </span>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div ref={menuRef} className="relative">
            <button
              type="button"
              aria-label="Saved filter presets (Radars)"
              aria-expanded={menuOpen}
              aria-haspopup="listbox"
              onClick={() => setMenuOpen((open) => !open)}
              className={`flex h-8 items-center gap-1.5 rounded-md border px-2 font-mono text-[11px] outline-none focus:border-accent ${
                activeRadar
                  ? "border-accent bg-accent-soft text-accent"
                  : "border-hairline bg-surface-1 text-muted hover:bg-surface-hover hover:text-heading"
              }`}
            >
              <span className="max-w-[10rem] truncate">
                {activeRadar ? activeRadar.name : "Presets"}
              </span>
              {isNavigating ? (
                <span aria-hidden="true" className="animate-pulse text-accent">
                  …
                </span>
              ) : (
                <span aria-hidden="true" className="text-muted">
                  ▾
                </span>
              )}
            </button>

            {menuOpen ? (
              <div
                role="listbox"
                aria-label="Saved filter presets"
                className="absolute right-0 z-40 mt-1 w-64 rounded-md border border-hairline bg-surface-1 p-1 shadow-lg"
              >
                {activeRadar ? (
                  <button
                    type="button"
                    onClick={() => selectAndClose("")}
                    className="flex w-full items-center rounded px-2 py-1.5 text-left font-mono text-[11px] text-muted hover:bg-surface-hover hover:text-heading"
                  >
                    Clear active preset
                  </button>
                ) : null}

                <div className="px-2 pb-1 pt-1.5 font-mono text-[10px] uppercase tracking-wide text-muted">
                  Starter presets
                </div>
                {starterRadars.map((radar) => {
                  const active = activeRadar?.id === radar.id;
                  return (
                    <button
                      key={radar.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onClick={() => selectAndClose(radar.id)}
                      className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left ${
                        active
                          ? "bg-accent-soft text-accent"
                          : "text-heading hover:bg-surface-hover"
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-[12px] font-medium">
                          {radar.name}
                        </span>
                        <span className="block truncate font-mono text-[10px] text-muted">
                          {formatRadarSummary(radar.filters)}
                        </span>
                      </span>
                      {active ? (
                        <span aria-hidden="true" className="font-mono text-accent">
                          ✓
                        </span>
                      ) : null}
                    </button>
                  );
                })}

                {customRadars.length > 0 ? (
                  <>
                    <div className="mt-1 border-t border-hairline px-2 pb-1 pt-1.5 font-mono text-[10px] uppercase tracking-wide text-muted">
                      Saved presets
                    </div>
                    {customRadars.map((radar) => {
                      const active = activeRadar?.id === radar.id;
                      return (
                        <div
                          key={radar.id}
                          className={`flex items-center gap-1 rounded ${
                            active ? "bg-accent-soft" : "hover:bg-surface-hover"
                          }`}
                        >
                          <button
                            type="button"
                            role="option"
                            aria-selected={active}
                            onClick={() => selectAndClose(radar.id)}
                            className={`flex min-w-0 flex-1 flex-col px-2 py-1.5 text-left ${
                              active ? "text-accent" : "text-heading"
                            }`}
                          >
                            <span className="block truncate text-[12px] font-medium">
                              {radar.name}
                            </span>
                            <span className="block truncate font-mono text-[10px] text-muted">
                              {formatRadarSummary(radar.filters)}
                            </span>
                          </button>
                          {confirmDeleteId === radar.id ? (
                            <div className="mr-1 flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                aria-label={`Confirm delete ${radar.name}`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setConfirmDeleteId(null);
                                  onDeleteRadar(radar.id);
                                }}
                                className="h-6 rounded border border-danger bg-surface-1 px-1.5 font-mono text-[10px] font-medium text-danger hover:bg-surface-hover"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                aria-label={`Cancel delete ${radar.name}`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setConfirmDeleteId(null);
                                }}
                                className="flex h-6 w-6 items-center justify-center rounded border border-hairline bg-surface-1 font-mono text-[11px] text-muted hover:bg-surface-hover hover:text-heading"
                              >
                                ×
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              aria-label={`Delete ${radar.name}`}
                              title="Delete saved preset"
                              onClick={(event) => {
                                event.stopPropagation();
                                setConfirmDeleteId(radar.id);
                              }}
                              className="mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded border border-hairline bg-surface-1 font-mono text-[11px] text-muted hover:bg-surface-hover hover:text-danger"
                            >
                              ×
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </>
                ) : null}
              </div>
            ) : null}
          </div>

          {canSaveRadar ? (
            <button
              type="button"
              onClick={onSaveRadar}
              className="h-8 rounded-md border border-accent bg-accent-soft px-2.5 font-mono text-[11px] font-medium text-accent hover:bg-accent hover:text-accent-fg"
            >
              Save Radar
            </button>
          ) : null}

          <div
            role="tablist"
            aria-label="Job view"
            className="flex h-8 items-center rounded-md border border-hairline bg-surface-1 p-0.5"
          >
            {VIEW_TABS.map((tab) => {
              const count =
                tab.id === "saved"
                  ? savedCount
                  : tab.id === "hidden"
                    ? hiddenCount
                    : null;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={view === tab.id}
                  onClick={() => onViewChange(tab.id)}
                  className={`flex h-7 items-center gap-1 rounded px-2 font-mono text-[11px] ${
                    view === tab.id
                      ? "bg-surface-2 text-heading"
                      : "text-muted hover:text-heading"
                  }`}
                >
                  {tab.label}
                  {count != null ? (
                    <span className="tabular-nums text-muted">{count}</span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {view === "hidden" && hiddenCount > 0 ? (
            <button
              type="button"
              onClick={onClearHidden}
              className="h-8 rounded-md border border-hairline bg-surface-1 px-2 font-mono text-[11px] text-muted hover:bg-surface-hover hover:text-heading"
            >
              Clear hidden
            </button>
          ) : null}

          {user ? (
            <Link
              to="/profile"
              prefetch="intent"
              aria-busy={isNavigatingProfile}
              aria-label={`Open profile for ${userLabel(user)}`}
              className={`flex h-8 max-w-[12rem] items-center gap-1.5 rounded-full border pl-1 pr-2.5 text-[11px] text-heading hover:bg-surface-hover ${
                isNavigatingProfile
                  ? "border-accent bg-accent-soft opacity-80"
                  : "border-hairline bg-surface-1"
              }`}
            >
              {user.avatarUrl ? (
                <img
                  src={user.avatarUrl}
                  alt=""
                  className="h-6 w-6 shrink-0 rounded-full border border-hairline object-cover"
                />
              ) : (
                <span
                  aria-hidden="true"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-accent bg-accent-soft font-mono text-[10px] font-semibold text-accent"
                >
                  {userInitials(user)}
                </span>
              )}
              <span className="truncate font-medium">{userLabel(user)}</span>
              {isNavigatingProfile ? (
                <span aria-hidden="true" className="animate-pulse font-mono text-accent">
                  …
                </span>
              ) : null}
            </Link>
          ) : (
            <a
              href="/auth/google"
              title="Sign in to sync radars, match scoring, resume fit, and pipeline"
              className="flex h-8 items-center rounded-md border border-accent bg-accent-soft px-2.5 font-mono text-[11px] font-medium text-accent hover:bg-accent hover:text-accent-fg"
            >
              Sign in
            </a>
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
            className="h-8 rounded-md border border-hairline bg-surface-1 px-2 font-mono text-[11px] text-muted hover:bg-surface-hover hover:text-heading"
          >
            {theme === "dark" ? "Light" : "Dark"}
          </button>
        </div>
      </div>
    </header>
  );
}

function userLabel(user: HeaderUser): string {
  const name = user.name.trim();
  return name.length > 0 ? name : user.email;
}

function userInitials(user: HeaderUser): string {
  const source = user.name.trim() || user.email;
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  const initials = parts
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
  return initials || "?";
}
