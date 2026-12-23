import asyncio
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

import httpx
import pytest
import yaml
from fastapi import FastAPI
from pyiceberg.types import ListType, LongType, MapType, NestedField, StringType, StructType

from icevue.catalog import IcebergCatalogService, _schema_field
from icevue.config import get_settings
from icevue.main import create_app


def send(
    app: FastAPI,
    method: str,
    path: str,
    params: dict[str, Any] | None = None,
    json: dict[str, Any] | None = None,
) -> httpx.Response:
    async def send() -> httpx.Response:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://testserver",
        ) as client:
            return await client.request(method, path, params=params, json=json)

    return asyncio.run(send())


def request(path: str, params: dict[str, Any] | None = None) -> httpx.Response:
    with TemporaryDirectory() as directory:
        settings = replace(
            get_settings(),
            demo_mode=True,
            catalog_uri=None,
            catalog_config_file=Path(directory) / "catalogs.yaml",
        )
        return send(create_app(settings), "GET", path, params=params)


def test_health() -> None:
    response = request("/api/health")

    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_catalog_tree_contains_namespaces_and_tables() -> None:
    response = request("/api/v1/catalog")

    assert response.status_code == 200
    payload = response.json()
    assert payload["catalog"]["mode"] == "demo"
    assert payload["namespaces"][0]["namespace"] == "analytics"
    assert payload["namespaces"][0]["tables"][0]["name"] == "events"


def test_catalog_inspection_returns_current_snapshot_health() -> None:
    table = {"namespace": "analytics", "name": "events"}
    response = request("/api/v1/catalog-inspection", table)
    assert response.status_code == 200
    inspection = response.json()
    detail = request("/api/v1/table", table).json()
    assert inspection["last_updated_ms"] == detail["last_updated_ms"]
    assert inspection["health"]["snapshot_id"] == detail["snapshots"][0]["snapshot_id_text"]
    assert inspection["health"]["delete_file_count"] == 3
    assert inspection["error"] is None

    missing = request("/api/v1/catalog-inspection", {**table, "name": "unknown"})
    assert missing.status_code == 404


