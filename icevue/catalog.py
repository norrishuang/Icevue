"""Read-only PyIceberg catalog adapter."""

from __future__ import annotations

import json
import logging
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime
from decimal import Decimal
from enum import Enum
from hashlib import sha256
from typing import Any
from uuid import UUID

import boto3
from botocore.exceptions import ClientError
from pyiceberg.catalog import load_catalog
from pyiceberg.exceptions import (
    BadRequestError,
    NoSuchNamespaceError,
    NoSuchTableError,
    RESTError,
)
from pyiceberg.manifest import DataFileContent, ManifestFile
from pyiceberg.partitioning import PartitionSpec as IcebergPartitionSpec
from pyiceberg.schema import Schema
from pyiceberg.serializers import FromInputFile
from pyiceberg.table import Table
from pyiceberg.table.metadata import TableMetadata
from pyiceberg.table.snapshots import Snapshot
from pyiceberg.table.sorting import SortOrder as IcebergSortOrder
from pyiceberg.types import ListType, MapType, NestedField, StructType
from pyiceberg.utils.concurrent import ExecutorFactory

from icevue.config import Settings
from icevue.connection_errors import describe_catalog_error
from icevue.errors import (
    CatalogConfigurationError,
    CatalogConnectionError,
    MetadataComparisonError,
    MetadataVersionNotFoundError,
    SmallFilesNotFoundError,
    TableNotFoundError,
)
from icevue.file_sizes import build_distribution, resolve_target_file_size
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
    SnapshotInfo,
    SnapshotLogEntry,
    SortField,
    SortOrder,
    TableDetail,
    TableHealth,
    TableInspection,
    TableRef,
)
from icevue.partition_values import PartitionKey, PartitionLabels
from icevue.read_cache import MetadataReadCache
from icevue.small_files import DataFileSize, FileSizeIndex
from icevue.snapshot_changes import SnapshotChangesCache

logger = logging.getLogger(__name__)

_FLAT_NAMESPACE_SIGNING_NAMES = frozenset({"glue", "s3tables"})


def _iso(timestamp_ms: int | None) -> str | None:
    if timestamp_ms is None:
        return None
    return datetime.fromtimestamp(timestamp_ms / 1000, tz=UTC).isoformat()


def _safe_string(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, Enum):
        return str(value.value)
    return str(value)


def _json_value(value: Any) -> Any:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, bytes):
        return value.hex()
    if isinstance(value, dict):
        return {str(key): _json_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_value(item) for item in value]
    return value


def _newest_first(snapshots: Any) -> list[Any]:
    """Return a new list ordered by timestamp, then sequence number, newest first.

    Iceberg does not guarantee the order of ``metadata.snapshots``. Missing values
    sort last; full ties keep their metadata order. The input is never mutated.
    """

    def key(snapshot: Any) -> tuple[bool, int, bool, int]:
        timestamp = getattr(snapshot, "timestamp_ms", None)
        sequence = getattr(snapshot, "sequence_number", None)
        return (
            timestamp is not None,
            timestamp or 0,
            sequence is not None,
            sequence or 0,
        )

    return sorted(snapshots, key=key, reverse=True)


def _model_dict(value: Any) -> dict[str, Any]:
    if hasattr(value, "model_dump"):
        return value.model_dump(by_alias=True, exclude_none=True)
    if hasattr(value, "dict"):
        return value.dict(by_alias=True, exclude_none=True)
    return {}


def _schema_field(field: NestedField) -> SchemaField:
    field_type = field.field_type
    result = SchemaField(
        id=field.field_id,
        name=field.name,
        type=str(field_type),
        required=field.required,
        doc=field.doc,
    )
    if isinstance(field_type, StructType):
        result.type_kind = "struct"
        result.children = [_schema_field(child) for child in field_type.fields]
    elif isinstance(field_type, ListType):
        result.type_kind = "list"
        result.children = [_schema_field(field_type.element_field)]
    elif isinstance(field_type, MapType):
        result.type_kind = "map"
        result.children = [
            _schema_field(field_type.key_field),
            _schema_field(field_type.value_field),
        ]
    return result


def _schema_version(schema: Schema, current_id: int) -> SchemaVersion:
    return SchemaVersion(
        schema_id=schema.schema_id,
        current=schema.schema_id == current_id,
        fields=[_schema_field(field) for field in schema.fields],
    )


