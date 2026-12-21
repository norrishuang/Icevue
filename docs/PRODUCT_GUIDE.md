# Icevue product guide

Icevue is a read-only web explorer for Apache Iceberg REST catalogs. Data
engineers and lakehouse operators can inspect table metadata, investigate
file-level changes, and compare environments without connecting a query engine.

## Contents

- [Get started](#get-started)
- [Explore a table](#explore-a-table)
- [Investigate snapshots and file layout](#investigate-snapshots-and-file-layout)
- [Follow changes over time](#follow-changes-over-time)
- [Compare tables across catalogs](#compare-tables-across-catalogs)
- [Inspect multiple tables](#inspect-multiple-tables)
- [Interpret the results](#interpret-the-results)
- [Supported environments and limits](#supported-environments-and-limits)

## Get started

Run the app with the built-in Demo Catalog and open
`http://localhost:8000`. In the sidebar, filter namespaces and tables by
name and select a table. Use the Catalog selector to switch connections.

For your own REST Catalog, open **Catalog settings**, add the connection,
test it, and save it. Icevue persists connection settings locally. See the
[quick start](../README.md#quick-start) and [deployment guide](DEPLOYMENT.md).

## Explore a table

| View | What to look for |
| --- | --- |
| **Overview** | Table location and active metadata file, record and file counts, table size, branch and tag pointers, and the default partition spec and sort order. **Table health** brings together small-file share, live delete-file count and size, manifest count, and the last metadata commit. |
| **Schema** | Current and retained schema versions. Use **Compare versions** to spot added or removed fields, renames, type and requiredness changes, and documentation changes, including nested fields. |
| **Partitions** | Partition specs and a filterable, paginated list of partitions in the current snapshot. |
| **Properties** | Search and copy values explicitly stored in the table metadata. |

## Investigate snapshots and file layout

**Find the commit that changed a table.** Open **Snapshots** to see record and
data-file trends for retained snapshots. Filter the history list by operation,
such as `append`, `replace`, `overwrite`, or `delete`. Select **View file
changes** on a snapshot to compare it with its retained parent and drill down
from affected partitions to individual data and delete files.

**Check a wider time span or a branch.** Use **Compare snapshots** to choose
a starting and ending snapshot by ID, branch, or tag. The result shows net
additions and removals between the two file sets, grouped by partition. Both
snapshots can be on different branches. Swap the selection to reverse the
comparison direction.

**Investigate small files or a rewrite.** In **Overview → Table health**, open
the partition with the most small files or inspect the most recent retained
`replace` on the current snapshot lineage. In **Snapshots**, the current
snapshot's file-size histogram can be viewed by count or bytes. Select
**Diagnose small files by partition** to choose a threshold, rank partitions
by count, share, or total data size, and open their matching files.

## Follow changes over time

In **Timeline**, use the snapshot views to see when a snapshot was created,
when it became the current snapshot, and when the table returned to an older
snapshot. Select a branch or tag to open its current snapshot, then follow the
recorded Schema link to the version in use when that snapshot was created.

Switch **Show** to **Metadata commits** for changes such as a schema edit or
a write-property update that did not create a snapshot. Expand a retained
version to compare its active schema, partition spec, sort order, Iceberg
format version, and stored properties with the preceding retained version.
Icevue reads the historical metadata files when a comparison is opened.

## Compare tables across catalogs

Open **Compare** on a source table and select a target Catalog. When the same
namespace and table name are available, Icevue selects that target
automatically. You can also pick a different table. The comparison shows
current schemas, default partition specs and sort orders, format versions, and
stored properties side by side. Use **Show matching values** to include
identical definitions.

Across catalogs, schema fields match by their full nested paths. Within one
table's history, schema fields match by Iceberg field ID so renames can be
tracked.

## Inspect multiple tables

Open **Catalog inspection** in the sidebar, filter the list, and select the
tables you want to check. Click **Run inspection** and sort the results by
oldest metadata commit, highest small-file share, or most delete files. Open
any result to investigate the table in Overview. If file metrics are
unavailable for a table, its metadata commit time remains visible when it
could be read.

The inspection runs up to three table checks concurrently. Canceling stops
the queue, while requests already sent may finish on the server.

## Interpret the results

| Metric or result | Meaning |
| --- | --- |
| **Records** | Records counted in data files by the snapshot summary. Delete files can reduce the number of rows visible to a query. |
| **Small-file share** | The fraction of live data files strictly below the selected size threshold. Table health and Catalog inspection use 32 MiB. |
| **Delete-file metrics** | Count and on-disk bytes of live delete files in the selected snapshot. |
| **Manifest count** | Data and delete manifests referenced by the snapshot. |
| **Last metadata commit** | The table metadata update time, which can advance even when no snapshot is created. |
| **Snapshot file changes** | Net differences between the two selected live file sets. Intermediate additions and removals that cancel out are absent from the result. |

## Supported environments and limits

- Icevue targets Iceberg REST catalogs and includes connection guidance for
  Amazon S3 Tables and AWS Glue Data Catalog. A table's storage and retained
  metadata must be accessible for file-level diagnostics and history.
- File-level snapshot comparison supports Iceberg v1 and v2. Iceberg v3
  support is partial, and tables with `variant` columns cannot currently be
  loaded through the bundled PyIceberg version.
- History depends on what the catalog retains. If a predecessor or its
  metadata file is unavailable, the corresponding comparison is unavailable.
- Icevue reads metadata and manifests. It has no SQL execution, row preview,
  or Iceberg write operations. Production deployments provide authentication
  through a reverse proxy or ingress. See [Deployment](DEPLOYMENT.md).
