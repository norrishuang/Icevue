from datetime import date
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
from pyiceberg.manifest import DataFileContent, ManifestEntryStatus
from pyiceberg.partitioning import PartitionField, PartitionSpec
from pyiceberg.schema import Schema
from pyiceberg.transforms import DayTransform, IdentityTransform
from pyiceberg.typedef import Record
from pyiceberg.types import DateType, NestedField

from icevue.errors import (
    CatalogConnectionError,
    SnapshotChangesNotFoundError,
    SnapshotComparisonError,
)
from icevue.snapshot_changes import SnapshotChangesCache

PARENT_ID = 9223372036854775803
SNAPSHOT_ID = 9223372036854775805


def entry(path, *, content=DataFileContent.DATA, value=1, size=1024, deleted=False):
    return SimpleNamespace(
        status=ManifestEntryStatus.DELETED if deleted else ManifestEntryStatus.ADDED,
        data_file=SimpleNamespace(
            content=content,
            file_path=f"s3://warehouse/{path}",
            partition=Record(value),
            file_size_in_bytes=size,
            record_count=50,
        ),
    )


def manifest(path, *entries, spec_id=1):
    def fetch(_io, *, discard_deleted):
        return [
            item
            for item in entries
            if not discard_deleted or item.status != ManifestEntryStatus.DELETED
        ]

    return SimpleNamespace(
        manifest_path=path,
        partition_spec_id=spec_id,
        fetch_manifest_entry=Mock(side_effect=fetch),
    )


def table_fixture(before, after, *, parent_id=PARENT_ID):
    parent = SimpleNamespace(
        snapshot_id=PARENT_ID,
        parent_snapshot_id=None,
        manifest_list="parent-list.avro",
        manifests=Mock(return_value=before),
    )
    snapshot = SimpleNamespace(
        snapshot_id=SNAPSHOT_ID,
        parent_snapshot_id=parent_id,
        manifest_list="snapshot-list.avro",
        manifests=Mock(return_value=after),
    )
    snapshots = {PARENT_ID: parent, SNAPSHOT_ID: snapshot}
    specs = {
        1: PartitionSpec(PartitionField(1, 1000, DayTransform(), "day"), spec_id=1),
        2: PartitionSpec(PartitionField(1, 1001, IdentityTransform(), "day"), spec_id=2),
    }
    # The partition source is only present in the historical schema.
    schema = Schema(NestedField(1, "created_at", DateType(), required=True))
    table = SimpleNamespace(
        io=object(),
        snapshot_by_id=snapshots.get,
        specs=lambda: specs,
        metadata=SimpleNamespace(table_uuid=uuid4(), format_version=2, schemas=[schema, Schema()]),
    )
    return table, snapshots


def test_snapshot_change_reads_only_unshared_manifests_and_reuses_pages():
    shared = manifest("shared.avro", entry("shared.parquet"))
    previous = manifest("old.avro", entry("moved.parquet"), entry("removed.parquet"))
    after = manifest(
        "new.avro",
        entry("moved.parquet"),
        entry("added.parquet", size=2048),
        entry("removed.parquet", deleted=True),
        entry("deletes.parquet", content=DataFileContent.POSITION_DELETES),
    )
    evolved = manifest(
        "new-spec.avro",
        entry("evolved.parquet", content=DataFileContent.EQUALITY_DELETES),
        spec_id=2,
    )
    table, snapshots = table_fixture([shared, previous], [shared, after, evolved])
    cache = SnapshotChangesCache()

    first = cache.compare(table, SNAPSHOT_ID).page(1, 1, None)
    assert first.snapshot_id == str(SNAPSHOT_ID)
    assert first.parent_snapshot_id == str(PARENT_ID)
    assert first.base_snapshot_id == str(PARENT_ID)
    assert cache.compare(table, SNAPSHOT_ID, PARENT_ID).page(1, 1, None) == first
    assert first.partition_count == first.total == 2
    assert first.added.data_files == 1
    assert first.added.data_bytes == 2048
    assert first.added.delete_files == 2
    assert (first.removed.data_files, first.removed.delete_files) == (1, 0)
    (partition,) = first.partitions
    assert partition.values == {"day": date(1970, 1, 2).isoformat()}
    assert partition.added.delete_bytes == 1024

    (next_partition,) = cache.compare(table, SNAPSHOT_ID).page(2, 1, None).partitions
    assert (next_partition.spec_id, next_partition.values) == (2, partition.values)
    assert next_partition.added.delete_files == 1

    (first_file,) = cache.compare(table, SNAPSHOT_ID).page(1, 1, partition.index).files
    (last_file,) = cache.compare(table, SNAPSHOT_ID).page(3, 1, partition.index).files
    assert (first_file.change, first_file.path) == ("added", "s3://warehouse/added.parquet")
    assert (last_file.change, last_file.path) == ("removed", "s3://warehouse/removed.parquet")

    shared.fetch_manifest_entry.assert_not_called()
    for item in (previous, after, evolved):
        item.fetch_manifest_entry.assert_called_once_with(table.io, discard_deleted=True)
    for snapshot in snapshots.values():
        snapshot.manifests.assert_called_once_with(table.io)

    snapshots.pop(PARENT_ID)
    with pytest.raises(SnapshotComparisonError, match=f"Parent snapshot {PARENT_ID}"):
        cache.compare(table, SNAPSHOT_ID)


