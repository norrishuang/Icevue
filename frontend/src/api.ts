import type {
  CatalogCollection,
  CatalogConfig,
  CatalogInput,
  CatalogTestResult,
  CatalogTree,
  FileSizeDistribution,
  MetadataChanges,
  PartitionPage,
  SmallFileSort,
  SmallFilesPage,
  SnapshotChangesPage,
  TableDetail,
  TableHealth,
  TableInspection,
  TableRef,
} from "./types";

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

interface RequestOptions {
  signal?: AbortSignal;
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
}

function errorDetail(detail: unknown): string | null {
  if (typeof detail === "string" && detail.trim()) return detail;
  if (Array.isArray(detail)) {
    const messages = detail
      .map((item) => (item && typeof item === "object" && "msg" in item ? String(item.msg) : null))
      .filter((item): item is string => Boolean(item));
    if (messages.length) return messages.join("; ");
  }
  return null;
}

function statusFallback(status: number): string {
  if (status >= 500) {
    return `The Icevue server could not complete the request (HTTP ${status}). Check the server logs for details.`;
  }
  return `Request failed with status ${status}`;
}

async function request<T>(url: string, options: RequestOptions = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      signal: options.signal,
      method: options.method ?? "GET",
      headers: {
        Accept: "application/json",
        ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError("Unable to reach the Icevue server. Check that it is running.", 0);
  }
  if (!response.ok) {
    let message = statusFallback(response.status);
    try {
      const body = (await response.json()) as { detail?: unknown };
      message = errorDetail(body.detail) ?? message;
    } catch {
      // Keep the status-based fallback for non-JSON errors.
    }
    throw new ApiError(message, response.status);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

function tableQuery(catalogId: string, table: TableRef): string {
  const params = new URLSearchParams({
    catalog_id: catalogId,
    namespace: table.namespace,
    name: table.name,
  });
  return params.toString();
}

export function getCatalogs(signal?: AbortSignal): Promise<CatalogCollection> {
  return request<CatalogCollection>("/api/v1/catalogs", { signal });
}

export function createCatalog(value: CatalogInput): Promise<CatalogConfig> {
  return request<CatalogConfig>("/api/v1/catalogs", { method: "POST", body: value });
}

export function updateCatalog(id: string, value: CatalogInput): Promise<CatalogConfig> {
  return request<CatalogConfig>(`/api/v1/catalogs/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: value,
  });
}

export function deleteCatalog(id: string): Promise<void> {
  return request<void>(`/api/v1/catalogs/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function testCatalog(
  value: CatalogInput,
  existingId?: string,
  signal?: AbortSignal,
): Promise<CatalogTestResult> {
  const query = existingId
    ? `?existing_id=${encodeURIComponent(existingId)}`
    : "";
  return request<CatalogTestResult>(`/api/v1/catalogs/test${query}`, {
    method: "POST",
    body: value,
    signal,
  });
}

export function getCatalog(catalogId: string, signal?: AbortSignal): Promise<CatalogTree> {
  const query = new URLSearchParams({ catalog_id: catalogId });
  return request<CatalogTree>(`/api/v1/catalog?${query}`, { signal });
}

export function getTable(
  catalogId: string,
  table: TableRef,
  signal?: AbortSignal,
): Promise<TableDetail> {
  return request<TableDetail>(`/api/v1/table?${tableQuery(catalogId, table)}`, {
    signal,
  });
}

export function getMetadataChanges(
  catalogId: string,
  table: TableRef,
  versionId: string,
  signal?: AbortSignal,
): Promise<MetadataChanges> {
  const params = new URLSearchParams(tableQuery(catalogId, table));
  params.set("version_id", versionId);
  return request<MetadataChanges>(`/api/v1/metadata-changes?${params}`, { signal });
}

export function getPartitions(
  catalogId: string,
  table: TableRef,
  page: number,
  pageSize: number,
  query: string,
  signal?: AbortSignal,
): Promise<PartitionPage> {
  const params = new URLSearchParams({
    catalog_id: catalogId,
    namespace: table.namespace,
    name: table.name,
    page: String(page),
    page_size: String(pageSize),
  });
  if (query.trim()) params.set("query", query.trim());
  return request<PartitionPage>(`/api/v1/partitions?${params}`, { signal });
}

export function getFileSizes(
  catalogId: string,
  table: TableRef,
  signal?: AbortSignal,
): Promise<FileSizeDistribution> {
  return request<FileSizeDistribution>(`/api/v1/file-sizes?${tableQuery(catalogId, table)}`, {
    signal,
  });
}

export function getTableHealth(
  catalogId: string,
  table: TableRef,
  snapshotId: string,
  signal?: AbortSignal,
): Promise<TableHealth> {
  const params = new URLSearchParams(tableQuery(catalogId, table));
  params.set("snapshot_id", snapshotId);
  return request<TableHealth>(`/api/v1/table-health?${params}`, { signal });
}

export function inspectTable(
  catalogId: string,
  table: TableRef,
  signal?: AbortSignal,
): Promise<TableInspection> {
  return request<TableInspection>(`/api/v1/catalog-inspection?${tableQuery(catalogId, table)}`, { signal });
}

export function getSmallFiles(
  catalogId: string,
  table: TableRef,
  snapshotId: string,
  thresholdBytes: number,
  sort: SmallFileSort,
  page: number,
  partition: number | null,
  signal?: AbortSignal,
): Promise<SmallFilesPage> {
  const params = new URLSearchParams(tableQuery(catalogId, table));
  params.set("snapshot_id", snapshotId);
  params.set("threshold_bytes", String(thresholdBytes));
  params.set("sort", sort);
  params.set("page", String(page));
  if (partition !== null) params.set("partition", String(partition));
  return request<SmallFilesPage>(`/api/v1/small-files?${params}`, { signal });
}

export function getSnapshotChanges(
  catalogId: string,
  table: TableRef,
  snapshotId: string,
  page: number,
  partition: number | null,
  signal?: AbortSignal,
  baseSnapshotId?: string,
): Promise<SnapshotChangesPage> {
  const params = new URLSearchParams(tableQuery(catalogId, table));
  params.set("snapshot_id", snapshotId);
  if (baseSnapshotId !== undefined) params.set("base_snapshot_id", baseSnapshotId);
  params.set("page", String(page));
  if (partition !== null) params.set("partition", String(partition));
  return request<SnapshotChangesPage>(`/api/v1/snapshot-changes?${params}`, { signal });
}
