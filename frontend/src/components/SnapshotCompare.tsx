import { useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { formatDate, humanize } from "../format";
import { parentSnapshotId, referenceSnapshotId, snapshotId } from "../snapshots";
import type { TableDetail } from "../types";
import { SnapshotChanges } from "./SnapshotChanges";

interface SnapshotOption {
  key: string;
  id: string;
  label: string;
}

function SnapshotSelect({ label, value, snapshots, refs, onChange }: {
  label: string;
  value: string;
  snapshots: SnapshotOption[];
  refs: SnapshotOption[];
  onChange: (value: string) => void;
}) {
  return (
    <label className="select-control snapshot-compare__select">
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        <optgroup label="Snapshots">
          {snapshots.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
        </optgroup>
        {refs.length > 0 && (
          <optgroup label="Branches and tags">
            {refs.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
          </optgroup>
        )}
      </select>
    </label>
  );
}

export function SnapshotCompare({ catalogId, table }: { catalogId: string; table: TableDetail }) {
  const [open, setOpen] = useState(false);

  return (
    <section className="snapshot-compare" aria-label="Snapshot comparison">
      <button className="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        {open ? "Close snapshot comparison" : "Compare snapshots"}
      </button>
      {open && <SnapshotCompareForm catalogId={catalogId} table={table} />}
    </section>
  );
}

function SnapshotCompareForm({ catalogId, table }: { catalogId: string; table: TableDetail }) {
  const snapshots = table.snapshots.map((item) => ({
    key: `snapshot:${snapshotId(item)}`,
    id: snapshotId(item),
    label: [snapshotId(item), item.current ? "Current" : null, item.operation, formatDate(item.timestamp)]
      .filter(Boolean).join(" · "),
  }));
  const ids = new Set(snapshots.map((item) => item.id));
  const refs = Object.entries(table.refs).flatMap(([name, ref]) => {
    const id = referenceSnapshotId(ref);
    if (id === null || !ids.has(id)) return [];
    const type = typeof ref.type === "string" ? humanize(ref.type) : "Reference";
    return [{ key: `ref:${name}`, id, label: `${type} · ${name} · ${id}` }];
  });
  const target = table.snapshots.find((item) => item.current) ?? table.snapshots[0];
  const parent = parentSnapshotId(target);
  const base = snapshots.find((item) => item.id === parent)
    ?? snapshots.find((item) => item.id !== snapshotId(target)) ?? snapshots[0];
  const [from, setFrom] = useState(base.key);
  const [to, setTo] = useState(`snapshot:${snapshotId(target)}`);
  const [comparison, setComparison] = useState<{ from: string; to: string } | null>(null);

  const options = new Map([...snapshots, ...refs].map((item) => [item.key, item.id]));
  const fromId = options.get(from);
  const toId = options.get(to);

  return (
    <>
      <form className="snapshot-compare__form" onSubmit={(event) => {
        event.preventDefault();
        if (fromId !== undefined && toId !== undefined) setComparison({ from: fromId, to: toId });
      }}>
        <SnapshotSelect label="From snapshot" value={from} snapshots={snapshots} refs={refs}
          onChange={(value) => { setFrom(value); setComparison(null); }} />
        <SnapshotSelect label="To snapshot" value={to} snapshots={snapshots} refs={refs}
          onChange={(value) => { setTo(value); setComparison(null); }} />
        <div className="snapshot-compare__actions">
          <button type="button" className="button" onClick={() => {
            setFrom(to);
            setTo(from);
            setComparison(null);
          }}>
            <ArrowLeftRight size={15} aria-hidden="true" /> Swap snapshots
          </button>
          <button className="button button--primary" type="submit"
            disabled={fromId === undefined || toId === undefined}>Compare files</button>
        </div>
      </form>
      {comparison && (
        <SnapshotChanges
          key={JSON.stringify([comparison.from, comparison.to])}
          catalogId={catalogId}
          table={table}
          baseSnapshotId={comparison.from}
          snapshotId={comparison.to}
        />
      )}
    </>
  );
}
