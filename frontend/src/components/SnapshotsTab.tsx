import { useId, useMemo, useState } from "react";
import { Camera, Filter, GitCommitHorizontal } from "lucide-react";
import { formatBytes, formatDate, formatNumber } from "../format";
import { snapshotId } from "../snapshots";
import type { SnapshotInfo, TableDetail } from "../types";
import { EmptyState } from "./Common";
import { FileSizeChart } from "./FileSizeChart";
import { SnapshotChanges } from "./SnapshotChanges";
import { SnapshotCompare } from "./SnapshotCompare";
import { SnapshotTrends } from "./SnapshotTrends";

function rewriteFiles(
  operation: string | null,
  summary: Record<string, string>,
): string {
  if (operation !== "replace") return "—";
  const input = formatNumber(summary["deleted-data-files"]);
  const output = formatNumber(summary["added-data-files"]);
  if (input === "—" && output === "—") return "—";
  return `${input} → ${output}`;
}

const ALL_OPERATIONS = "__all__";
const UNKNOWN_OPERATION = "__unknown__";
// Common Iceberg operations are listed first; any other values follow alphabetically.
const KNOWN_OPERATIONS = ["append", "replace", "overwrite", "delete"];

function operationValue(snapshot: SnapshotInfo): string {
  return snapshot.operation || UNKNOWN_OPERATION;
}

