import type { ReactNode } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, Inbox, LoaderCircle, RefreshCw } from "lucide-react";
import { formatNumber } from "../format";

export function LoadingState({ label = "Loading metadata" }: { label?: string }) {
  return (
    <div className="center-state">
      <LoaderCircle className="spin" size={24} />
      <span>{label}</span>
    </div>
  );
}

export function ErrorState({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="center-state center-state--error">
      <AlertTriangle size={25} />
      <strong>{title}</strong>
      <span>{message}</span>
      {onRetry && (
        <button className="button" onClick={onRetry}>
          <RefreshCw size={15} />
          Retry
        </button>
      )}
    </div>
  );
}

export function EmptyState({
  title,
  detail,
  icon,
}: {
  title: string;
  detail: string;
  icon?: ReactNode;
}) {
  return (
    <div className="center-state">
      {icon ?? <Inbox size={25} />}
      <strong>{title}</strong>
      <span>{detail}</span>
    </div>
  );
}

export function CopyValue({ value, label }: { value: string; label: string }) {
  async function copy() {
    await navigator.clipboard.writeText(value);
  }

  return (
    <button className="copy-value" onClick={copy} title={`Copy ${label}`}>
      <span>{value}</span>
      <span className="copy-value__hint">Copy</span>
    </button>
  );
}

export function partitionName(values: Record<string, string | null>): string {
  return Object.entries(values).map(([key, value]) => `${key}=${value ?? "null"}`).join(", ")
    || "Unpartitioned";
}

export function PartitionLabel({ partition }: {
  partition: { spec_id: number; values: Record<string, string | null> };
}) {
  const values = Object.entries(partition.values);
  return (
    <div className="partition-label">
      {values.length ? values.map(([name, value]) => (
        <code key={name}>{name}={value ?? "null"}</code>
      )) : <span>Unpartitioned</span>}
      <small>Spec {partition.spec_id}</small>
    </div>
  );
}

export function Pagination({ page, pageSize, total, unit, onPage }: {
  page: number;
  pageSize: number;
  total: number;
  unit: string;
  onPage: (page: number) => void;
}) {
  return (
    <footer className="pagination">
      <span>
        {formatNumber(total ? (page - 1) * pageSize + 1 : 0)}–
        {formatNumber(Math.min(page * pageSize, total))} of {formatNumber(total)} {unit}
      </span>
      {total > pageSize && (
        <div>
          <button className="icon-button" aria-label="Previous page" disabled={page === 1}
            onClick={() => onPage(page - 1)}>
            <ChevronLeft size={17} />
          </button>
          <span>Page {page}</span>
          <button className="icon-button" aria-label="Next page" disabled={page * pageSize >= total}
            onClick={() => onPage(page + 1)}>
            <ChevronRight size={17} />
          </button>
        </div>
      )}
    </footer>
  );
}

