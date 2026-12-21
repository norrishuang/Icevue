"""Deterministic demo metadata used for local evaluation."""

from __future__ import annotations

import random
from datetime import UTC, datetime

from icevue.errors import (
    MetadataComparisonError,
    MetadataVersionNotFoundError,
    SmallFilesNotFoundError,
    SnapshotChangesNotFoundError,
    TableNotFoundError,
)
from icevue.file_sizes import MIB, resolve_target_file_size
from icevue.models import (
    CatalogStatus,
    CatalogTree,
    FileSizeDistribution,
    MetadataChanges,
    MetadataConfiguration,
    MetadataVersion,
    NamespaceNode,
    PartitionField,
    PartitionPage,
    PartitionSpec,
    SchemaField,
    SchemaVersion,
    SmallFileSort,
    SmallFilesPage,
    SnapshotChangesPage,
    SnapshotFileChange,
    SnapshotInfo,
    SnapshotLogEntry,
    SortField,
    SortOrder,
    TableDetail,
    TableHealth,
    TableInspection,
    TableRef,
)
from icevue.partition_values import PartitionKey
from icevue.small_files import DataFileSize, FileSizeIndex
from icevue.snapshot_changes import SnapshotChanges


def _iso(timestamp_ms: int) -> str:
    return datetime.fromtimestamp(timestamp_ms / 1000, tz=UTC).isoformat()


TABLES = [
    TableRef(namespace="analytics", name="events"),
    TableRef(namespace="analytics", name="sessions"),
    TableRef(namespace="commerce", name="customers"),
    TableRef(namespace="commerce", name="orders"),
    TableRef(namespace="commerce.raw", name="order_events"),
]

PARTITIONS = [
    {
        "event_date": f"2026-07-{day:02d}",
        "event_type": event_type,
        "record_count": 1_250_000 + day * 18_731 + index * 76_421,
        "file_count": 18 + ((day + index) % 9),
        "total_data_file_size_in_bytes": 196_000_000 + day * 2_750_000,
        "last_updated_at": f"2026-07-{day:02d}T23:48:12Z",
    }
    for day in range(1, 31)
    for index, event_type in enumerate(("page_view", "checkout", "purchase"))
]