function operationLabel(value: string): string {
  if (value === UNKNOWN_OPERATION) return "Unknown";
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function plural(count: number): string {
  return count === 1 ? "snapshot" : "snapshots";
}

function operationOptions(snapshots: SnapshotInfo[]): string[] {
  const values = [...new Set(snapshots.map(operationValue))];
  const rank = (value: string) => {
    if (value === UNKNOWN_OPERATION) return KNOWN_OPERATIONS.length + 1;
    const index = KNOWN_OPERATIONS.indexOf(value);
    return index === -1 ? KNOWN_OPERATIONS.length : index;
  };
  return values.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function SnapshotsTab({ catalogId, table, focusedId, showFileChanges, onShowHistory, onOpenSchema }: {
  catalogId: string;
  table: TableDetail;
  focusedId?: string;
  showFileChanges?: boolean;
  onShowHistory: () => void;
  onOpenSchema: (id: number) => void;
}) {
  const filterId = useId();
  // The filter is scoped to one catalog table, so switching tables starts from all operations.
  const scope = `${catalogId}\u0000${table.identifier}`;
  const [filter, setFilter] = useState({ scope, operation: ALL_OPERATIONS });
  const [expanded, setExpanded] = useState<{ scope: string; snapshotId: string } | null>(
    showFileChanges && focusedId !== undefined ? { scope, snapshotId: focusedId } : null,
  );
  const options = useMemo(() => operationOptions(table.snapshots), [table.snapshots]);
  const operation =
    filter.scope === scope && options.includes(filter.operation) ? filter.operation : ALL_OPERATIONS;
  if (operation !== filter.operation || filter.scope !== scope) {
    // Fall back to all operations when the table changes or a refresh removes the selection.
    setFilter({ scope, operation });
  }
  const visible = useMemo(
    () => focusedId !== undefined
      ? table.snapshots.filter((snapshot) => snapshotId(snapshot) === focusedId)
      : operation === ALL_OPERATIONS
        ? table.snapshots
        : table.snapshots.filter((snapshot) => operationValue(snapshot) === operation),
    [focusedId, operation, table.snapshots],
  );

  if (!table.snapshots.length && focusedId === undefined) {
    return (
      <EmptyState
        icon={<Camera size={25} />}
        title="No snapshots"
        detail="The table does not contain snapshot history."
      />
    );
  }

  return (
    <div className="tab-content snapshot-list">
      {focusedId === undefined && (
        <>
          {table.format_version <= 2 && table.snapshots.length > 1 && (
            <SnapshotCompare key={scope} catalogId={catalogId} table={table} />
          )}
          <SnapshotTrends snapshots={table.snapshots} />
          <FileSizeChart catalogId={catalogId} table={table} />
        </>
      )}
      <div className="table-toolbar snapshot-toolbar">
        <div className="toolbar-title">
          <Filter size={17} />
          <strong>{focusedId === undefined ? "Snapshot history" : "Snapshot details"}</strong>
          {focusedId === undefined && <span id={`${filterId}-count`} aria-live="polite">
            {visible.length === table.snapshots.length
              ? `${formatNumber(table.snapshots.length)} ${plural(table.snapshots.length)}`
              : `${formatNumber(visible.length)} of ${formatNumber(table.snapshots.length)} ${plural(table.snapshots.length)}`}
          </span>}
        </div>
        {focusedId !== undefined ? (
          <button className="button" onClick={onShowHistory}>Show snapshot history</button>
        ) : <label className="select-control" htmlFor={filterId}>
          <span>Operation</span>
          <select
            id={filterId}
            value={operation}
            aria-describedby={`${filterId}-count`}
            onChange={(event) => setFilter({ scope, operation: event.target.value })}
          >
            <option value={ALL_OPERATIONS}>All operations</option>
            {options.map((value) => (
              <option key={value} value={value}>
                {operationLabel(value)}
              </option>
            ))}
          </select>
        </label>}
      </div>
      {!visible.length && (
        <EmptyState
          title={focusedId === undefined ? "No matching snapshots" : "Snapshot unavailable"}
          detail={focusedId === undefined
            ? `No snapshots match the ${operationLabel(operation)} operation.`
            : `Snapshot ${focusedId} is no longer retained.`}
        />
      )}
      <div className="snapshot-history">
        {visible.map((snapshot) => {
          const id = snapshotId(snapshot);
          const isExpanded = expanded?.scope === scope && expanded.snapshotId === id;
          const schema = snapshot.schema_id;
          const hasSchema = schema != null && table.schemas.some((version) => version.schema_id === schema);
          return (
            <article
              className={[
                "snapshot",
                snapshot.current && "snapshot--current",
                snapshot.operation === "replace" && "snapshot--replace",
              ]
                .filter(Boolean)
                .join(" ")}
              key={id}
            >
              <div className="snapshot__rail">
                <span><GitCommitHorizontal size={15} /></span>
              </div>
              <div className="snapshot__body">
                <header>
                  <div>
                    <strong>{snapshot.operation ?? "unknown"}</strong>
                    {snapshot.current && <span className="current-badge">Current</span>}
                  </div>
                  <time>{formatDate(snapshot.timestamp)}</time>
                </header>
                <div className="snapshot__id">
                  <span>Snapshot</span>
                  <code>{id}</code>
                  {snapshot.sequence_number !== null && <span>Sequence {snapshot.sequence_number}</span>}
                </div>
                <div className="snapshot__stats">
                  <span className="snapshot-stat--added">
                    <small>Added files</small>
                    <strong>{formatNumber(snapshot.summary["added-data-files"])}</strong>
                  </span>
                  <span className="snapshot-stat--removed" title="Data files removed from this snapshot">
                    <small>Removed files</small>
                    <strong>{formatNumber(snapshot.summary["deleted-data-files"])}</strong>
                  </span>
                  <span title="For replace snapshots: input files removed → output files added">
                    <small>Rewrite in → out</small>
                    <strong>{rewriteFiles(snapshot.operation, snapshot.summary)}</strong>
                  </span>
                  <span>
                    <small>Total files</small>
                    <strong>{formatNumber(snapshot.summary["total-data-files"])}</strong>
                  </span>
                  <span
                    className="snapshot-stat--added"
                    title="Records contained in data files added by this snapshot"
                  >
                    <small>Rows in added files</small>
                    <strong>{formatNumber(snapshot.summary["added-records"])}</strong>
                  </span>
                  <span
                    className="snapshot-stat--removed"
                    title="Records contained in data files removed by this snapshot"
                  >
                    <small>Rows in removed files</small>
                    <strong>{formatNumber(snapshot.summary["deleted-records"])}</strong>
                  </span>
                  <span>
                    <small>Total records</small>
                    <strong>{formatNumber(snapshot.summary["total-records"])}</strong>
                  </span>
                  <span>
                    <small>Total size</small>
                    <strong>{formatBytes(snapshot.summary["total-files-size"])}</strong>
                  </span>
                </div>
                <div className="snapshot__actions">
                  <button
                    type="button"
                    className="button"
                    aria-expanded={isExpanded}
                    onClick={() => setExpanded(isExpanded ? null : { scope, snapshotId: id })}
                  >
                    {isExpanded ? "Hide file changes" : "View file changes"}
                  </button>
                  {hasSchema && (
                    <button className="button" onClick={() => onOpenSchema(schema)}>
                      View schema {schema}
                    </button>
                  )}
                </div>
                {isExpanded && (
                  <SnapshotChanges catalogId={catalogId} table={table} snapshotId={id} />
                )}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
