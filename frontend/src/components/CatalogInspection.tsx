import { useEffect, useMemo, useRef, useState } from "react";
import { ClipboardCheck, Search } from "lucide-react";
import { inspectTable } from "../api";
import { formatBytes, formatDate, formatNumber } from "../format";
import type { CatalogTree, TableInspection, TableRef } from "../types";
import { EmptyState, Pagination } from "./Common";

const INSPECTION_CONCURRENCY = 3;
const PAGE_SIZE = 20;

type InspectionSort = "updated" | "small-share" | "delete-count";
type InspectionStatus = "Queued" | "Inspecting" | "Complete" | "Failed" | "Canceled";

interface InspectionRow {
  table: TableRef;
  status: InspectionStatus;
  data?: TableInspection;
  error?: string;
}

const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });

function tableKey(table: TableRef): string {
  return JSON.stringify([table.namespace, table.name]);
}

function tableName(table: TableRef): string {
  return `${table.namespace}.${table.name}`;
}

function smallShare(row: InspectionRow): number | null {
  const health = row.data?.health;
  return health?.data_file_count ? health.small_file_count / health.data_file_count : null;
}

function sortValue(row: InspectionRow, sort: InspectionSort): number | null {
  if (sort === "updated") return row.data?.last_updated_ms ?? null;
  if (sort === "small-share") return smallShare(row);
  return row.data?.health?.delete_file_count ?? null;
}

function sortRows(a: InspectionRow, b: InspectionRow, sort: InspectionSort): number {
  const direction = sort === "updated" ? 1 : -1;
  const fallback = direction * Infinity;
  const left = sortValue(a, sort) ?? fallback;
  const right = sortValue(b, sort) ?? fallback;
  return direction * (left - right) || tableName(a.table).localeCompare(tableName(b.table));
}

function isPending(row: InspectionRow): boolean {
  return row.status === "Queued" || row.status === "Inspecting";
}

