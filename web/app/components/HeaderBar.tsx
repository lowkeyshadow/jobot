import type { RadarTelemetry } from "../db/queries";
import { formatRelativeTime } from "../lib/format";
import type { Radar, RadarView, ThemeMode } from "../lib/radars";

interface HeaderBarProps {
  telemetry: RadarTelemetry;
  radars: Radar[];
  activeRadarId: string | null;
  canSaveRadar: boolean;
  view: RadarView;
  savedCount: number;
  hiddenCount: number;
  theme: ThemeMode;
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
  onSelectRadar,
  onSaveRadar,
  onDeleteRadar,
  onViewChange,
  onClearHidden,
  onToggleTheme,
}: HeaderBarProps) {
  const starterRadars = radars.filter((radar) => radar.builtin);
  const customRadars = radars.filter((radar) => !radar.builtin);
  const activeRadar =
    radars.find((radar) => radar.id === activeRadarId) ?? null;

  return (
    <header className="sticky top-0 z-30 border-b border-hairline bg-surface/95 backdrop-blur">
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
          <span className="inline-flex items-center gap-1.5">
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
          <span>{telemetry.activeJobs} active</span>
          <span>
            {telemetry.activeSources}/{telemetry.totalSources} sources
          </span>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5">
            <span className="sr-only">Saved interest radar</span>
            <select
              aria-label="Saved interest radar"
              value={activeRadarId ?? ""}
              onChange={(event) => onSelectRadar(event.target.value)}
              className="h-8 rounded-md border border-hairline bg-surface-1 px-2 font-mono text-[11px] text-heading outline-none focus:border-accent"
            >
              <option value="">Radars</option>
              <optgroup label="Starter">
                {starterRadars.map((radar) => (
                  <option key={radar.id} value={radar.id}>
                    {radar.name}
                  </option>
                ))}
              </optgroup>
              {customRadars.length > 0 ? (
                <optgroup label="Saved">
                  {customRadars.map((radar) => (
                    <option key={radar.id} value={radar.id}>
                      {radar.name}
                    </option>
                  ))}
                </optgroup>
              ) : null}
            </select>
          </label>

          {activeRadar && !activeRadar.builtin ? (
            <button
              type="button"
              onClick={() => onDeleteRadar(activeRadar.id)}
              className="h-8 rounded-md border border-hairline bg-surface-1 px-2 font-mono text-[11px] text-muted hover:bg-surface-hover hover:text-heading"
            >
              Delete
            </button>
          ) : null}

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
