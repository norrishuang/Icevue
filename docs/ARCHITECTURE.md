# Architecture

Icevue is a read-only, single-process metadata explorer for Apache Iceberg.
It intentionally does not include a SQL query engine.

## Components

```text
Browser
  |
  | HTTP/JSON
  v
FastAPI application
  |-- Serves the compiled React application
  |-- Manages the local catalogs.yaml file
  |-- Exposes read-only Iceberg metadata endpoints
  `-- Uses PyIceberg
        |
        | Iceberg REST Catalog protocol
        v
Iceberg REST Catalog
        |
        | Metadata and manifest reads
        v
Object storage
```

The browser never receives catalog credentials. The backend creates the
PyIceberg catalog client from environment variables and translates PyIceberg
objects into a stable JSON contract for the UI.

## API

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | Container health and application version |
| `GET /api/v1/catalogs` | Configured Catalog connections with secrets redacted |
| `POST /api/v1/catalogs` | Add a connection to the local YAML file |
| `PUT /api/v1/catalogs/{id}` | Update a connection in the local YAML file |
| `DELETE /api/v1/catalogs/{id}` | Delete a local connection |
| `POST /api/v1/catalogs/test` | Test a connection without saving it |
| `GET /api/v1/catalog` | Namespaces, table identifiers, and connection status |
| `GET /api/v1/table` | Schema history, specs, sort orders, snapshots, snapshot log, refs, and properties |
| `GET /api/v1/metadata-changes` | Configuration of a retained metadata version and its retained predecessor |
| `GET /api/v1/partitions` | Paginated partition metadata from PyIceberg inspection |
| `GET /api/v1/file-sizes` | Data file size distribution for the current snapshot |
| `GET /api/v1/table-health` | File and manifest counts, and the partition with the most small files for a retained snapshot |
| `GET /api/v1/catalog-inspection` | Last metadata commit and health of one table's current snapshot |
| `GET /api/v1/small-files` | Ranked partitions or their matching small files for a retained snapshot |
| `GET /api/v1/snapshot-changes` | Paginated partition or file differences between two snapshots |
| `GET /api/docs` | OpenAPI documentation |

The Catalog configuration endpoints modify only Icevue's local YAML file.
All Apache Iceberg operations are read-only. Icevue does not expose table
create, update, append, delete, or commit endpoints.

## Metadata behavior

PyIceberg loads table metadata through the REST Catalog. Partition information
comes from `table.inspect.partitions()`, which reads Iceberg metadata and
manifest information rather than scanning table records. Large tables can
still have substantial manifest metadata, so the API limits response page size.

The first release reads the full partition inspection result before applying
filtering and response pagination. A future release can add caching and
manifest-level streaming for catalogs with very large partition counts.

The Timeline reads `snapshot_log` from table metadata for changes to the
current snapshot and uses retained snapshots for creation events. Repeated
snapshot IDs in the log are retained as separate events. A creation and
pointer change with the same snapshot ID and timestamp appear on one row.
If the Catalog omits the log, the Timeline can still show snapshot creation.
Named refs describe current branch and tag pointers. When available, each
snapshot's `schema_id` identifies the schema at creation and enables links
to the corresponding version or comparison.

The Timeline's Metadata commits view lists the table's retained `metadata-log`
entries and the current metadata version in commit order. Expanding a version
loads its configuration and that of its retained predecessor. The comparison
covers active schema, partition spec, sort order, format version, and stored
properties. Schema fields are matched by field ID. The earliest retained
version provides a baseline. A missing or unreadable historical file leaves
that comparison unavailable.

The table response lists metadata version IDs and timestamps without exposing
the historical file locations. The history endpoint resolves `version_id`
against the selected table's current metadata log and uses the table's FileIO
to read the pair. Browsing the list makes no historical file requests.

For Timeline navigation, exact IDs in `snapshot_log` are strings. Snapshots
and refs provide additional string IDs alongside their existing numeric fields.

The Compare view uses the existing Catalog tree and table detail endpoints.
It matches schema fields by their exact nested paths across Catalogs, while
same-table schema history uses field IDs. Partition and sort fields are
compared in definition order using source field paths resolved within each
table. Numeric schema, field, partition spec, and sort order IDs are local to
each table. Property comparisons use the values stored in table metadata.
Engine defaults and data contents are outside this comparison.

Snapshot file comparisons support Iceberg v1 and v2. Icevue compares live
entries in manifests that differ between the two snapshots and groups changes
by partition spec and values. Reused manifests are skipped. Data and delete
files are counted separately, and no table records are read. An explicit base
can be any retained snapshot, including one on another branch. The result is
the net file-set difference from base to target. Each Catalog service keeps a
bounded cache of recent comparisons so pagination can reuse them. Comparisons over 100,000
changed files are computed on demand without entering that cache.

The snapshot changes endpoint accepts `snapshot_id` as a decimal integer and
returns exact IDs as strings. Use `snapshot_id_text` from the table response
to preserve full precision in JavaScript. Pass `base_snapshot_id` to compare
two explicitly selected snapshots. Omitting it compares the target with its
parent, or with an empty table for a root snapshot. An expired parent makes
that default comparison unavailable. The response identifies the chosen base
in `base_snapshot_id` and the target's actual parent in `parent_snapshot_id`.
Omit `partition` to page through
affected partitions. Pass a partition's `index` as `partition` to page through
its changed files.

The file size histogram and small-file diagnostics share a manifest scan
keyed by table and immutable snapshot. The diagnostic endpoint takes the
histogram's `snapshot_id_text` as `snapshot_id`. It ranks partitions containing
at least one live data file strictly below `threshold_bytes` (32 MiB by default).
The share uses all live data files in the partition as its denominator. Total
data size covers all live data files in the partition. Delete files are excluded.
Partition specs are kept distinct, including when partition values match.
Pass a returned partition `index` as `partition` to page through its small
files by ascending size. Each Catalog caches up to four file indexes and
100,000 data files in total. Larger snapshots are scanned on demand.

Overview loads table health for its displayed snapshot using that same file
index. The manifest count includes both data and delete manifests in the
snapshot's manifest list. Delete-file counts and sizes describe live files.
Overview takes the last metadata commit time and the latest retained
`replace` on the current snapshot's parent chain from table metadata.

Catalog inspection runs only when requested from the UI. The browser queues
selected tables and runs up to three requests at once. Each backend process
also limits this endpoint to three concurrent table inspections. It loads
each selected table once and reuses the snapshot file index. A manifest read
failure retains the last metadata commit time in that table's result.
Canceling stops the browser queue. Requests already sent may finish on the server.

## Security boundary

- Catalog credentials are stored in `catalogs.yaml`, which is written
  with mode `0600` and never returned by the API.
- Icevue has no Iceberg mutation routes.
- The container runs as an unprivileged user.
- TLS termination and user authentication should be provided by a reverse
  proxy or an ingress controller in production.
- The catalog principal should have only the object and catalog read
  permissions required by PyIceberg.
