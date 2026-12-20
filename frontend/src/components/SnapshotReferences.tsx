import { GitBranch } from "lucide-react";
import { referenceSnapshotId, snapshotId } from "../snapshots";
import type { TableDetail } from "../types";
import { EmptyState } from "./Common";

export function SnapshotReferences({ table, onOpenSnapshot }: {
  table: TableDetail;
  onOpenSnapshot: (id: string) => void;
}) {
  const refs = Object.entries(table.refs);
  const retainedIds = new Set(table.snapshots.map(snapshotId));
  return (
    <section className="panel overview-grid__wide">
      <header className="panel__header">
        <div>
          <h2>References</h2>
          <p>Current branch and tag pointers</p>
        </div>
        <GitBranch size={18} />
      </header>
      {refs.length ? (
        <div className="refs-table">
          {refs.map(([name, ref]) => {
            const id = referenceSnapshotId(ref);
            return (
              <div className="refs-row" key={name}>
                <span className="ref-icon"><GitBranch size={14} /></span>
                <strong>{name}</strong>
                <span className="type-badge">{String(ref.type ?? "ref")}</span>
                {id && retainedIds.has(id) ? (
                  <button
                    type="button"
                    className="snapshot-link mono"
                    aria-label={`Open snapshot ${id} for ${name}`}
                    onClick={() => onOpenSnapshot(id)}
                  >
                    {id}
                  </button>
                ) : <code>{id ?? "—"}</code>}
              </div>
            );
          })}
        </div>
      ) : <EmptyState title="No named references" detail="The table has no branch or tag pointers." />}
    </section>
  );
}