def _partition_spec(
    spec: IcebergPartitionSpec, current_id: int, field_names: dict[int, str]
) -> PartitionSpec:
    return PartitionSpec(
        spec_id=spec.spec_id,
        current=spec.spec_id == current_id,
        fields=[
            PartitionField(
                field_id=field.field_id,
                source_id=field.source_id,
                name=field.name,
                transform=str(field.transform),
                source_column=field_names.get(field.source_id),
            )
            for field in spec.fields
        ],
    )


def _sort_order(
    order: IcebergSortOrder, current_id: int, field_names: dict[int, str]
) -> SortOrder:
    return SortOrder(
        order_id=order.order_id,
        current=order.order_id == current_id,
        fields=[
            SortField(
                source_id=field.source_id,
                transform=str(field.transform),
                direction=_safe_string(field.direction),
                null_order=_safe_string(field.null_order),
                source_column=field_names.get(field.source_id),
            )
            for field in order.fields
        ],
    )


def _metadata_versions(table: Table) -> list[tuple[MetadataVersion, str]]:
    metadata = table.metadata
    current = table.metadata_location
    locations = {entry.metadata_file: entry.timestamp_ms for entry in metadata.metadata_log}
    if current:
        locations.pop(current, None)
        locations[current] = metadata.last_updated_ms
    return [
        (MetadataVersion(
            id=sha256(location.encode("utf-8")).hexdigest(),
            timestamp_ms=timestamp,
            current=location == current,
        ), location)
        for location, timestamp in locations.items()
    ]


def _metadata_configuration(metadata: TableMetadata) -> MetadataConfiguration:
    schema_id = metadata.current_schema_id
    spec_id = metadata.default_spec_id
    order_id = metadata.default_sort_order_id
    schema = metadata.schema_by_id(schema_id)
    field_names = {field.field_id: field.name for field in schema.fields} if schema else {}
    spec = next((item for item in metadata.partition_specs if item.spec_id == spec_id), None)
    order = next((item for item in metadata.sort_orders if item.order_id == order_id), None)
    return MetadataConfiguration(
        format_version=metadata.format_version,
        schema_version=_schema_version(schema, schema_id) if schema is not None else None,
        partition_spec=_partition_spec(spec, spec_id, field_names) if spec is not None else None,
        sort_order=_sort_order(order, order_id, field_names) if order is not None else None,
        properties=dict(metadata.properties),
    )


