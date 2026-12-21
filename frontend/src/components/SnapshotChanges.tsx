import { useEffect, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { ApiError, getSnapshotChanges } from "../api";
import { formatBytes, formatNumber, humanize } from "../format";
import type { SnapshotChangeCounts, SnapshotChangesPage, TableRef } from "../types";
import { CopyValue, EmptyState, ErrorState, LoadingState, Pagination, PartitionLabel, partitionName } from "./Common";

function FileCounts({ counts }: { counts: SnapshotChangeCounts }) {
  return (
    <>
      <span>{formatNumber(counts.data_files)} data · {formatBytes(counts.data_bytes)}</span>
      <small>{formatNumber(counts.delete_files)} delete · {formatBytes(counts.delete_bytes)}</small>
    </>
  );
}

export function SnapshotChanges({
  catalogId,
  table,
  snapshotId,
  baseSnapshotId,
}: {
  catalogId: string;
  table: TableRef;
  snapshotId: string;
  baseSnapshotId?: string;
}) {
  const [partitionPage, setPartitionPage] = useState(1);
  const [filePage, setFilePage] = useState(1);
  const [partition, setPartition] = useState<number | null>(null);
  const [data, setData] = useState<SnapshotChangesPage | null>(null);
  const [error, setError] = useState<{ message: string; retryable: boolean } | null>(null);
  const [retry, setRetry] = useState(0);
  const page = partition === null ? partitionPage : filePage;
  const setPage = partition === null ? setPartitionPage : setFilePage;
  const { namespace, name } = table;

  useEffect(() => {
    const controller = new AbortController();
    getSnapshotChanges(
      catalogId, { namespace, name }, snapshotId, page, partition, controller.signal, baseSnapshotId,
    )
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError({
          message: reason instanceof Error ? reason.message : "Unable to load file changes",
          retryable: !(reason instanceof ApiError) || reason.status >= 500,
        });
      });
    return () => controller.abort();
  }, [catalogId, namespace, name, snapshotId, baseSnapshotId, page, partition, retry]);

  function navigate(action: () => void) {
    setData(null);
    setError(null);
    action();
  }

  return (
    <section className="snapshot-changes" aria-label="Snapshot file changes" aria-busy={!data && !error}>
      {partition !== null && (
        <button className="button" onClick={() => navigate(() => setPartition(null))}>
          <ChevronLeft size={15} /> Changed partitions
        </button>
      )}
      {error && (
        <ErrorState
          title="File comparison unavailable"
          message={error.message}
          onRetry={error.retryable ? () => navigate(() => setRetry(retry + 1)) : undefined}
        />
      )}
      {!data && !error && <LoadingState label="Reading snapshot manifests" />}
      {data && (
        <>
          <p className="muted">
            {baseSnapshotId !== undefined ? (
              <>Net file changes from <code>{data.base_snapshot_id}</code> to <code>{data.snapshot_id}</code></>
            ) : data.parent_snapshot_id === null
              ? "First snapshot · compared with an empty table"
              : <>Compared with parent snapshot <code>{data.parent_snapshot_id}</code></>}
          </p>
          {data.partition_count === 0 ? (
            <EmptyState title="No file changes" detail="Both snapshots contain the same live files." />
          ) : (
            <>
              <dl className="snapshot-changes__totals">
                <div><dt>Added files</dt><dd><FileCounts counts={data.added} /></dd></div>
                <div><dt>Removed files</dt><dd><FileCounts counts={data.removed} /></dd></div>
              </dl>
              {data.partition && <PartitionLabel partition={data.partition} />}
              <div className="data-table-wrap">
                {data.partition ? (
                  <table className="data-table snapshot-changes__files" aria-label="Changed files in selected partition">
                    <thead>
                      <tr><th>Change</th><th>File type</th><th>File path</th><th>Size</th><th>File records</th></tr>
                    </thead>
                    <tbody>
                      {data.files.map((file) => (
                        <tr key={JSON.stringify([file.change, file.content, file.path])}>
                          <td className={`snapshot-changes__${file.change}`}>{humanize(file.change)}</td>
                          <td>{humanize(file.content)}</td>
                          <td className="file-path"><CopyValue value={file.path} label="file path" /></td>
                          <td>{formatBytes(file.size_bytes)}</td>
                          <td>{formatNumber(file.record_count)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <table className="data-table snapshot-changes__partitions" aria-label="Affected partitions">
                    <thead>
                      <tr><th>Partition</th><th>Added files</th><th>Removed files</th><th>Details</th></tr>
                    </thead>
                    <tbody>
                      {data.partitions.map((item) => (
                        <tr key={item.index}>
                          <td><PartitionLabel partition={item} /></td>
                          <td><FileCounts counts={item.added} /></td>
                          <td><FileCounts counts={item.removed} /></td>
                          <td>
                            <button
                              className="button"
                              aria-label={`View files for ${partitionName(item.values)} (spec ${item.spec_id})`}
                              onClick={() => navigate(() => {
                                setFilePage(1);
                                setPartition(item.index);
                              })}
                            >
                              View files
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              <Pagination
                page={data.page}
                pageSize={data.page_size}
                total={data.total}
                unit={data.partition ? "files" : "partitions"}
                onPage={(next) => navigate(() => setPage(next))}
              />
            </>
          )}
        </>
      )}
    </section>
  );
}
