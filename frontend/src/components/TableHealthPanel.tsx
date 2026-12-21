import { useEffect, useId, useRef, useState } from "react";
import { Activity } from "lucide-react";
import { getTableHealth } from "../api";
import { formatBytes, formatDate, formatNumber } from "../format";
import { parentSnapshotId, snapshotId } from "../snapshots";
import type { SnapshotInfo, TableDetail, TableHealth } from "../types";
import { ErrorState, LoadingState, PartitionLabel, partitionName } from "./Common";
import { SmallFiles } from "./SmallFiles";

const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });

function latestReplace(snapshots: SnapshotInfo[], current: SnapshotInfo | undefined) {
  const byId = new Map(snapshots.map((snapshot) => [snapshotId(snapshot), snapshot]));
  const seen = new Set<string>();
  let snapshot = current;
  while (snapshot) {
    const id = snapshotId(snapshot);
    if (seen.has(id)) break;
    if (snapshot.operation === "replace") return snapshot;
    seen.add(id);
    const parent = parentSnapshotId(snapshot);
    snapshot = parent !== null ? byId.get(parent) : undefined;
  }
}

function count(summary: Record<string, string>, field: string): number | null {
  const value = summary[field];
  const number = Number(value);
  return /^\d+$/.test(value) && Number.isSafeInteger(number) ? number : null;
}

function ReplaceSummary({ snapshot }: { snapshot: SnapshotInfo }) {
  const removed = count(snapshot.summary, "deleted-data-files");
  const added = count(snapshot.summary, "added-data-files");
  const net = removed !== null && added !== null ? added - removed : null;
  return (
    <span>
      {formatNumber(removed)} removed · {formatNumber(added)} added
      {net !== null && (net === 0
        ? " · No net change"
        : ` · ${formatNumber(Math.abs(net))} ${net < 0 ? "fewer" : "more"} data files`)}
    </span>
  );
}

export function TableHealthPanel({ catalogId, table, onOpenSnapshot }: {
  catalogId: string;
  table: TableDetail;
  onOpenSnapshot: (id: string, showFileChanges?: boolean) => void;
}) {
  const current = table.snapshots.find((snapshot) => snapshot.current);
  const id = current ? snapshotId(current) : null;
  const replace = latestReplace(table.snapshots, current);
  const [health, setHealth] = useState<TableHealth | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [partition, setPartition] = useState<number | null | undefined>();
  const panelId = useId();
  const diagnosticsRef = useRef<HTMLDivElement>(null);
  const { namespace, name } = table;

  useEffect(() => {
    if (id === null) return;
    const controller = new AbortController();
    getTableHealth(catalogId, { namespace, name }, id, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setHealth(result);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : "Unable to read snapshot metrics");
        }
      });
    return () => controller.abort();
  }, [catalogId, namespace, name, id, retry]);

  useEffect(() => {
    if (partition !== undefined) diagnosticsRef.current?.focus();
  }, [partition]);

  const diagnosticsOpen = partition !== undefined;
  const topPartition = health?.top_partition;
  const supportsFileChanges = table.format_version <= 2;

  return (
    <section className="panel overview-grid__wide table-health" aria-label="Table health">
      <header className="panel__header">
        <div><h2>Table health</h2><p>Current snapshot and recent activity</p></div>
        <Activity size={18} aria-hidden="true" />
      </header>
      <div className="table-health__body">
        <dl className="table-health__metrics">
          <div><dt>Last metadata commit</dt><dd>{formatDate(table.last_updated)}</dd></div>
          {health && (
            <>
              <div>
                <dt>Small data files</dt>
                <dd>{health.data_file_count ? percent.format(health.small_file_count / health.data_file_count) : "—"}</dd>
                <dd className="muted">
                  {formatNumber(health.small_file_count)} of {formatNumber(health.data_file_count)} below {formatBytes(health.threshold_bytes)}
                </dd>
              </div>
              <div>
                <dt>Delete files</dt><dd>{formatNumber(health.delete_file_count)}</dd>
                <dd className="muted">{formatBytes(health.delete_file_bytes)} on disk</dd>
              </div>
              <div><dt>Manifests</dt><dd>{formatNumber(health.manifest_count)}</dd></div>
            </>
          )}
        </dl>
        {id === null && <p className="muted">File metrics become available after the first snapshot.</p>}
        {id !== null && !health && !error && <LoadingState label="Reading snapshot manifests" />}
        {error && (
          <ErrorState title="Snapshot metrics unavailable" message={error} onRetry={() => {
            setError("");
            setRetry((value) => value + 1);
          }} />
        )}

        {topPartition && (
          <div className="table-health__finding">
            <div>
              <strong>Most small files in a partition</strong>
              <PartitionLabel partition={topPartition} />
              <span className="muted">
                {formatNumber(topPartition.small_file_count)} of {formatNumber(topPartition.data_file_count)} data files
              </span>
            </div>
            <div className="table-health__actions">
              <button className="button"
                aria-label={`Inspect small files in ${partitionName(topPartition.values)}`}
                aria-controls={diagnosticsOpen ? panelId : undefined}
                onClick={() => setPartition(topPartition.index)}>
                Inspect small files
              </button>
              <button className="button" aria-controls={diagnosticsOpen ? panelId : undefined}
                onClick={() => setPartition(null)}>Rank partitions</button>
            </div>
          </div>
        )}
        {diagnosticsOpen && health && (
          <div id={panelId} ref={diagnosticsRef} tabIndex={-1} className="table-health__diagnostics">
            <button className="button" onClick={() => setPartition(undefined)}>Close small-file diagnostics</button>
            <SmallFiles
              key={partition ?? "partitions"}
              catalogId={catalogId}
              table={table}
              snapshotId={health.snapshot_id}
              initialPartition={partition}
              initialThreshold={health.threshold_bytes}
            />
          </div>
        )}
        {replace && (
          <div className="table-health__finding">
            <div>
              <strong>Latest replace on current lineage</strong>
              <span className="muted">{formatDate(replace.timestamp)}</span>
              <ReplaceSummary snapshot={replace} />
            </div>
            <button className="button" onClick={() => onOpenSnapshot(snapshotId(replace), supportsFileChanges)}>
              {supportsFileChanges ? "View replace file changes" : "View replace snapshot"}
            </button>
          </div>
        )}
        {id !== null && (
          <button className="button" onClick={() => onOpenSnapshot(id)}>View current snapshot</button>
        )}
      </div>
    </section>
  );
}