class IcebergCatalogService:
    """Translate PyIceberg objects into stable API response models."""

    def __init__(self, settings: Settings, display_name: str | None = None):
        properties = settings.pyiceberg_properties()
        if not properties.get("uri"):
            raise CatalogConfigurationError(
                "ICEVUE_CATALOG_URI is required when ICEVUE_DEMO_MODE is false"
            )
        self.settings = settings
        self._snapshot_changes = SnapshotChangesCache()
        self._file_sizes = MetadataReadCache[tuple[UUID, int, str], FileSizeIndex](
            max_entries=4, max_weight=100_000, weight=lambda index: index.file_count
        )
        self.display_name = display_name or settings.catalog_name
        self._properties = properties
        try:
            self.catalog = load_catalog(settings.catalog_name, **properties)
        except Exception as exc:
            logger.warning(
                "Could not initialize Iceberg catalog %s: %s",
                settings.catalog_name,
                type(exc).__name__,
            )
            raise CatalogConnectionError(describe_catalog_error(exc, properties)) from exc
        self.signing_name = str(properties.get("rest.signing-name", "")).lower()
        self.supports_nested_namespaces = (
            self.signing_name not in _FLAT_NAMESPACE_SIGNING_NAMES
        )
        self.glue_client = None
        if self.signing_name == "glue":
            self.glue_client = boto3.client(
                "glue",
                region_name=properties.get("rest.signing-region"),
            )
        self.s3tables_client = None
        if self.signing_name == "s3tables" and settings.catalog_warehouse:
            self.s3tables_client = boto3.client(
                "s3tables",
                region_name=properties.get("rest.signing-region"),
            )

    def _s3tables_target_mb(self, namespace: str, name: str) -> int | None:
        """targetFileSizeMB of S3 Tables managed compaction, if enabled.

        Best effort: a missing permission or API error falls back to the
        Iceberg table property instead of failing the whole chart.
        """
        if self.s3tables_client is None:
            return None
        try:
            response = self.s3tables_client.get_table_maintenance_configuration(
                tableBucketARN=self.settings.catalog_warehouse,
                namespace=namespace,
                name=name,
            )
        except Exception:
            logger.warning(
                "Could not read S3 Tables maintenance config for %s.%s",
                namespace,
                name,
                exc_info=True,
            )
            return None
        compaction = (response.get("configuration") or {}).get("icebergCompaction") or {}
        if compaction.get("status") != "enabled":
            return None
        settings = (compaction.get("settings") or {}).get("icebergCompaction") or {}
        value = settings.get("targetFileSizeMB")
        return int(value) if isinstance(value, int) and value > 0 else None
    @staticmethod
    def _is_missing_namespace_error(exc: Exception) -> bool:
        return isinstance(exc, NoSuchNamespaceError) or (
            isinstance(exc, RESTError) and "EntityNotFoundException" in str(exc)
        )

    @staticmethod
    def _is_iceberg_glue_table(table: dict[str, Any]) -> bool:
        parameters = table.get("Parameters") or {}
        table_type = str(parameters.get("table_type", "")).upper()
        return table_type == "ICEBERG" or bool(parameters.get("metadata_location"))

    def _list_glue_tables(self, namespace: tuple[str, ...]) -> list[tuple[str, ...]]:
        if self.glue_client is None:
            return []

        request = {"DatabaseName": ".".join(namespace)}
        if self.settings.catalog_warehouse:
            request["CatalogId"] = self.settings.catalog_warehouse

        tables = []
        try:
            paginator = self.glue_client.get_paginator("get_tables")
            for page in paginator.paginate(**request):
                tables.extend(
                    (*namespace, table["Name"])
                    for table in page.get("TableList", [])
                    if self._is_iceberg_glue_table(table)
                )
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") != "EntityNotFoundException":
                raise
        return tables

    def _list_tables(self, namespace: tuple[str, ...]) -> list[tuple[str, ...]]:
        if getattr(self, "signing_name", "") == "glue":
            return self._list_glue_tables(namespace)
        return [tuple(identifier) for identifier in self.catalog.list_tables(namespace)]

    def _safe_list_tables(self, namespace: tuple[str, ...]) -> list[tuple[str, ...]]:
        try:
            return self._list_tables(namespace)
        except Exception as exc:
            if not self._is_missing_namespace_error(exc):
                raise
            return []

    def _list_all_namespaces(self) -> list[tuple[str, ...]]:
        pending = [tuple(namespace) for namespace in self.catalog.list_namespaces()]
        if not getattr(self, "supports_nested_namespaces", True):
            return sorted(
                pending,
                key=lambda item: tuple(part.lower() for part in item),
            )

        namespaces: set[tuple[str, ...]] = set()

        while pending:
            namespace = pending.pop()
            if namespace in namespaces:
                continue
            namespaces.add(namespace)

            try:
                children = self.catalog.list_namespaces(namespace)
            except (BadRequestError, NoSuchNamespaceError):
                children = []
            for child in children:
                child_tuple = tuple(child)
                if child_tuple[: len(namespace)] != namespace:
                    child_tuple = (*namespace, *child_tuple)
                if child_tuple not in namespaces:
                    pending.append(child_tuple)

        return sorted(
            namespaces,
            key=lambda item: tuple(part.lower() for part in item),
        )

    def tree(self) -> CatalogTree:
        try:
            namespaces = self._list_all_namespaces()
            if getattr(self, "signing_name", "") == "glue" and namespaces:
                worker_count = min(8, len(namespaces))
                with ThreadPoolExecutor(max_workers=worker_count) as executor:
                    table_lists = list(executor.map(self._safe_list_tables, namespaces))
            else:
                table_lists = [self._safe_list_tables(namespace) for namespace in namespaces]

            nodes = []
            for namespace, identifiers in zip(namespaces, table_lists, strict=True):
                tables = sorted(
                    identifiers,
                    key=lambda item: item[-1].lower(),
                )
                nodes.append(
                    NamespaceNode(
                        namespace=".".join(namespace),
                        display_name=namespace[-1],
                        tables=[
                            TableRef(namespace=".".join(identifier[:-1]), name=identifier[-1])
                            for identifier in tables
                        ],
                    )
                )
        except CatalogConnectionError:
            raise
        except Exception as exc:
            raise CatalogConnectionError(
                describe_catalog_error(
                    exc, getattr(self, "_properties", {}), "list the Iceberg catalog"
                )
            ) from exc

        return CatalogTree(
            catalog=CatalogStatus(
                id=self.settings.catalog_name,
                name=getattr(self, "display_name", self.settings.catalog_name),
                mode="rest",
                connected=True,
                uri=self.settings.catalog_uri,
            ),
            namespaces=nodes,
        )

    def _load_table(self, namespace: str, name: str) -> Table:
        identifier = (*namespace.split("."), name)
        try:
            return self.catalog.load_table(identifier)
        except NoSuchTableError as exc:
            raise TableNotFoundError(f"Table {namespace}.{name} was not found") from exc
        except Exception as exc:
            raise CatalogConnectionError(f"Unable to load table {namespace}.{name}: {exc}") from exc

    def table(self, namespace: str, name: str) -> TableDetail:
        table = self._load_table(namespace, name)
        metadata = table.metadata
        current_schema = table.schema()
        field_names = {field.field_id: field.name for field in current_schema.fields}

        schemas = [
            _schema_version(schema, metadata.current_schema_id) for schema in metadata.schemas
        ]
        specs = [
            _partition_spec(spec, metadata.default_spec_id, field_names)
            for spec in metadata.partition_specs
        ]
        sort_orders = [
            _sort_order(order, metadata.default_sort_order_id, field_names)
            for order in metadata.sort_orders
        ]

        snapshots = []
        for snapshot in _newest_first(metadata.snapshots):
            summary = snapshot.summary
            summary_dict = {}
            if summary is not None:
                summary_dict = {
                    str(key): str(value)
                    for key, value in _model_dict(summary).items()
                    if key != "operation"
                }
            snapshots.append(
                SnapshotInfo(
                    snapshot_id=snapshot.snapshot_id,
                    parent_snapshot_id=snapshot.parent_snapshot_id,
                    sequence_number=snapshot.sequence_number,
                    schema_id=snapshot.schema_id,
                    timestamp_ms=snapshot.timestamp_ms,
                    timestamp=_iso(snapshot.timestamp_ms) or "",
                    operation=_safe_string(getattr(summary, "operation", None)) or None,
                    manifest_list=snapshot.manifest_list,
                    summary=summary_dict,
                    current=snapshot.snapshot_id == metadata.current_snapshot_id,
                )
            )

        refs = {
            name: {**_json_value(_model_dict(ref)), "snapshot_id_text": str(ref.snapshot_id)}
            for name, ref in getattr(metadata, "refs", {}).items()
        }
        return TableDetail(
            namespace=namespace,
            name=name,
            identifier=f"{namespace}.{name}",
            location=table.location(),
            format_version=metadata.format_version,
            metadata_location=getattr(table, "metadata_location", None),
            last_updated_ms=metadata.last_updated_ms,
            last_updated=_iso(metadata.last_updated_ms),
            current_snapshot_id=metadata.current_snapshot_id,
            current_schema_id=metadata.current_schema_id,
            default_spec_id=metadata.default_spec_id,
            default_sort_order_id=metadata.default_sort_order_id,
            schemas=schemas,
            partition_specs=specs,
            sort_orders=sort_orders,
            snapshots=snapshots,
            snapshot_log=[
                SnapshotLogEntry(
                    snapshot_id=str(entry.snapshot_id), timestamp_ms=entry.timestamp_ms
                )
                for entry in metadata.snapshot_log
            ],
            properties={str(key): str(value) for key, value in metadata.properties.items()},
            refs=refs,
            metadata_versions=[version for version, _ in _metadata_versions(table)],
        )

    def metadata_changes(self, namespace: str, name: str, version_id: str) -> MetadataChanges:
        table = self._load_table(namespace, name)
        versions = _metadata_versions(table)
        for index, (version, location) in enumerate(versions):
            if version.id != version_id:
                continue
            if index == 0:
                raise MetadataComparisonError("No earlier retained metadata version is available")
            before, before_location = versions[index - 1]
            return MetadataChanges(
                before_version=before,
                after_version=version,
                before=self._historical_metadata(table, before_location),
                after=(
                    _metadata_configuration(table.metadata) if version.current
                    else self._historical_metadata(table, location)
                ),
            )
        raise MetadataVersionNotFoundError("Metadata version is no longer retained")

    def _historical_metadata(self, table: Table, location: str) -> MetadataConfiguration:
        try:
            metadata = FromInputFile.table_metadata(table.io.new_input(location))
        except Exception as exc:
            raise CatalogConnectionError(
                "Unable to read the retained Iceberg metadata file"
            ) from exc
        if (
            "table_uuid" in metadata.model_fields_set
            and "table_uuid" in table.metadata.model_fields_set
            and metadata.table_uuid != table.metadata.table_uuid
        ):
            raise MetadataComparisonError("The historical metadata belongs to a different table")
        return _metadata_configuration(metadata)

    def snapshot_changes(
        self, namespace: str, name: str, snapshot_id: int,
        page: int, page_size: int, partition: int | None,
        base_snapshot_id: int | None = None,
    ) -> SnapshotChangesPage:
        table = self._load_table(namespace, name)
        changes = self._snapshot_changes.compare(table, snapshot_id, base_snapshot_id)
        return changes.page(page, page_size, partition)

    def partitions(
        self,
        namespace: str,
        name: str,
        page: int,
        page_size: int,
        query: str | None,
    ) -> PartitionPage:
        table = self._load_table(namespace, name)
        try:
            arrow_table = table.inspect.partitions()
            rows = [_json_value(row) for row in arrow_table.to_pylist()]
        except Exception as exc:
            raise CatalogConnectionError(
                f"Unable to inspect partitions for {namespace}.{name}: {exc}"
            ) from exc

        if query:
            lowered = query.lower()
            rows = [
                row
                for row in rows
                if lowered in json.dumps(row, default=str, sort_keys=True).lower()
            ]

        total = len(rows)
        start = (page - 1) * page_size
        page_rows = rows[start : start + page_size]
        columns = list(arrow_table.column_names)
        return PartitionPage(
            rows=page_rows,
            columns=columns,
            page=page,
            page_size=page_size,
            total=total,
            has_more=start + page_size < total,
        )

    def file_sizes(self, namespace: str, name: str) -> FileSizeDistribution:
        table = self._load_table(namespace, name)
        metadata = table.metadata
        target, target_source = resolve_target_file_size(
            dict(metadata.properties), self._s3tables_target_mb(namespace, name)
        )
        snapshot = metadata.current_snapshot()
        if snapshot is None:
            return build_distribution(
                [], snapshot_id=None, target_bytes=target, target_source=target_source
            )

        return self._file_size_index(table, snapshot).distribution(target, target_source)

    def small_files(
        self, namespace: str, name: str, snapshot_id: int, threshold: int, sort: SmallFileSort,
        page: int, page_size: int, partition: int | None,
    ) -> SmallFilesPage:
        index = self._retained_file_size_index(namespace, name, snapshot_id)
        return index.page(threshold, sort, page, page_size, partition)

    def table_health(self, namespace: str, name: str, snapshot_id: int) -> TableHealth:
        return self._retained_file_size_index(namespace, name, snapshot_id).health()

    def inspect_table(self, namespace: str, name: str) -> TableInspection:
        table = self._load_table(namespace, name)
        result = TableInspection(last_updated_ms=table.metadata.last_updated_ms)
        snapshot = table.metadata.current_snapshot()
        if snapshot is not None:
            try:
                result.health = self._file_size_index(table, snapshot).health()
            except CatalogConnectionError as exc:
                result.error = str(exc)
        return result

    def _retained_file_size_index(
        self, namespace: str, name: str, snapshot_id: int
    ) -> FileSizeIndex:
        table = self._load_table(namespace, name)
        snapshot = table.snapshot_by_id(snapshot_id)
        if snapshot is None:
            raise SmallFilesNotFoundError(f"Snapshot {snapshot_id} is no longer retained")
        return self._file_size_index(table, snapshot)

    def _file_size_index(self, table: Table, snapshot: Snapshot) -> FileSizeIndex:
        key = table.metadata.table_uuid, snapshot.snapshot_id, snapshot.manifest_list

        def read() -> FileSizeIndex:
            try:
                return self._read_file_sizes(table, snapshot)
            except Exception as exc:
                raise CatalogConnectionError("Unable to read Iceberg file size metadata") from exc

        return self._file_sizes.get_or_read(key, read)

    def _read_file_sizes(self, table: Table, snapshot: Snapshot) -> FileSizeIndex:
        labels = PartitionLabels(table)

        def read(manifest: ManifestFile):
            data: list[tuple[PartitionKey, DataFileSize]] = []
            delete_count = delete_bytes = 0
            for entry in manifest.fetch_manifest_entry(table.io, discard_deleted=True):
                data_file = entry.data_file
                if data_file.content == DataFileContent.DATA:
                    key = labels.key(manifest.partition_spec_id, data_file.partition)
                    file = DataFileSize(
                        path=data_file.file_path,
                        size_bytes=max(0, data_file.file_size_in_bytes),
                        record_count=max(0, data_file.record_count),
                    )
                    data.append((key, file))
                else:
                    delete_count += 1
                    delete_bytes += data_file.file_size_in_bytes
            return data, delete_count, delete_bytes

        results = ExecutorFactory.get_or_create().map(read, snapshot.manifests(table.io))
        return FileSizeIndex(snapshot.snapshot_id, results)