class DemoCatalogService:
    """In-memory catalog with production-shaped responses."""

    def __init__(self, catalog_id: str = "demo", name: str = "Demo"):
        self.catalog_id = catalog_id
        self.name = name

    def tree(self) -> CatalogTree:
        namespaces = []
        for namespace in ("analytics", "commerce", "commerce.raw"):
            namespaces.append(
                NamespaceNode(
                    namespace=namespace,
                    display_name=namespace.split(".")[-1],
                    tables=[table for table in TABLES if table.namespace == namespace],
                )
            )
        return CatalogTree(
            catalog=CatalogStatus(
                id=self.catalog_id,
                name=self.name,
                mode="demo",
                connected=True,
                uri=None,
                message="Using built-in sample metadata",
            ),
            namespaces=namespaces,
        )

    def table(self, namespace: str, name: str) -> TableDetail:
        is_events = name in {"events", "order_events"}
        fields = [
            SchemaField(id=1, name="event_id", type="string", required=True),
            SchemaField(id=2, name="event_time", type="timestamptz", required=True),
            SchemaField(
                id=3,
                name="event_type",
                type="string",
                required=True,
                doc="Event category used for partitioning.",
            ),
            SchemaField(id=4, name="user_id", type="long", required=False),
            SchemaField(
                id=5,
                name="context",
                type="struct<device: string, country: string, attributes: map<string, string>>",
                required=False,
                doc="Enrichment attributes captured at ingestion time.",
                type_kind="struct",
                children=[
                    SchemaField(id=7, name="device", type="string", required=False),
                    SchemaField(id=8, name="country", type="string", required=False),
                    SchemaField(
                        id=9,
                        name="attributes",
                        type="map<string, string>",
                        required=False,
                        type_kind="map",
                        children=[
                            SchemaField(id=10, name="key", type="string", required=True),
                            SchemaField(id=11, name="value", type="string", required=False),
                        ],
                    ),
                ],
            ),
            SchemaField(id=6, name="amount", type="decimal(18, 2)", required=False),
        ]
        if not is_events:
            fields = [
                SchemaField(id=1, name="id", type="long", required=True),
                SchemaField(id=2, name="created_at", type="timestamptz", required=True),
                SchemaField(id=3, name="status", type="string", required=True),
                SchemaField(id=4, name="payload", type="string", required=False),
            ]

        previous_fields = fields[:-1]
        if is_events:
            event_type, user_id, context = fields[2:5]
            previous_fields[2] = event_type.model_copy(update={"name": "event_name", "doc": None})
            previous_fields[3] = user_id.model_copy(update={"type": "int", "required": True})
            device, country, attributes = context.children
            previous_fields[4] = context.model_copy(update={
                "type": context.type.replace("country:", "country_code:"),
                "children": [
                    device,
                    country.model_copy(update={"name": "country_code"}),
                    attributes,
                ],
            })
            previous_fields.append(
                SchemaField(id=12, name="legacy_source", type="string", required=False)
            )

        now_ms = 1785368892000
        partition_fields = (
            [
                PartitionField(
                    field_id=1000,
                    source_id=2,
                    name="event_date",
                    transform="day",
                    source_column="event_time" if is_events else "created_at",
                ),
                PartitionField(
                    field_id=1001,
                    source_id=3,
                    name="event_type",
                    transform="identity",
                    source_column="event_type" if is_events else "status",
                ),
            ]
            if is_events
            else []
        )
        added_data_files = (648, 8, 26)
        added_records = (84_392_821, 84_392_821, 1_588_000)
        total_data_files = (648, 599, 625)
        total_records = (84_392_821, 84_392_821, 85_980_821)
        total_file_sizes = (14_683_920_144, 14_120_640_000, 14_339_060_000)
        snapshots = [
            SnapshotInfo(
                snapshot_id=913740415582630 + index,
                parent_snapshot_id=913740415582629 + index if index else None,
                sequence_number=122 + index,
                schema_id=1 if index == 0 else 2,
                timestamp_ms=now_ms - (2 - index) * 86_400_000,
                timestamp=_iso(now_ms - (2 - index) * 86_400_000),
                operation="append" if index != 1 else "replace",
                manifest_list=(
                    f"s3://warehouse/{namespace.replace('.', '/')}/{name}/metadata/"
                    f"snap-{913740415582630 + index}.avro"
                ),
                summary={
                    "added-data-files": str(added_data_files[index]),
                    "added-records": str(added_records[index]),
                    **(
                        {
                            "deleted-data-files": "57",
                            "deleted-records": "84392821",
                        }
                        if index == 1
                        else {}
                    ),
                    "total-data-files": str(total_data_files[index]),
                    "total-records": str(total_records[index]),
                    "total-files-size": str(total_file_sizes[index]),
                },
                current=index == 2,
            )
            # Newest first, matching IcebergCatalogService.table.
            for index in reversed(range(3))
        ]
        return TableDetail(
            namespace=namespace,
            name=name,
            identifier=f"{namespace}.{name}",
            location=f"s3://warehouse/{namespace.replace('.', '/')}/{name}",
            format_version=2,
            metadata_location=(
                f"s3://warehouse/{namespace.replace('.', '/')}/{name}/metadata/"
                "00042-a4dc4f.metadata.json"
            ),
            last_updated_ms=now_ms,
            last_updated=_iso(now_ms),
            current_snapshot_id=snapshots[0].snapshot_id,
            current_schema_id=2,
            default_spec_id=1 if partition_fields else 0,
            default_sort_order_id=1,
            schemas=[
                SchemaVersion(schema_id=1, fields=previous_fields, current=False),
                SchemaVersion(schema_id=2, fields=fields, current=True),
            ],
            partition_specs=[
                PartitionSpec(
                    spec_id=1 if partition_fields else 0,
                    fields=partition_fields,
                    current=True,
                )
            ],
            sort_orders=[
                SortOrder(
                    order_id=1,
                    current=True,
                    fields=[
                        SortField(
                            source_id=2,
                            source_column="event_time" if is_events else "created_at",
                            transform="identity",
                            direction="desc",
                            null_order="nulls-last",
                        )
                    ],
                )
            ],
            snapshots=snapshots,
            metadata_versions=[
                MetadataVersion(id="demo-initial", timestamp_ms=snapshots[-1].timestamp_ms),
                MetadataVersion(id="demo-schema", timestamp_ms=now_ms - 129_600_000),
                MetadataVersion(id="demo-current", timestamp_ms=now_ms, current=True),
            ],
            snapshot_log=[
                SnapshotLogEntry(
                    snapshot_id=snapshots[2].snapshot_id_text,
                    timestamp_ms=snapshots[2].timestamp_ms,
                ),
                SnapshotLogEntry(
                    snapshot_id=snapshots[1].snapshot_id_text,
                    timestamp_ms=snapshots[1].timestamp_ms,
                ),
                SnapshotLogEntry(
                    snapshot_id=snapshots[2].snapshot_id_text,
                    timestamp_ms=snapshots[1].timestamp_ms + 6 * 3_600_000,
                ),
                SnapshotLogEntry(
                    snapshot_id=snapshots[0].snapshot_id_text,
                    timestamp_ms=snapshots[0].timestamp_ms,
                ),
            ],
            properties={
                "commit.retry.num-retries": "4",
                "history.expire.max-snapshot-age-ms": "432000000",
                "read.split.target-size": "134217728",
                "write.distribution-mode": "hash",
                "write.metadata.compression-codec": "gzip",
                "write.parquet.compression-codec": "zstd",
                "write.target-file-size-bytes": "536870912",
            },
            refs={
                ref: {
                    "snapshot-id": snapshot.snapshot_id,
                    "snapshot_id_text": snapshot.snapshot_id_text,
                    "type": kind,
                }
                for ref, snapshot, kind in (
                    ("main", snapshots[0], "branch"),
                    ("staging", snapshots[1], "branch"),
                    ("release-2026-07", snapshots[-1], "tag"),
                )
            },
        )

    def metadata_changes(self, namespace: str, name: str, version_id: str) -> MetadataChanges:
        if TableRef(namespace=namespace, name=name) not in TABLES:
            raise TableNotFoundError(f"Table {namespace}.{name} was not found")
        table = self.table(namespace, name)
        versions = table.metadata_versions
        index = next((index for index, item in enumerate(versions) if item.id == version_id), None)
        if index is None:
            raise MetadataVersionNotFoundError("Metadata version is no longer retained")
        if index == 0:
            raise MetadataComparisonError("No earlier retained metadata version is available")

        def configuration(position: int) -> MetadataConfiguration:
            current = versions[position].current
            spec, = table.partition_specs
            order, = table.sort_orders
            properties = dict(table.properties)
            if not current:
                properties["write.target-file-size-bytes"] = "268435456"
                if spec.fields:
                    spec = spec.model_copy(update={"spec_id": 0, "fields": spec.fields[:1]})
                order = order.model_copy(update={"order_id": 0, "fields": []})
            return MetadataConfiguration(
                format_version=table.format_version,
                schema_version=table.schemas[0 if position == 0 else 1],
                partition_spec=spec,
                sort_order=order,
                properties=properties,
            )

        return MetadataChanges(
            before_version=versions[index - 1],
            after_version=versions[index],
            before=configuration(index - 1),
            after=configuration(index),
        )

    def snapshot_changes(
        self, namespace: str, name: str, snapshot_id: int,
        page: int, page_size: int, partition: int | None,
        base_snapshot_id: int | None = None,
    ) -> SnapshotChangesPage:
        if TableRef(namespace=namespace, name=name) not in TABLES:
            raise TableNotFoundError(f"Table {namespace}.{name} was not found")
        table = self.table(namespace, name)
        snapshots = {item.snapshot_id: item for item in table.snapshots}
        snapshot = snapshots.get(snapshot_id)
        if snapshot is None:
            raise SnapshotChangesNotFoundError(f"Snapshot {snapshot_id} is no longer retained")

        base_id = snapshot.parent_snapshot_id if base_snapshot_id is None else base_snapshot_id
        if base_id is not None and base_id not in snapshots:
            raise SnapshotChangesNotFoundError(f"Base snapshot {base_id} is no longer retained")

        before = self._snapshot_files(table, base_id) if base_id is not None else {}
        after = self._snapshot_files(table, snapshot_id)
        changes = [after[path] for path in after.keys() - before.keys()]
        for path in before.keys() - after.keys():
            key, file = before[path]
            changes.append((key, file.model_copy(update={"change": "removed"})))
        return SnapshotChanges(
            snapshot_id, snapshot.parent_snapshot_id, changes, base_id=base_id
        ).page(page, page_size, partition)

    def _snapshot_files(
        self, table: TableDetail, snapshot_id: int
    ) -> dict[str, tuple[PartitionKey, SnapshotFileChange]]:
        """Replay the demo's linear file history up to the requested snapshot."""
        live = {}
        spec_id = table.default_spec_id
        root_id = table.snapshots[-1].snapshot_id

        def file_path(added_by: int, index: int) -> str:
            return f"{table.location}/data/{added_by}-{index:04d}.parquet"

        for snapshot in reversed(table.snapshots):
            added_by = snapshot.snapshot_id
            for index in range(int(snapshot.summary.get("deleted-data-files", "0"))):
                del live[file_path(root_id, index)]
            for index in range(int(snapshot.summary["added-data-files"])):
                event_type = ("checkout", "purchase")[index % 2]
                values = (
                    (("event_date", "2026-07-29"), ("event_type", event_type)) if spec_id else ()
                )
                path = file_path(added_by, index)
                live[path] = ((spec_id, values), SnapshotFileChange(
                    path=path,
                    change="added",
                    content="data",
                    size_bytes=(85 if added_by == root_id + 1 else 22) * MIB,
                    record_count=130_000,
                ))
            if added_by == snapshot_id:
                break
        return live

    def partitions(
        self,
        namespace: str,
        name: str,
        page: int,
        page_size: int,
        query: str | None,
    ) -> PartitionPage:
        del namespace
        rows = PARTITIONS if name in {"events", "order_events"} else []
        if query:
            lowered = query.lower()
            rows = [row for row in rows if lowered in " ".join(map(str, row.values())).lower()]
        start = (page - 1) * page_size
        page_rows = rows[start : start + page_size]
        columns = list(PARTITIONS[0]) if PARTITIONS else []
        return PartitionPage(
            rows=page_rows,
            columns=columns,
            page=page,
            page_size=page_size,
            total=len(rows),
            has_more=start + page_size < len(rows),
        )

    def file_sizes(self, namespace: str, name: str) -> FileSizeDistribution:
        detail = self.table(namespace, name)
        target, source = resolve_target_file_size(detail.properties)
        return self._file_size_index(detail, detail.snapshots[0]).distribution(target, source)

    def small_files(
        self, namespace: str, name: str, snapshot_id: int, threshold: int, sort: SmallFileSort,
        page: int, page_size: int, partition: int | None,
    ) -> SmallFilesPage:
        index = self._retained_file_size_index(namespace, name, snapshot_id)
        return index.page(threshold, sort, page, page_size, partition)

    def table_health(self, namespace: str, name: str, snapshot_id: int) -> TableHealth:
        return self._retained_file_size_index(namespace, name, snapshot_id).health()

    def inspect_table(self, namespace: str, name: str) -> TableInspection:
        if TableRef(namespace=namespace, name=name) not in TABLES:
            raise TableNotFoundError(f"Table {namespace}.{name} was not found")
        table = self.table(namespace, name)
        snapshot = next((item for item in table.snapshots if item.current), None)
        return TableInspection(
            last_updated_ms=table.last_updated_ms,
            health=self._file_size_index(table, snapshot).health() if snapshot else None,
        )

    def _retained_file_size_index(
        self, namespace: str, name: str, snapshot_id: int
    ) -> FileSizeIndex:
        if TableRef(namespace=namespace, name=name) not in TABLES:
            raise TableNotFoundError(f"Table {namespace}.{name} was not found")
        detail = self.table(namespace, name)
        snapshot = next(
            (item for item in detail.snapshots if item.snapshot_id == snapshot_id), None
        )
        if snapshot is None:
            raise SmallFilesNotFoundError(f"Snapshot {snapshot_id} is no longer retained")
        return self._file_size_index(detail, snapshot)

    def _file_size_index(self, detail: TableDetail, snapshot: SnapshotInfo) -> FileSizeIndex:
        """Give streaming and compacted partitions distinct file size distributions."""
        namespace, name = detail.namespace, detail.name
        rng = random.Random(f"{namespace}.{name}")
        count = int(snapshot.summary["total-data-files"])
        spec_id = detail.default_spec_id
        files = []
        for index in range(count):
            group = PARTITIONS[index % len(PARTITIONS)]
            event_date = group["event_date"]
            event_type = group["event_type"]
            values = (("event_date", event_date), ("event_type", event_type)) if spec_id else ()
            recent_checkout = event_date >= "2026-07-27" and event_type == "checkout"
            streaming = (index + index // len(PARTITIONS)) % 9 == 0
            if recent_checkout or streaming:
                size = int(rng.uniform(0.2, 12) * MIB)
            else:
                size = int(min(900, max(32, rng.lognormvariate(5.0, 0.55))) * MIB)
            path = f"{detail.location}/data/{snapshot.snapshot_id}-{index:04d}.parquet"
            files.append(((spec_id, values), DataFileSize(path, size, size // 170)))
        delete_count = 3 if spec_id else 0
        manifests = [(files[start : start + 150], 0, 0) for start in range(0, len(files), 150)]
        if delete_count:
            manifests.append(([], delete_count, delete_count * 48_000))
        return FileSizeIndex(snapshot.snapshot_id, manifests)
