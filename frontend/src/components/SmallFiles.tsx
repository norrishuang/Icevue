import { useEffect, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { ApiError, getSmallFiles } from "../api";
import { formatBytes, formatNumber } from "../format";
import type { SmallFileSort, SmallFilesPage, TableRef } from "../types";
import { CopyValue, EmptyState, ErrorState, LoadingState, Pagination, PartitionLabel, partitionName } from "./Common";

const MIB = 1024 * 1024;
const THRESHOLDS = [8, 32, 64, 128].map((value) => value * MIB);
const share = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });

export function SmallFiles({ catalogId, table, snapshotId, initialPartition = null, initialThreshold = 32 * MIB }: {
  catalogId: string;
  table: TableRef;
  snapshotId: string;
  initialPartition?: number | null;
  initialThreshold?: number;
}) {
  const [threshold, setThreshold] = useState(initialThreshold);
  const [sort, setSort] = useState<SmallFileSort>("count");
  const [partitionPage, setPartitionPage] = useState(1);
  const [filePage, setFilePage] = useState(1);
  const [partition, setPartition] = useState<number | null>(initialPartition);
  const [data, setData] = useState<SmallFilesPage | null>(null);
  const [error, setError] = useState<{ message: string; retryable: boolean } | null>(null);
  const [retry, setRetry] = useState(0);
  const { namespace, name } = table;
  const page = partition === null ? partitionPage : filePage;

  useEffect(() => {
    const controller = new AbortController();
    getSmallFiles(catalogId, { namespace, name }, snapshotId, threshold, sort, page, partition, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError({
          message: reason instanceof Error ? reason.message : "Unable to load small-file diagnostics",
          retryable: !(reason instanceof ApiError) || reason.status >= 500,
        });
      });
    return () => controller.abort();
  }, [catalogId, namespace, name, snapshotId, threshold, sort, page, partition, retry]);

  function navigate(action: () => void) {
    setData(null);
    setError(null);
    action();
  }

  return (
    <section className="small-files" aria-label="Small-file diagnostics">
      <div className="small-files__toolbar">
        <label className="select-control">
          <span>Small files below</span>
          <select
            value={threshold}
            onChange={(event) => navigate(() => {
              setThreshold(Number(event.target.value));
              setPartitionPage(1);
              setFilePage(1);
            })}
          >
            {THRESHOLDS.map((bytes) => <option key={bytes} value={bytes}>{formatBytes(bytes)}</option>)}
          </select>
        </label>
        {partition === null && (
          <label className="select-control">
            <span>Sort partitions by</span>
            <select
              value={sort}
              onChange={(event) => navigate(() => {
                setSort(event.target.value as SmallFileSort);
                setPartitionPage(1);
              })}
            >
              <option value="count">Small-file count</option>
              <option value="ratio">Small-file share</option>
              <option value="bytes">Total data size</option>
            </select>
          </label>
        )}
        {partition !== null && (
          <button className="button" onClick={() => navigate(() => setPartition(null))}>
            <ChevronLeft size={15} /> Back to partitions
          </button>
        )}
      </div>

      <div aria-busy={!data && !error}>
        {error && (
          <ErrorState
            title="Small-file diagnostics unavailable"
            message={error.message}
            onRetry={error.retryable ? () => navigate(() => setRetry(retry + 1)) : undefined}
          />
        )}
        {!data && !error && <LoadingState label="Loading small-file diagnostics" />}
        {data?.partition && <PartitionLabel partition={data.partition} />}
        {data && data.total === 0 && (
          <EmptyState
            title="No small files"
            detail={`No data files under ${formatBytes(data.threshold_bytes)}${data.partition ? " in this partition" : ""}.`}
          />
        )}
        {data && data.total > 0 && (
          <>
            <div className="data-table-wrap">
              {data.partition ? (
                <table className="data-table small-files__files" aria-label="Small files in selected partition">
                  <thead><tr><th>File path</th><th>Size</th><th>File records</th></tr></thead>
                  <tbody>
                    {data.files.map((file) => (
                      <tr key={file.path}>
                        <td className="file-path"><CopyValue value={file.path} label="file path" /></td>
                        <td>{formatBytes(file.size_bytes)}</td>
                        <td>{formatNumber(file.record_count)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <table className="data-table small-files__partitions" aria-label="Partitions with small files">
                  <thead>
                    <tr><th>Partition</th><th>Small files</th><th>Share</th><th>Total data size</th><th>Details</th></tr>
                  </thead>
                  <tbody>
                    {data.partitions.map((item) => (
                      <tr key={item.index}>
                        <td><PartitionLabel partition={item} /></td>
                        <td>{formatNumber(item.small_file_count)} of {formatNumber(item.data_file_count)}</td>
                        <td>{share.format(item.small_file_count / item.data_file_count)}</td>
                        <td>{formatBytes(item.total_bytes)}</td>
                        <td>
                          <button
                            className="button"
                            aria-label={`View small files for ${partitionName(item.values)} (spec ${item.spec_id})`}
                            onClick={() => navigate(() => {
                              setPartition(item.index);
                              setFilePage(1);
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
              onPage={(next) => navigate(() => (partition === null ? setPartitionPage : setFilePage)(next))}
            />
          </>
        )}
      </div>
    </section>
  );
}
