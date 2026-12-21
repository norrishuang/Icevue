from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

from pyiceberg.manifest import DataFileContent, ManifestEntryStatus
from pyiceberg.partitioning import PartitionField, PartitionSpec
from pyiceberg.schema import Schema
from pyiceberg.transforms import DayTransform
from pyiceberg.typedef import Record
from pyiceberg.types import DateType, NestedField

from icevue.catalog import IcebergCatalogService
from icevue.config import get_settings
from icevue.small_files import DataFileSize, FileSizeIndex


def test_partition_rankings_and_strict_threshold():
    groups = {
        (0, ()): [2, 40, 41],
        (1, (("day", "2026-07-20"),)): [1, 2, 3, 32, 33],
        (2, (("day", "2026-07-20"),)): [3, 4],
        (2, (("day", "2026-07-21"),)): [32, 256],
    }
    entries = [
        (key, DataFileSize(f"{key[0]}-{index}.parquet", size, 25))
        for key, sizes in groups.items()
        for index, size in enumerate(sizes)
    ]
    index = FileSizeIndex(42, [(entries, 2, 100)])
    ranked = {sort: index.page(32, sort, 1, 2, None) for sort in ("count", "ratio", "bytes")}
    assert [item.spec_id for item in ranked["count"].partitions] == [1, 2]
    assert [item.spec_id for item in ranked["ratio"].partitions] == [2, 1]
    assert [item.spec_id for item in ranked["bytes"].partitions] == [0, 1]
    assert all(page.total == 3 for page in ranked.values())

    (unpartitioned,) = index.page(32, "count", 3, 1, None).partitions
    assert unpartitioned.values == {}
    chosen = ranked["count"].partitions[0]
    files = index.page(32, "count", 2, 2, chosen.index)
    assert files.partition == chosen
    assert files.total == 3
    assert [file.size_bytes for file in files.files] == [3]
    assert index.page(33, "count", 1, 25, chosen.index).total == 4
    assert index.page(1, "count", 1, 25, None).total == 0


def test_histogram_and_diagnosis_reuse_snapshot_manifest_reads(monkeypatch):
    snapshot_id = 9223372036854775805
    schema = Schema(NestedField(1, "created_at", DateType(), required=True))
    spec = PartitionSpec(PartitionField(1, 1000, DayTransform(), "day"), spec_id=1)
    source = SimpleNamespace(
        metadata=SimpleNamespace(
            schemas=[schema],
            table_uuid=uuid4(),
            properties={},
            last_updated_ms=1_000,
        )
    )
    source.io = object()
    source.specs = lambda: {1: spec}

    def entry(path, *, content=DataFileContent.DATA, deleted=False):
        return SimpleNamespace(
            status=ManifestEntryStatus.DELETED if deleted else ManifestEntryStatus.ADDED,
            data_file=SimpleNamespace(
                content=content,
                partition=Record(1),
                file_path=path,
                file_size_in_bytes=1024,
                record_count=3,
            ),
        )

    def live_entries(_io, *, discard_deleted):
        assert discard_deleted
        return [item for item in entries if item.status != ManifestEntryStatus.DELETED]

    entries = [
        entry("s3://warehouse/live.parquet"),
        entry("s3://warehouse/deleted.parquet", deleted=True),
        entry("s3://warehouse/positions.parquet", content=DataFileContent.POSITION_DELETES),
    ]
    manifest = SimpleNamespace(
        partition_spec_id=1,
        fetch_manifest_entry=Mock(side_effect=live_entries),
    )
    snapshot = SimpleNamespace(
        snapshot_id=snapshot_id,
        manifest_list="list.avro",
        manifests=Mock(return_value=[manifest]),
    )
    source.metadata.current_snapshot = lambda: snapshot
    source.snapshot_by_id = {snapshot_id: snapshot}.get
    catalog = SimpleNamespace(load_table=Mock(return_value=source))
    monkeypatch.setattr("icevue.catalog.load_catalog", lambda *_args, **_kwargs: catalog)
    settings = replace(get_settings(), catalog_uri="http://example.test", catalog_properties={})
    service = IcebergCatalogService(settings)

    histogram = service.file_sizes("analytics", "events")
    assert histogram.snapshot_id_text == str(snapshot_id)
    assert histogram.data_file_count == histogram.delete_file_count == 1

    health = service.table_health("analytics", "events", snapshot_id)
    assert health.snapshot_id == str(snapshot_id)
    assert health.small_file_count == health.data_file_count == health.manifest_count == 1
    assert health.delete_file_count == 1
    assert health.delete_file_bytes == 1024

    (partition,) = service.small_files(
        "analytics", "events", snapshot_id, 2048, "count", 1, 25, None
    ).partitions
    assert partition.values == {"day": "1970-01-02"}
    assert partition.small_file_count == 1
    assert health.top_partition == partition
    page = service.small_files(
        "analytics", "events", snapshot_id, 2048, "ratio", 1, 25, partition.index
    )
    assert [file.path for file in page.files] == ["s3://warehouse/live.parquet"]
    catalog.load_table.reset_mock()
    inspection = service.inspect_table("analytics", "events")
    assert inspection.last_updated_ms == 1_000
    assert inspection.health == health
    catalog.load_table.assert_called_once_with(("analytics", "events"))
    snapshot.manifests.assert_called_once_with(source.io)
    manifest.fetch_manifest_entry.assert_called_once_with(source.io, discard_deleted=True)

    snapshot.manifest_list = "unreadable.avro"
    snapshot.manifests.side_effect = OSError("Object storage failure")
    partial = service.inspect_table("analytics", "events")
    assert partial.last_updated_ms == 1_000
    assert partial.health is None
    assert partial.error == "Unable to read Iceberg file size metadata"

    source.metadata.current_snapshot = lambda: None
    empty = service.inspect_table("analytics", "events")
    assert empty.last_updated_ms == 1_000
    assert empty.health is None and empty.error is None
