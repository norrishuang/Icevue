import { useMemo, useState } from "react";
import { Camera, History } from "lucide-react";
import { formatDate } from "../format";
import { parentSnapshotId, snapshotId } from "../snapshots";
import type { SchemaVersionPair, SnapshotInfo, TableDetail } from "../types";
import { EmptyState, Pagination } from "./Common";
import { MetadataHistory } from "./MetadataHistory";
import { SnapshotReferences } from "./SnapshotReferences";

interface TimelineEvent {
  key: string;
  id: string;
  time: number;
  previousId: string | null;
  switched: boolean;
  created: boolean;
  returned: boolean;
}

function tableTimeline(table: TableDetail, snapshots: Map<string, SnapshotInfo>): TimelineEvent[] {
  const seen = new Set<string>();
  const creationShown = new Set<string>();
  const events: TimelineEvent[] = [];
  let previousId: string | null = null;

  for (const [index, entry] of (table.snapshot_log ?? []).entries()) {
    const id = entry.snapshot_id;
    const previous = previousId === null ? undefined : snapshots.get(previousId);
    const priorParentId = previous ? parentSnapshotId(previous) : null;
    const created = snapshots.get(id)?.timestamp_ms === entry.timestamp_ms && !creationShown.has(id);
    if (created) creationShown.add(id);
    events.push({
      key: `switch-${index}`,
      id,
      time: entry.timestamp_ms,
      previousId,
      switched: true,
      created,
      returned: previousId !== id && (seen.has(id) || priorParentId === id),
    });
    seen.add(id);
    previousId = id;
  }

  // Metadata can retain creation events for branch snapshots absent from the current-snapshot log.
  for (const [id, snapshot] of [...snapshots].reverse()) {
    if (creationShown.has(id)) continue;
    events.push({
      key: `created-${id}`,
      id,
      time: snapshot.timestamp_ms,
      previousId: parentSnapshotId(snapshot),
      switched: false,
      created: true,
      returned: false,
    });
  }
  // Keep the order of pointer changes when commit timestamps are identical.
  return events.reverse().sort((a, b) => b.time - a.time || Number(b.switched) - Number(a.switched));
}

const PAGE_SIZE = 20;

type HistoryFilter = "all" | "switches" | "creation" | "metadata";

export function TimelineTab({ catalogId, table, onOpenSnapshot, onOpenSchema, onCompareSchemas }: {
  catalogId: string;
  table: TableDetail;
  onOpenSnapshot: (id: string) => void;
  onOpenSchema: (id: number) => void;
  onCompareSchemas: (pair: SchemaVersionPair) => void;
}) {
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [page, setPage] = useState(1);
  const snapshots = useMemo(
    () => new Map(table.snapshots.map((snapshot) => [snapshotId(snapshot), snapshot])),
    [table.snapshots],
  );
  const events = useMemo(() => tableTimeline(table, snapshots), [table, snapshots]);
  const schemaIds = useMemo(() => new Set(table.schemas.map((schema) => schema.schema_id)), [table.schemas]);
  const visible = events.filter((event) => filter === "all" || (
    filter === "switches" ? event.switched : event.created
  ));
  const activePage = Math.min(page, Math.max(1, Math.ceil(visible.length / PAGE_SIZE)));
  const canShowLog = Boolean(table.snapshot_log?.length);

  return (
    <div className="tab-content table-timeline">
      <SnapshotReferences table={table} onOpenSnapshot={onOpenSnapshot} />
      <div className="table-toolbar timeline-toolbar">
        <div className="toolbar-title"><History size={17} /><strong>Table changes</strong></div>
        <label className="select-control">
          <span>Show</span>
          <select value={filter} onChange={(event) => {
            setFilter(event.target.value as HistoryFilter);
            setPage(1);
          }}>
            <option value="all">All snapshot events</option>
            <option value="switches">Current snapshot changes</option>
            <option value="creation">Snapshot creation</option>
            <option value="metadata">Metadata commits</option>
          </select>
        </label>
      </div>
      {filter !== "metadata" && !canShowLog && visible.length > 0 && (
        <p className="muted timeline-note">Current-snapshot history is unavailable for this table.</p>
      )}
      {filter === "metadata" ? <MetadataHistory catalogId={catalogId} table={table} /> : visible.length === 0 ? (
        <EmptyState
          icon={<History size={25} />}
          title={filter === "switches" ? "No current snapshot history" : "No snapshot events"}
          detail={filter === "switches"
            ? "The table metadata contains no retained current-snapshot log entries."
            : "No retained snapshot events match this view."}
        />
      ) : (
        <>
          <ol className="timeline-events" role="list" aria-label="Table change events">
            {visible.slice((activePage - 1) * PAGE_SIZE, activePage * PAGE_SIZE).map((event) => {
              const snapshot = snapshots.get(event.id);
              const previousId = event.previousId;
              const priorSchema = previousId ? snapshots.get(previousId)?.schema_id : null;
              const schema = snapshot?.schema_id;
              const hasSchema = schema != null && schemaIds.has(schema);
              const date = new Date(event.time).toISOString();
              const Icon = event.switched ? History : Camera;
              const label = event.returned
                ? "Returned to earlier snapshot"
                : event.switched && event.created ? "Snapshot created and set current"
                : event.switched ? "Current snapshot changed" : "Snapshot created";

              return (
                <li className="timeline-event" key={event.key}>
                  <div className="timeline-event__title">
                    <Icon size={16} aria-hidden="true" />
                    <strong>{label}</strong>
                    {event.created && snapshot?.operation && (
                      <span className="type-badge">{snapshot.operation}</span>
                    )}
                    <time dateTime={date} title={date}>{formatDate(date, true)}</time>
                  </div>
                  <div className="timeline-event__snapshots">
                    {previousId && (
                      <>
                        <span>{event.switched ? "From" : "Parent"}</span>
                        {snapshots.has(previousId) ? (
                          <button type="button" className="snapshot-link mono"
                            aria-label={`Open ${event.switched ? "previous" : "parent"} snapshot ${previousId}`}
                            onClick={() => onOpenSnapshot(previousId)}>
                            {previousId}
                          </button>
                        ) : <code>{previousId}</code>}
                      </>
                    )}
                    <span>{event.switched && previousId ? "To" : "Snapshot"}</span>
                    {snapshot ? (
                      <button type="button" className="snapshot-link mono"
                        aria-label={`Open snapshot ${event.id}`}
                        onClick={() => onOpenSnapshot(event.id)}>
                        {event.id}
                      </button>
                    ) : <><code>{event.id}</code><small>Snapshot metadata unavailable</small></>}
                  </div>
                  {hasSchema && (
                    <div className="timeline-event__actions">
                      <button className="button" onClick={() => onOpenSchema(schema)}>
                        View schema {schema}
                      </button>
                      {priorSchema != null && priorSchema !== schema && schemaIds.has(priorSchema) && (
                        <button className="button"
                          onClick={() => onCompareSchemas({ fromId: priorSchema, toId: schema })}>
                          Compare snapshot schemas {priorSchema} → {schema}
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          <Pagination page={activePage} pageSize={PAGE_SIZE} total={visible.length} unit="events" onPage={setPage} />
        </>
      )}
    </div>
  );
}
