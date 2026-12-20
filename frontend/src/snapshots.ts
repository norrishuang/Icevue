import type { SnapshotInfo, TableDetail } from "./types";

export function snapshotId(snapshot: SnapshotInfo): string {
  return snapshot.snapshot_id_text ?? String(snapshot.snapshot_id);
}

function exactId(value: unknown): string | null {
  return typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value))
    ? String(value)
    : null;
}

export function parentSnapshotId(snapshot: SnapshotInfo): string | null {
  return snapshot.parent_snapshot_id_text ?? exactId(snapshot.parent_snapshot_id);
}

export function referenceSnapshotId(ref: TableDetail["refs"][string]): string | null {
  return exactId(ref.snapshot_id_text ?? ref["snapshot-id"] ?? ref.snapshot_id);
}