def test_table_detail_contains_rich_metadata() -> None:
    response = request(
        "/api/v1/table",
        params={"namespace": "analytics", "name": "events"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["format_version"] == 2
    assert payload["schemas"][-1]["current"] is True
    assert payload["partition_specs"][0]["fields"][0]["transform"] == "day"
    assert payload["snapshots"][0]["current"] is True
    timestamps = [snapshot["timestamp_ms"] for snapshot in payload["snapshots"]]
    assert timestamps == sorted(timestamps, reverse=True)
    assert payload["current_snapshot_id"] == payload["snapshots"][0]["snapshot_id"]
    assert payload["snapshots"][0]["snapshot_id_text"] == str(payload["current_snapshot_id"])
    assert payload["snapshots"][1]["operation"] == "replace"
    assert payload["snapshots"][1]["summary"]["deleted-data-files"] == "57"
    assert payload["snapshots"][1]["summary"]["total-data-files"] == "599"
    assert (
        payload["snapshots"][1]["summary"]["added-records"]
        == payload["snapshots"][1]["summary"]["deleted-records"]
    )
    assert payload["properties"]["write.parquet.compression-codec"] == "zstd"


def test_demo_compares_retained_metadata_versions() -> None:
    table = {"namespace": "analytics", "name": "events"}
    versions = request("/api/v1/table", table).json()["metadata_versions"]
    assert [entry["id"] for entry in versions] == ["demo-initial", "demo-schema", "demo-current"]

    response = request("/api/v1/metadata-changes", {**table, "version_id": "demo-schema"})
    assert response.status_code == 200
    changes = response.json()
    assert changes["before_version"] == versions[0]
    assert changes["after_version"] == versions[1]
    assert changes["before"]["schema_version"]["schema_id"] == 1
    assert changes["after"]["schema_version"]["schema_id"] == 2
    assert changes["before"]["properties"] == changes["after"]["properties"]

    response = request("/api/v1/metadata-changes", {**table, "version_id": "demo-initial"})
    assert response.status_code == 409
    response = request("/api/v1/metadata-changes", {**table, "version_id": "unknown"})
    assert response.status_code == 404


def test_demo_snapshot_changes_pages_partitions_and_files() -> None:
    params = {"namespace": "analytics", "name": "events", "snapshot_id": "913740415582631"}
    response = request("/api/v1/snapshot-changes", params)
    assert response.status_code == 200
    payload = response.json()
    assert payload["parent_snapshot_id"] == "913740415582630"
    assert payload["partition_count"] == 2
    assert payload["added"]["data_files"] == 8
    assert payload["removed"]["data_files"] == 57

    files = request("/api/v1/snapshot-changes", {**params, "partition": 0, "page": 2})
    assert files.status_code == 200
    file_page = files.json()
    assert file_page["partition"] == payload["partitions"][0]
    assert file_page["total"] == 33
    assert len(file_page["files"]) == 8
    assert all(item["change"] == "removed" for item in file_page["files"])

    missing = request("/api/v1/snapshot-changes", {**params, "snapshot_id": "9223372036854775807"})
    assert missing.status_code == 404
    assert "9223372036854775807" in missing.json()["detail"]


def test_demo_compares_non_adjacent_snapshots_by_explicit_base() -> None:
    base, parent, target = "913740415582630", "913740415582631", "913740415582632"
    params = {"namespace": "analytics", "name": "events", "snapshot_id": target}
    response = request("/api/v1/snapshot-changes", {**params, "base_snapshot_id": base})
    assert response.status_code == 200
    comparison = response.json()
    assert comparison["base_snapshot_id"] == base
    assert comparison["parent_snapshot_id"] == parent
    assert comparison["added"]["data_files"] == 34
    assert comparison["removed"]["data_files"] == 57

    response = request(
        "/api/v1/snapshot-changes", {**params, "base_snapshot_id": "9223372036854775807"}
    )
    assert response.status_code == 404
    assert "Base snapshot 9223372036854775807" in response.json()["detail"]


def test_schema_field_preserves_ids_of_nested_collection_fields() -> None:
    attributes = MapType(
        key_id=4,
        key=StringType(),
        value_id=5,
        value=LongType(),
        value_required=False,
    )
    item = StructType(NestedField(3, "attributes", attributes, required=True, doc="Item metadata"))
    items = ListType(element_id=2, element=item, element_required=False)

    field = _schema_field(NestedField(1, "items", items, required=True))

    assert (field.id, field.type_kind, field.type) == (1, "list", str(items))
    element, = field.children
    assert (element.id, element.name, element.type_kind, element.required) == (
        2, "element", "struct", False
    )
    nested, = element.children
    assert (nested.id, nested.name, nested.type_kind, nested.doc) == (
        3, "attributes", "map", "Item metadata"
    )
    key, value = nested.children
    assert (key.id, key.name, key.type, key.required) == (4, "key", "string", True)
    assert (value.id, value.name, value.type, value.required) == (5, "value", "long", False)


def test_partition_pagination_and_filtering() -> None:
    response = request(
        "/api/v1/partitions",
        params={
            "namespace": "analytics",
            "name": "events",
            "page": 2,
            "page_size": 10,
            "query": "purchase",
        },
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["total"] == 30
    assert len(payload["rows"]) == 10
    assert all(row["event_type"] == "purchase" for row in payload["rows"])


def test_file_size_distribution_buckets_current_data_files() -> None:
    response = request(
        "/api/v1/file-sizes",
        params={"namespace": "analytics", "name": "events"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["data_file_count"] == 625
    assert payload["target_file_size_bytes"] == 536870912
    assert sum(bucket["file_count"] for bucket in payload["buckets"]) == 625
    assert sum(bucket["total_bytes"] for bucket in payload["buckets"]) == payload["total_bytes"]
    assert payload["buckets"][0]["lower_bytes"] == 0
    assert payload["buckets"][-1]["upper_bytes"] is None
    assert payload["min_bytes"] <= payload["median_bytes"] <= payload["max_bytes"]


def test_small_file_diagnostics_match_histogram_and_validate_requests() -> None:
    table = {"namespace": "analytics", "name": "events"}
    histogram = request("/api/v1/file-sizes", table).json()
    params = {**table, "snapshot_id": histogram["snapshot_id_text"], "page_size": 100}
    response = request("/api/v1/small-files", params)
    assert response.status_code == 200
    ranking = response.json()
    threshold = ranking["threshold_bytes"]
    assert threshold == 32 * 1024**2
    assert sum(item["small_file_count"] for item in ranking["partitions"]) == sum(
        bucket["file_count"] for bucket in histogram["buckets"]
        if bucket["upper_bytes"] is not None and bucket["upper_bytes"] <= threshold
    )

    top = ranking["partitions"][0]
    files = request("/api/v1/small-files", {**params, "partition": top["index"]}).json()
    sizes = [file["size_bytes"] for file in files["files"]]
    assert files["partition"] == top
    assert len(sizes) == top["small_file_count"]
    assert sizes == sorted(sizes) and max(sizes) < threshold

    invalid_sort = request("/api/v1/small-files", {**params, "sort": "other"})
    assert invalid_sort.status_code == 422
    missing = request("/api/v1/small-files", {**params, "snapshot_id": "9223372036854775807"})
    assert missing.status_code == 404
    assert "9223372036854775807" in missing.json()["detail"]


def test_table_health_matches_ranked_partitions() -> None:
    params = {"namespace": "analytics", "name": "events", "snapshot_id": "913740415582632"}
    response = request("/api/v1/table-health", params)
    assert response.status_code == 200
    health = response.json()
    ranking = request("/api/v1/small-files", {**params, "page_size": 100}).json()
    assert health["snapshot_id"] == params["snapshot_id"]
    assert health["threshold_bytes"] == 32 * 1024**2
    assert health["data_file_count"] == 625
    assert health["small_file_count"] == sum(
        item["small_file_count"] for item in ranking["partitions"]
    )
    assert health["top_partition"] == ranking["partitions"][0]
    assert health["delete_file_count"] == 3
    assert health["delete_file_bytes"] == 144_000
    assert health["manifest_count"] == 6

    missing = request("/api/v1/table-health", {**params, "snapshot_id": "9223372036854775807"})
    assert missing.status_code == 404
    assert "9223372036854775807" in missing.json()["detail"]


def test_build_distribution_bucket_edges_and_median() -> None:
    from icevue.file_sizes import MIB, build_distribution

    result = build_distribution(
        [(MIB - 1, 1), (MIB, 2), (128 * MIB, 3), (2048 * MIB, 4)],
        snapshot_id=1,
        target_bytes=128 * MIB,
    )

    counts = [bucket.file_count for bucket in result.buckets]
    assert counts == [1, 1, 0, 0, 0, 1, 0, 0, 1]
    assert result.median_bytes == (MIB + 128 * MIB) // 2
    assert result.total_records == 10

    empty = build_distribution([], snapshot_id=None, target_bytes=MIB)
    assert empty.data_file_count == 0
    assert empty.median_bytes is None


def test_partition_page_size_is_limited() -> None:
    response = request(
        "/api/v1/partitions",
        params={
            "namespace": "analytics",
            "name": "events",
            "page_size": 251,
        },
    )

    assert response.status_code == 422


def test_catalog_tree_recursively_lists_nested_namespaces() -> None:
    class NestedCatalog:
        def list_namespaces(self, namespace: tuple[str, ...] = ()) -> list[tuple[str, ...]]:
            children = {
                (): [("commerce",)],
                ("commerce",): [("raw",)],
                ("commerce", "raw"): [],
            }
            return children[namespace]

        def list_tables(self, namespace: tuple[str, ...]) -> list[tuple[str, ...]]:
            if namespace == ("commerce", "raw"):
                return [("commerce", "raw", "order_events")]
            return []

    service = IcebergCatalogService.__new__(IcebergCatalogService)
    service.settings = replace(
        get_settings(),
        demo_mode=False,
        catalog_name="nested",
        catalog_uri="http://catalog.example",
    )
    service.catalog = NestedCatalog()

    tree = service.tree()

    assert [node.namespace for node in tree.namespaces] == ["commerce", "commerce.raw"]
    assert tree.namespaces[1].tables[0].name == "order_events"


@pytest.mark.parametrize("signing_name", ["glue", "s3tables"])
def test_aws_catalog_does_not_probe_nested_namespaces(
    monkeypatch: pytest.MonkeyPatch,
    signing_name: str,
) -> None:
    class FlatCatalog:
        def list_namespaces(
            self, namespace: tuple[str, ...] = ()
        ) -> list[tuple[str, ...]]:
            if namespace:
                raise AssertionError("AWS catalogs must not receive a parent namespace")
            return [("analytics",), ("commerce",)]

        def list_tables(self, namespace: tuple[str, ...]) -> list[tuple[str, ...]]:
            return [(*namespace, "events")]

    monkeypatch.setattr("icevue.catalog.load_catalog", lambda *args, **kwargs: FlatCatalog())
    if signing_name == "glue":
        monkeypatch.setattr(
            "icevue.catalog.boto3.client",
            lambda *args, **kwargs: GlueClient(
                [
                    {
                        "Name": "events",
                        "Parameters": {
                            "table_type": "ICEBERG",
                            "metadata_location": "s3://warehouse/events/metadata.json",
                        },
                    }
                ]
            ),
        )
    settings = replace(
        get_settings(),
        demo_mode=False,
        catalog_name=signing_name,
        catalog_uri=f"https://{signing_name}.us-east-1.amazonaws.com/iceberg",
        catalog_properties={"rest.signing-name": signing_name},
    )
    service = IcebergCatalogService(settings)

    tree = service.tree()

    assert [node.namespace for node in tree.namespaces] == ["analytics", "commerce"]
    assert [node.tables[0].name for node in tree.namespaces] == ["events", "events"]


class GluePaginator:
    def __init__(self, tables: list[dict[str, Any]]):
        self.tables = tables

    def paginate(self, **kwargs: Any) -> list[dict[str, Any]]:
        del kwargs
        return [{"TableList": self.tables}]


class GlueClient:
    def __init__(self, tables: list[dict[str, Any]]):
        self.tables = tables

    def get_paginator(self, operation: str) -> GluePaginator:
        assert operation == "get_tables"
        return GluePaginator(self.tables)


def test_glue_catalog_filters_non_iceberg_tables(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class GlueRestCatalog:
        def list_namespaces(self) -> list[tuple[str, ...]]:
            return [("mixed",)]

    tables = [
        {
            "Name": "iceberg_events",
            "Parameters": {
                "table_type": "ICEBERG",
                "metadata_location": "s3://warehouse/events/metadata.json",
            },
        },
        {"Name": "parquet_events", "Parameters": {"classification": "parquet"}},
        {"Name": "delta_events", "Parameters": {"table_type": "delta"}},
    ]
    monkeypatch.setattr(
        "icevue.catalog.load_catalog", lambda *args, **kwargs: GlueRestCatalog()
    )
    monkeypatch.setattr(
        "icevue.catalog.boto3.client", lambda *args, **kwargs: GlueClient(tables)
    )
    settings = replace(
        get_settings(),
        demo_mode=False,
        catalog_name="glue",
        catalog_uri="https://glue.us-east-1.amazonaws.com/iceberg",
        catalog_warehouse="123456789012",
        catalog_properties={
            "rest.signing-name": "glue",
            "rest.signing-region": "us-east-1",
        },
    )

    tree = IcebergCatalogService(settings).tree()

    assert [table.name for table in tree.namespaces[0].tables] == ["iceberg_events"]


def test_catalog_configuration_crud_persists_and_redacts_secrets() -> None:
    with TemporaryDirectory() as directory:
        config_path = Path(directory) / "catalogs.yaml"
        settings = replace(
            get_settings(),
            demo_mode=True,
            catalog_uri=None,
            catalog_config_file=config_path,
        )
        app = create_app(settings)

        initial = send(app, "GET", "/api/v1/catalogs")
        assert initial.status_code == 200
        assert initial.json()["default_catalog"] == "demo"

        create = send(
            app,
            "POST",
            "/api/v1/catalogs",
            json={
                "id": "production",
                "name": "Production",
                "type": "rest",
                "uri": "http://catalog.example",
                "warehouse": "s3://warehouse/",
                "token": "secret-token",
                "properties": {"s3.region": "us-east-1"},
                "set_default": True,
            },
        )
        assert create.status_code == 201
        assert create.json()["has_token"] is True
        assert "token" not in create.json()

        listing = send(app, "GET", "/api/v1/catalogs").json()
        assert listing["default_catalog"] == "production"
        production = next(item for item in listing["catalogs"] if item["id"] == "production")
        assert production["has_token"] is True
        assert "token" not in production

        update = send(
            app,
            "PUT",
            "/api/v1/catalogs/production",
            json={
                "id": "production",
                "name": "Primary",
                "type": "rest",
                "uri": "http://catalog.example",
                "properties": {},
            },
        )
        assert update.status_code == 200
        assert update.json()["name"] == "Primary"
        assert update.json()["has_token"] is True

        document = yaml.safe_load(config_path.read_text(encoding="utf-8"))
        stored = next(item for item in document["catalogs"] if item["id"] == "production")
        assert stored["token"] == "secret-token"
        assert config_path.stat().st_mode & 0o777 == 0o600

        delete = send(app, "DELETE", "/api/v1/catalogs/production")
        assert delete.status_code == 204
        assert send(app, "GET", "/api/v1/catalogs").json()["default_catalog"] == "demo"


def test_demo_catalog_connection_test() -> None:
    with TemporaryDirectory() as directory:
        settings = replace(
            get_settings(),
            demo_mode=True,
            catalog_uri=None,
            catalog_config_file=Path(directory) / "catalogs.yaml",
        )
        app = create_app(settings)
        response = send(
            app,
            "POST",
            "/api/v1/catalogs/test",
            json={
                "id": "sample",
                "name": "Sample",
                "type": "demo",
                "properties": {},
            },
        )

        assert response.status_code == 200
        assert response.json()["connected"] is True
        assert response.json()["namespace_count"] == 3


def test_resolve_target_file_size_precedence() -> None:
    from icevue.file_sizes import MIB, resolve_target_file_size

    prop = {"write.target-file-size-bytes": str(128 * MIB)}
    assert resolve_target_file_size(prop, 256) == (256 * MIB, "s3tables-compaction")
    assert resolve_target_file_size(prop, None) == (128 * MIB, "table-property")
    assert resolve_target_file_size({}, None) == (512 * MIB, "default")
    assert resolve_target_file_size({"write.target-file-size-bytes": "x"}) == (
        512 * MIB,
        "default",
    )


class S3TablesClient:
    def __init__(self, response: dict[str, Any] | Exception):
        self.response = response
        self.calls: list[dict[str, Any]] = []

    def get_table_maintenance_configuration(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        if isinstance(self.response, Exception):
            raise self.response
        return self.response


def _compaction(status: str, target_mb: int) -> dict[str, Any]:
    return {
        "configuration": {
            "icebergCompaction": {
                "status": status,
                "settings": {"icebergCompaction": {"targetFileSizeMB": target_mb}},
            }
        }
    }


@pytest.mark.parametrize(
    ("response", "expected"),
    [
        (_compaction("enabled", 256), 256),
        (_compaction("disabled", 256), None),
        (RuntimeError("AccessDenied"), None),
    ],
)
def test_s3tables_target_reads_managed_compaction(
    monkeypatch: pytest.MonkeyPatch,
    response: dict[str, Any] | Exception,
    expected: int | None,
) -> None:
    client = S3TablesClient(response)
    monkeypatch.setattr("icevue.catalog.load_catalog", lambda *args, **kwargs: object())
    monkeypatch.setattr("icevue.catalog.boto3.client", lambda *args, **kwargs: client)
    bucket = "arn:aws:s3tables:us-east-1:123456789012:bucket/demo"
    settings = replace(
        get_settings(),
        demo_mode=False,
        catalog_name="s3tables",
        catalog_uri="https://s3tables.us-east-1.amazonaws.com/iceberg",
        catalog_warehouse=bucket,
        catalog_properties={"rest.signing-name": "s3tables"},
    )
    service = IcebergCatalogService(settings)

    assert service._s3tables_target_mb("gamedb", "logs") == expected
    assert client.calls == [{"tableBucketARN": bucket, "namespace": "gamedb", "name": "logs"}]


def _snapshot(snapshot_id: int, timestamp_ms: int, sequence: int | None) -> dict[str, Any]:
    snapshot: dict[str, Any] = {
        "snapshot-id": snapshot_id,
        "timestamp-ms": timestamp_ms,
        "manifest-list": f"s3://warehouse/db/logs/metadata/snap-{snapshot_id}.avro",
        "summary": {"operation": "append"},
        "schema-id": 0,
        "sequence-number": sequence,
    }
    return snapshot


def test_table_snapshots_are_sorted_newest_first_without_mutating_metadata() -> None:
    from pyiceberg.io import load_file_io
    from pyiceberg.table import Table
    from pyiceberg.table.metadata import TableMetadataUtil

    # Unordered metadata, two pairs of equal timestamps, and a null sequence number.
    exact_id = 9223372036854775805
    raw_snapshots = [
        _snapshot(3, 2_000, 3),
        _snapshot(1, 1_000, 1),
        _snapshot(6, 3_000, None),
        _snapshot(4, 2_000, 4),
        _snapshot(5, 3_000, 5),
        _snapshot(exact_id, 1_500, 2),
    ]
    raw_snapshots[2].pop("schema-id")
    raw_snapshots[-1]["parent-snapshot-id"] = 1
    raw_log = [
        {"snapshot-id": 1, "timestamp-ms": 1_000},
        {"snapshot-id": exact_id, "timestamp-ms": 1_500},
        {"snapshot-id": 1, "timestamp-ms": 1_500},
        {"snapshot-id": 5, "timestamp-ms": 3_000},
    ]
    metadata = TableMetadataUtil.parse_obj(
        {
            "format-version": 2,
            "table-uuid": "9c12d441-03fe-4693-9a96-a0705ddf69c1",
            "location": "s3://warehouse/db/logs",
            "last-sequence-number": 5,
            "last-updated-ms": 3_000,
            "last-column-id": 1,
            "current-schema-id": 0,
            "schemas": [
                {
                    "type": "struct",
                    "schema-id": 0,
                    "fields": [{"id": 1, "name": "id", "type": "long", "required": True}],
                }
            ],
            "default-spec-id": 0,
            "partition-specs": [{"spec-id": 0, "fields": []}],
            "last-partition-id": 999,
            "default-sort-order-id": 0,
            "sort-orders": [{"order-id": 0, "fields": []}],
            "current-snapshot-id": 5,
            "snapshots": raw_snapshots,
            "snapshot-log": raw_log,
            "refs": {"main": {"snapshot-id": 5, "type": "branch"},
                     "large-id": {"snapshot-id": exact_id, "type": "tag"}},
        }
    )
    original_order = [snapshot.snapshot_id for snapshot in metadata.snapshots]
    table = Table(
        identifier=("db", "logs"),
        metadata=metadata,
        metadata_location="s3://warehouse/db/logs/metadata/v1.metadata.json",
        io=load_file_io(),
        catalog=None,  # type: ignore[arg-type]
    )

    class SingleTableCatalog:
        def load_table(self, identifier: tuple[str, ...]) -> Table:
            assert identifier == ("db", "logs")
            return table

    service = object.__new__(IcebergCatalogService)
    service.catalog = SingleTableCatalog()  # type: ignore[assignment]

    detail = service.table("db", "logs")

    assert [snapshot.snapshot_id for snapshot in detail.snapshots] == [5, 6, 4, 3, exact_id, 1]
    assert detail.snapshots[1].sequence_number is None
    assert detail.snapshots[1].schema_id is None
    assert detail.snapshots[4].schema_id == 0
    assert detail.snapshots[4].parent_snapshot_id_text == "1"
    assert [snapshot.current for snapshot in detail.snapshots] == [
        True, False, False, False, False, False
    ]
    assert [snapshot.snapshot_id for snapshot in metadata.snapshots] == original_order
    assert [entry.snapshot_id for entry in detail.snapshot_log] == ["1", str(exact_id), "1", "5"]
    assert [entry.timestamp_ms for entry in detail.snapshot_log] == [1000, 1500, 1500, 3000]
    assert detail.refs["large-id"]["snapshot-id"] == exact_id
    assert detail.refs["large-id"]["snapshot_id_text"] == str(exact_id)


def catalog_test_app(directory: str) -> FastAPI:
    settings = replace(
        get_settings(),
        demo_mode=True,
        catalog_uri=None,
        catalog_config_file=Path(directory) / "catalogs.yaml",
    )
    return create_app(settings)


S3_TABLES_CATALOG = {
    "id": "s3tables",
    "name": "S3 Tables",
    "type": "rest",
    "uri": "https://s3tables.us-east-1.amazonaws.com/iceberg",
    "warehouse": "arn:aws:s3tables:us-east-1:123456789012:bucket/analytics",
    "token": "super-secret-token",
    "properties": {},
}


def test_catalog_connection_test_reports_missing_s3_tables_sigv4(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from pyiceberg.exceptions import ForbiddenError

    def forbidden(name: str, **properties: Any) -> None:
        raise ForbiddenError(
            f"RESTError 403: Missing Authentication Token for {properties['token']}"
        )

    monkeypatch.setattr("icevue.catalog.load_catalog", forbidden)
    with TemporaryDirectory() as directory:
        response = send(
            catalog_test_app(directory), "POST", "/api/v1/catalogs/test", json=S3_TABLES_CATALOG
        )

    assert response.status_code == 502
    body = response.json()
    assert body["code"] == "catalog"
    detail = body["detail"]
    assert "HTTP 403" in detail
    assert "Amazon S3 Tables requires SigV4" in detail
    assert '"rest.sigv4-enabled": "true"' in detail
    assert '"rest.signing-name": "s3tables"' in detail
    assert '"rest.signing-region": "us-east-1"' in detail
    assert "super-secret-token" not in detail


def test_catalog_connection_test_forbidden_with_sigv4_points_at_credentials(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from pyiceberg.exceptions import ForbiddenError

    def forbidden(name: str, **properties: Any) -> None:
        raise ForbiddenError("RESTError 403: AccessDenied")

    monkeypatch.setattr("icevue.catalog.load_catalog", forbidden)
    catalog = {
        **S3_TABLES_CATALOG,
        "properties": {
            "rest.sigv4-enabled": "true",
            "rest.signing-name": "s3tables",
            "rest.signing-region": "us-east-1",
        },
    }
    with TemporaryDirectory() as directory:
        response = send(catalog_test_app(directory), "POST", "/api/v1/catalogs/test", json=catalog)

    assert response.status_code == 502
    detail = response.json()["detail"]
    assert "requires SigV4" not in detail
    assert "AWS credentials" in detail


def test_catalog_connection_test_reports_unreachable_endpoint() -> None:
    catalog = {
        "id": "offline",
        "name": "Offline",
        "type": "rest",
        "uri": "http://127.0.0.1:9/catalog",
        "properties": {},
    }
    with TemporaryDirectory() as directory:
        response = send(catalog_test_app(directory), "POST", "/api/v1/catalogs/test", json=catalog)

    assert response.status_code == 502
    assert "Could not reach http://127.0.0.1:9/catalog" in response.json()["detail"]


def test_catalog_connection_test_converts_unexpected_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken(name: str, **properties: Any) -> None:
        raise ValueError("unexpected token=abc123 in response")

    monkeypatch.setattr("icevue.catalog.load_catalog", broken)
    catalog = {**S3_TABLES_CATALOG, "uri": "http://catalog.example", "token": None}
    with TemporaryDirectory() as directory:
        response = send(catalog_test_app(directory), "POST", "/api/v1/catalogs/test", json=catalog)

    assert response.status_code == 502
    detail = response.json()["detail"]
    assert detail.startswith("Unable to connect to the Iceberg catalog.")
    assert "ValueError" in detail
    assert "abc123" not in detail


def test_catalog_connection_test_times_out(monkeypatch: pytest.MonkeyPatch) -> None:
    import time

    from icevue.catalog_store import CatalogStore

    monkeypatch.setattr("icevue.main.CATALOG_TEST_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(CatalogStore, "test", lambda self, value, existing_id=None: time.sleep(0.5))
    with TemporaryDirectory() as directory:
        response = send(
            catalog_test_app(directory), "POST", "/api/v1/catalogs/test", json=S3_TABLES_CATALOG
        )

    assert response.status_code == 504
    assert response.json()["code"] == "timeout"
    assert "timed out" in response.json()["detail"]


def test_sigv4_hint_flags_mismatched_region() -> None:
    from icevue.connection_errors import sigv4_hint

    assert sigv4_hint({"uri": "http://catalog.example"}) is None
    assert "us-east-1" in (
        sigv4_hint(
            {
                "uri": "https://glue.us-east-1.amazonaws.com/iceberg",
                "rest.sigv4-enabled": "true",
                "rest.signing-name": "glue",
                "rest.signing-region": "us-west-2",
            }
        )
        or ""
    )
