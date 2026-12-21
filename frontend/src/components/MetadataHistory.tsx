import { useEffect, useState } from "react";
import { FileClock } from "lucide-react";
import { ApiError, getMetadataChanges } from "../api";
import { formatDate } from "../format";
import type { MetadataChanges, MetadataVersion, TableDetail, TableRef } from "../types";
import { EmptyState, ErrorState, LoadingState, Pagination } from "./Common";
import { MetadataComparison } from "./TableComparison";

const PAGE_SIZE = 20;

function versionDate(version: MetadataVersion): string {
  return formatDate(new Date(version.timestamp_ms).toISOString(), true);
}

function VersionChanges({ catalogId, table, version }: {
  catalogId: string;
  table: TableRef;
  version: MetadataVersion;
}) {
  const [data, setData] = useState<MetadataChanges | null>(null);
  const [error, setError] = useState<{ message: string; retryable: boolean } | null>(null);
  const [retry, setRetry] = useState(0);
  const { namespace, name } = table;

  useEffect(() => {
    const controller = new AbortController();
    getMetadataChanges(catalogId, { namespace, name }, version.id, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError({
          message: reason instanceof Error ? reason.message : "Unable to read historical metadata",
          retryable: !(reason instanceof ApiError) || reason.status >= 500,
        });
      });
    return () => controller.abort();
  }, [catalogId, namespace, name, version.id, retry]);

  if (error) {
    return <ErrorState title="Metadata comparison unavailable" message={error.message}
      onRetry={error.retryable ? () => { setError(null); setRetry((value) => value + 1); } : undefined}
    />;
  }
  if (!data) return <LoadingState label="Reading retained metadata" />;
  return (
    <section className="table-comparison" aria-label="Metadata changes">
      <dl className="comparison-tables">
        <div><dt>Before</dt><dd>{versionDate(data.before_version)}</dd></div>
        <div><dt>After</dt><dd>{versionDate(data.after_version)}</dd></div>
      </dl>
      <MetadataComparison source={data.before} target={data.after} sameTable />
    </section>
  );
}

export function MetadataHistory({ catalogId, table }: { catalogId: string; table: TableDetail }) {
  const [page, setPage] = useState(1);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const versions = table.metadata_versions ?? [];
  if (versions.length < 2) {
    return <EmptyState icon={<FileClock size={25} />} title="No retained metadata history"
      detail="Metadata comparison needs an earlier version in the table’s metadata log." />;
  }
  const activePage = Math.min(page, Math.ceil(versions.length / PAGE_SIZE));
  const end = versions.length - (activePage - 1) * PAGE_SIZE;
  const start = Math.max(0, end - PAGE_SIZE);

  return (
    <>
      <ol className="timeline-events" role="list" aria-label="Metadata versions">
        {versions.slice(start, end).reverse().map((version) => {
          const expanded = expandedId === version.id;
          return (
            <li className="timeline-event" key={version.id}>
              <div className="timeline-event__title">
                <FileClock size={16} aria-hidden="true" />
                <strong>Metadata commit</strong>
                {version.current && <span className="type-badge">Current</span>}
                <time dateTime={new Date(version.timestamp_ms).toISOString()}>{versionDate(version)}</time>
              </div>
              {version.id === versions[0].id ? (
                <span className="muted">Earliest retained version</span>
              ) : (
                <div className="timeline-event__actions">
                  <button className="button" aria-expanded={expanded}
                    onClick={() => setExpandedId(expanded ? null : version.id)}>
                    {expanded ? "Hide metadata changes" : "View metadata changes"}
                  </button>
                </div>
              )}
              {expanded && <VersionChanges catalogId={catalogId} table={table} version={version} />}
            </li>
          );
        })}
      </ol>
      <Pagination page={activePage} pageSize={PAGE_SIZE} total={versions.length}
        unit="metadata versions" onPage={(next) => { setExpandedId(null); setPage(next); }} />
    </>
  );
}