export function CatalogInspection({ catalog, catalogId, onOpenTable }: {
  catalog: CatalogTree;
  catalogId: string;
  onOpenTable: (table: TableRef) => void;
}) {
  const tables = useMemo(() => catalog.namespaces.flatMap((namespace) => namespace.tables), [catalog]);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(() => new Set<string>());
  const [rows, setRows] = useState<InspectionRow[]>([]);
  const [sort, setSort] = useState<InspectionSort>("updated");
  const [resultPage, setResultPage] = useState(1);
  const [running, setRunning] = useState(false);
  const run = useRef<AbortController | null>(null);
  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase();
    return tables.filter((table) => tableName(table).toLowerCase().includes(text));
  }, [query, tables]);
  const sorted = useMemo(() => [...rows].sort((a, b) => sortRows(a, b, sort)), [rows, sort]);

  useEffect(() => () => run.current?.abort(), []);

  function mark(table: TableRef, result: Omit<InspectionRow, "table">, controller: AbortController) {
    if (controller.signal.aborted) return;
    setRows((previous) => previous.map((row) => row.table === table ? { table, ...result } : row));
  }

  async function inspect() {
    if (run.current) return;
    const chosen = tables.filter((table) => selected.has(tableKey(table)));
    if (!chosen.length) return;

    const controller = new AbortController();
    run.current = controller;
    setRows(chosen.map((table) => ({ table, status: "Queued" })));
    setResultPage(1);
    setRunning(true);
    let cursor = 0;

    async function worker() {
      while (!controller.signal.aborted && cursor < chosen.length) {
        const table = chosen[cursor++];
        mark(table, { status: "Inspecting" }, controller);
        try {
          const data = await inspectTable(catalogId, table, controller.signal);
          mark(table, { status: "Complete", data }, controller);
        } catch (reason: unknown) {
          mark(table, {
            status: "Failed",
            error: reason instanceof Error ? reason.message : "Unable to inspect table",
          }, controller);
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(chosen.length, INSPECTION_CONCURRENCY) }, worker));
    if (run.current === controller) {
      run.current = null;
      setRunning(false);
    }
  }

  function cancel() {
    run.current?.abort();
    run.current = null;
    setRows((previous) => previous.map((row) => isPending(row) ? { ...row, status: "Canceled" } : row));
    setRunning(false);
  }

  const complete = rows.filter((row) => !isPending(row) && row.status !== "Canceled").length;
  const canceled = rows.some((row) => row.status === "Canceled");

  return (
    <div className="tab-content catalog-inspection">
      <h1><ClipboardCheck size={21} aria-hidden="true" /> Catalog inspection</h1>
      {tables.length === 0 ? (
        <EmptyState title="No tables available" detail="This Catalog has no Iceberg tables to inspect." />
      ) : (
        <>
          <div className="inspection-toolbar">
            <label className="compact-search compact-search--wide">
              <Search size={15} aria-hidden="true" />
              <input aria-label="Filter inspection tables" value={query} placeholder="Filter tables"
                onChange={(event) => { setQuery(event.target.value); setPage(1); }} />
            </label>
            <span className="muted">{formatNumber(selected.size)} selected</span>
            <button className="button button--primary" disabled={running || selected.size === 0}
              onClick={() => void inspect()}>Run inspection</button>
            {running && <button className="button" onClick={cancel}>Cancel inspection</button>}
          </div>
          {filtered.length ? (
            <>
              <ul className="inspection-tables" aria-label="Tables to inspect">
                {filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((table) => {
                  const key = tableKey(table);
                  return (
                    <li key={key}>
                      <label>
                        <input type="checkbox" checked={selected.has(key)} disabled={running}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            setSelected((previous) => {
                              const next = new Set(previous);
                              if (checked) next.add(key); else next.delete(key);
                              return next;
                            });
                          }} />
                        <span>{tableName(table)}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              <Pagination page={page} pageSize={PAGE_SIZE} total={filtered.length} unit="tables" onPage={setPage} />
            </>
          ) : <p className="muted">No tables match the filter.</p>}

          {rows.length > 0 && (
            <section className="inspection-results" aria-label="Inspection results">
              <div className="inspection-toolbar">
                <h2>Inspection results</h2>
                <span className="muted" role="status">
                  {complete} of {rows.length} finished{canceled ? " · Canceled" : ""}
                </span>
                <label className="select-control">
                  <span>Order by</span>
                  <select value={sort} onChange={(event) => {
                    setSort(event.target.value as InspectionSort);
                    setResultPage(1);
                  }}>
                    <option value="updated">Oldest update</option>
                    <option value="small-share">Small-file share</option>
                    <option value="delete-count">Delete-file count</option>
                  </select>
                </label>
              </div>
              <div className="data-table-wrap" tabIndex={0} role="region" aria-label="Table inspection results">
                <table className="data-table inspection-results__table" aria-label="Catalog inspection results">
                  <thead>
                    <tr>
                      <th scope="col">Table</th><th scope="col">Last metadata commit</th>
                      <th scope="col">Small data files</th><th scope="col">Delete files</th>
                      <th scope="col">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sorted.slice((resultPage - 1) * PAGE_SIZE, resultPage * PAGE_SIZE).map((row) => {
                      const health = row.data?.health;
                      const share = smallShare(row);
                      const time = row.data?.last_updated_ms;
                      return (
                        <tr key={tableKey(row.table)}>
                          <td><button className="snapshot-link" onClick={() => onOpenTable(row.table)}>
                            {tableName(row.table)}
                          </button></td>
                          <td>{time == null ? "—" : formatDate(new Date(time).toISOString())}</td>
                          <td>{share == null ? "—" : percent.format(share)}
                            {health && <small>{formatNumber(health.small_file_count)} of {formatNumber(health.data_file_count)} below {formatBytes(health.threshold_bytes)}</small>}
                          </td>
                          <td>{formatNumber(health?.delete_file_count)}
                            {health && <small>{formatBytes(health.delete_file_bytes)} on disk</small>}
                          </td>
                          <td>
                            {row.data?.error ? "File metrics unavailable" : row.data && !health ? "No snapshot" : row.status}
                            {(row.error || row.data?.error) && <small>{row.error ?? row.data?.error}</small>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Pagination page={resultPage} pageSize={PAGE_SIZE} total={rows.length}
                unit="results" onPage={setResultPage} />
            </section>
          )}
        </>
      )}
    </div>
  );
}