def test_rewritten_manifests_with_unchanged_files_produce_empty_delta():
    earlier = manifest("earlier.avro", entry("unchanged.parquet"))
    later = manifest("later.avro", entry("unchanged.parquet"))
    table, _ = table_fixture([earlier], [later])
    page = SnapshotChangesCache().compare(table, SNAPSHOT_ID).page(1, 25, None)

    assert page.partition_count == page.added.data_files == page.removed.data_files == 0


def test_root_snapshot_read_failure_can_be_retried():
    latest = manifest("latest.avro", entry("added.parquet", value=None))
    table, _ = table_fixture([], [latest], parent_id=None)
    cache = SnapshotChangesCache()
    readable = latest.fetch_manifest_entry.side_effect
    latest.fetch_manifest_entry.side_effect = OSError("Storage backend details")
    with pytest.raises(CatalogConnectionError, match="Unable to read the Iceberg manifest"):
        cache.compare(table, SNAPSHOT_ID)

    latest.fetch_manifest_entry.side_effect = readable
    changes = cache.compare(table, SNAPSHOT_ID)
    page = changes.page(1, 25, None)
    assert page.parent_snapshot_id is None
    assert page.added.data_files == 1
    assert page.partitions[0].values == {"day": None}
    with pytest.raises(SnapshotChangesNotFoundError, match="partition"):
        changes.page(1, 25, 42)
    with pytest.raises(SnapshotChangesNotFoundError, match="no longer retained"):
        cache.compare(table, 10)


def test_explicit_comparison_between_diverged_snapshots_is_directional():
    shared = manifest("shared.avro", entry("shared.parquet"))
    left = manifest("left.avro", entry("left.parquet", size=2048))
    right = manifest(
        "right.avro", entry("right.parquet", content=DataFileContent.EQUALITY_DELETES)
    )
    expired_parent = 42
    table, snapshots = table_fixture([shared, left], [shared, right], parent_id=expired_parent)
    cache = SnapshotChangesCache()

    same = cache.compare(table, SNAPSHOT_ID, SNAPSHOT_ID).page(1, 25, None)
    assert same.partition_count == 0
    snapshots[SNAPSHOT_ID].manifests.assert_not_called()

    forward = cache.compare(table, SNAPSHOT_ID, PARENT_ID).page(1, 25, None)
    assert forward.parent_snapshot_id == str(expired_parent)
    assert forward.base_snapshot_id == str(PARENT_ID)
    assert forward.added.delete_files == 1
    assert forward.removed.data_bytes == 2048
    assert cache.compare(table, SNAPSHOT_ID, PARENT_ID).page(1, 25, 0).total == 2
    left.fetch_manifest_entry.assert_called_once()
    right.fetch_manifest_entry.assert_called_once()

    reverse = cache.compare(table, PARENT_ID, SNAPSHOT_ID).page(1, 25, None)
    assert reverse.added == forward.removed
    assert reverse.removed == forward.added
    shared.fetch_manifest_entry.assert_not_called()

    with pytest.raises(SnapshotChangesNotFoundError, match="Base snapshot 42"):
        cache.compare(table, SNAPSHOT_ID, expired_parent)
