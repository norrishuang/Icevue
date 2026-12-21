export interface CatalogStatus {
  id: string;
  name: string;
  mode: "demo" | "rest";
  connected: boolean;
  uri: string | null;
  message: string | null;
}

export interface CatalogConfig {
  id: string;
  name: string;
  type: "demo" | "rest";
  uri: string | null;
  warehouse: string | null;
  oauth2_server_uri: string | null;
  scope: string | null;
  prefix: string | null;
  properties: Record<string, unknown>;
  has_token: boolean;
  has_credential: boolean;
  is_default: boolean;
}

export interface CatalogCollection {
  default_catalog: string;
  config_path: string;
  catalogs: CatalogConfig[];
}

export interface CatalogInput {
  id: string;
  name: string;
  type: "demo" | "rest";
  uri?: string | null;
  warehouse?: string | null;
  credential?: string | null;
  token?: string | null;
  oauth2_server_uri?: string | null;
  scope?: string | null;
  prefix?: string | null;
  properties: Record<string, unknown>;
  set_default: boolean;
  clear_token: boolean;
  clear_credential: boolean;
}

export interface CatalogTestResult {
  connected: boolean;
  message: string;
  namespace_count: number;
}

export interface TableRef {
  namespace: string;
  name: string;
}

export interface NamespaceNode {
  namespace: string;
  display_name: string;
  tables: TableRef[];
}

export interface CatalogTree {
  catalog: CatalogStatus;
  namespaces: NamespaceNode[];
}

export interface SchemaField {
  id: number;
  name: string;
  type: string;
  required: boolean;
  doc: string | null;
  type_kind?: "struct" | "list" | "map" | null;
  children?: SchemaField[];
}

export interface SchemaVersion {
  schema_id: number;
  fields: SchemaField[];
  current: boolean;
}

export interface PartitionField {
  field_id: number;
  source_id: number;
  name: string;
  transform: string;
  source_column: string | null;
}

export interface PartitionSpec {
  spec_id: number;
  fields: PartitionField[];
  current: boolean;
}

export interface SortField {
  source_id: number;
  transform: string;
  direction: string;
  null_order: string;
  source_column: string | null;
}

export interface SortOrder {
  order_id: number;
  fields: SortField[];
  current: boolean;
}

export interface SnapshotInfo {
  snapshot_id: number;
  snapshot_id_text?: string;
  parent_snapshot_id: number | null;
  parent_snapshot_id_text?: string | null;
  sequence_number: number | null;
  schema_id?: number | null;
  timestamp_ms: number;
  timestamp: string;
  operation: string | null;
  manifest_list: string | null;
  summary: Record<string, string>;
  current: boolean;
}

export interface SnapshotLogEntry {
  snapshot_id: string;
  timestamp_ms: number;
}

export interface MetadataVersion {
  id: string;
  timestamp_ms: number;
  current: boolean;
}

export interface MetadataConfiguration {
  format_version: number;
  schema_version: SchemaVersion | null;
  partition_spec: PartitionSpec | null;
  sort_order: SortOrder | null;
  properties: Record<string, string>;
}

export interface MetadataChanges {
  before_version: MetadataVersion;
  after_version: MetadataVersion;
  before: MetadataConfiguration;
  after: MetadataConfiguration;
}

export interface SchemaVersionPair {
  fromId: number;
  toId: number;
}

export interface SnapshotChangeCounts {
  data_files: number;
  data_bytes: number;
  delete_files: number;
  delete_bytes: number;
}

export interface SnapshotPartitionChange {
  index: number;
  spec_id: number;
  values: Record<string, string | null>;
  added: SnapshotChangeCounts;
  removed: SnapshotChangeCounts;
}

export interface SnapshotChangesPage {
  snapshot_id: string;
  parent_snapshot_id: string | null;
  base_snapshot_id: string | null;
  partition_count: number;
  added: SnapshotChangeCounts;
  removed: SnapshotChangeCounts;
  partitions: SnapshotPartitionChange[];
  partition: SnapshotPartitionChange | null;
  files: {
    path: string;
    change: "added" | "removed";
    content: "data" | "position_deletes" | "equality_deletes";
    size_bytes: number;
    record_count: number;
  }[];
  page: number;
  page_size: number;
  total: number;
}

export interface TableDetail {
  namespace: string;
  name: string;
  identifier: string;
  location: string;
  format_version: number;
  metadata_location: string | null;
  last_updated_ms: number | null;
  last_updated: string | null;
  current_snapshot_id: number | null;
  current_schema_id: number;
  default_spec_id: number;
  default_sort_order_id: number;
  schemas: SchemaVersion[];
  partition_specs: PartitionSpec[];
  sort_orders: SortOrder[];
  snapshots: SnapshotInfo[];
  snapshot_log?: SnapshotLogEntry[];
  metadata_versions?: MetadataVersion[];
  properties: Record<string, string>;
  refs: Record<string, Record<string, unknown>>;
}

export interface PartitionPage {
  rows: Record<string, unknown>[];
  columns: string[];
  page: number;
  page_size: number;
  total: number;
  has_more: boolean;
}

export type TabId = "overview" | "schema" | "partitions" | "snapshots" | "timeline" | "properties" | "compare";

export interface FileSizeBucket {
  lower_bytes: number;
  upper_bytes: number | null;
  file_count: number;
  total_bytes: number;
  record_count: number;
}

export interface FileSizeDistribution {
  snapshot_id: number | null;
  snapshot_id_text?: string | null;
  data_file_count: number;
  total_bytes: number;
  total_records: number;
  min_bytes: number | null;
  median_bytes: number | null;
  mean_bytes: number | null;
  max_bytes: number | null;
  target_file_size_bytes: number;
  target_file_size_source: "s3tables-compaction" | "table-property" | "default";
  delete_file_count: number;
  delete_file_bytes: number;
  buckets: FileSizeBucket[];
}

export type SmallFileSort = "count" | "ratio" | "bytes";

export interface SmallFilePartition {
  index: number;
  spec_id: number;
  values: Record<string, string | null>;
  data_file_count: number;
  small_file_count: number;
  total_bytes: number;
}

export interface SmallFilesPage {
  snapshot_id: string;
  threshold_bytes: number;
  partitions: SmallFilePartition[];
  partition: SmallFilePartition | null;
  files: { path: string; size_bytes: number; record_count: number }[];
  page: number;
  page_size: number;
  total: number;
}

export interface TableHealth {
  snapshot_id: string;
  threshold_bytes: number;
  data_file_count: number;
  small_file_count: number;
  delete_file_count: number;
  delete_file_bytes: number;
  manifest_count: number;
  top_partition: SmallFilePartition | null;
}

export interface TableInspection {
  last_updated_ms: number | null;
  health: TableHealth | null;
  error: string | null;
}
