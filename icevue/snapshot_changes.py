"""Read-only differences between retained Iceberg snapshots."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from uuid import UUID

from pyiceberg.io import FileIO
from pyiceberg.manifest import DataFileContent, ManifestFile
from pyiceberg.table import Table
from pyiceberg.table.snapshots import Snapshot
from pyiceberg.typedef import Record

from icevue.errors import (
    CatalogConnectionError,
    SnapshotChangesNotFoundError,
    SnapshotComparisonError,
)
from icevue.models import (
    SnapshotChangeCounts,
    SnapshotChangesPage,
    SnapshotFileChange,
    SnapshotPartitionChange,
)
from icevue.partition_values import PartitionKey, PartitionLabels
from icevue.read_cache import MetadataReadCache

CacheKey = tuple[UUID, int, str, int | None, str | None]

CONTENT_NAMES = {
    DataFileContent.DATA: "data",
    DataFileContent.POSITION_DELETES: "position_deletes",
    DataFileContent.EQUALITY_DELETES: "equality_deletes",
}


@dataclass(frozen=True)
class ManifestFileInfo:
    spec_id: int
    partition: Record
    size_bytes: int
    record_count: int


def _live_files(
    io: FileIO, manifests: dict[str, ManifestFile], shared_paths: set[str]
) -> dict[tuple[DataFileContent, str], ManifestFileInfo]:
    files = {}
    for path, manifest in manifests.items():
        if path in shared_paths:
            continue
        for entry in manifest.fetch_manifest_entry(io, discard_deleted=True):
            file = entry.data_file
            files[file.content, file.file_path] = ManifestFileInfo(
                spec_id=manifest.partition_spec_id,
                partition=file.partition,
                size_bytes=file.file_size_in_bytes,
                record_count=file.record_count,
            )
    return files


def _manifest_changes(
    table: Table, snapshot: Snapshot, base: Snapshot | None
) -> Iterator[tuple[PartitionKey, SnapshotFileChange]]:
    before_manifests = (
        {item.manifest_path: item for item in base.manifests(table.io)} if base else {}
    )
    after_manifests = {item.manifest_path: item for item in snapshot.manifests(table.io)}
    # A manifest reused by both snapshots has the same live entries in both.
    shared_paths = before_manifests.keys() & after_manifests.keys()
    before = _live_files(table.io, before_manifests, shared_paths)
    after = _live_files(table.io, after_manifests, shared_paths)

    labels = PartitionLabels(table)

    for change, files, other in (("added", after, before), ("removed", before, after)):
        for (content, path), file in files.items():
            if (content, path) in other:
                continue

            yield (
                labels.key(file.spec_id, file.partition),
                SnapshotFileChange(
                    path=path,
                    change=change,
                    content=CONTENT_NAMES[content],
                    size_bytes=file.size_bytes,
                    record_count=file.record_count,
                ),
            )


def _count_file(counts: SnapshotChangeCounts, file: SnapshotFileChange) -> None:
    if file.content == "data":
        counts.data_files += 1
        counts.data_bytes += file.size_bytes
    else:
        counts.delete_files += 1
        counts.delete_bytes += file.size_bytes


class SnapshotChanges:
    def __init__(
        self,
        snapshot_id: int,
        parent_id: int | None,
        changes: Iterable[tuple[PartitionKey, SnapshotFileChange]],
        *,
        base_id: int | None,
    ):
        self.snapshot_id = str(snapshot_id)
        self.parent_id = str(parent_id) if parent_id is not None else None
        self.base_id = str(base_id) if base_id is not None else None
        self.totals = {"added": SnapshotChangeCounts(), "removed": SnapshotChangeCounts()}
        grouped = defaultdict(list)
        for partition, file in changes:
            grouped[partition].append(file)
            _count_file(self.totals[file.change], file)

        self.partitions = []
        self.files = []
        for (spec_id, values), files in sorted(
            grouped.items(), key=lambda item: (item[0][0], repr(item[0][1]))
        ):
            counts = {"added": SnapshotChangeCounts(), "removed": SnapshotChangeCounts()}
            for file in files:
                _count_file(counts[file.change], file)
            self.partitions.append(
                SnapshotPartitionChange(
                    index=len(self.partitions),
                    spec_id=spec_id,
                    values=dict(values),
                    added=counts["added"],
                    removed=counts["removed"],
                )
            )
            self.files.append(
                sorted(files, key=lambda file: (file.change, file.content, file.path))
            )

    @property
    def file_count(self) -> int:
        return sum(count.data_files + count.delete_files for count in self.totals.values())

    def page(self, page: int, page_size: int, partition: int | None) -> SnapshotChangesPage:
        start = (page - 1) * page_size
        stop = start + page_size
        result = SnapshotChangesPage(
            snapshot_id=self.snapshot_id,
            parent_snapshot_id=self.parent_id,
            base_snapshot_id=self.base_id,
            partition_count=len(self.partitions),
            added=self.totals["added"],
            removed=self.totals["removed"],
            page=page,
            page_size=page_size,
            total=len(self.partitions),
        )
        if partition is None:
            result.partitions = self.partitions[start:stop]
        else:
            if partition >= len(self.partitions):
                raise SnapshotChangesNotFoundError("Changed partition was not found")
            result.partition = self.partitions[partition]
            result.total = len(self.files[partition])
            result.files = self.files[partition][start:stop]
        return result


class SnapshotChangesCache:
    """Reuse immutable comparisons across pages, with a per-catalog LRU bound."""

    def __init__(self, max_entries: int = 8, max_files: int = 100_000):
        self._cache = MetadataReadCache[CacheKey, SnapshotChanges](
            max_entries, max_files, lambda changes: changes.file_count
        )

    def compare(
        self, table: Table, snapshot_id: int, base_snapshot_id: int | None = None
    ) -> SnapshotChanges:
        snapshot = table.snapshot_by_id(snapshot_id)
        if snapshot is None:
            raise SnapshotChangesNotFoundError(f"Snapshot {snapshot_id} is no longer retained")
        if table.metadata.format_version > 2:
            raise SnapshotComparisonError(
                "File comparison supports Iceberg format versions 1 and 2"
            )

        parent_id = snapshot.parent_snapshot_id
        base_id = parent_id if base_snapshot_id is None else base_snapshot_id
        base = table.snapshot_by_id(base_id) if base_id is not None else None
        if base_id is not None and base is None:
            if base_snapshot_id is None:
                raise SnapshotComparisonError(f"Parent snapshot {base_id} is no longer retained")
            raise SnapshotChangesNotFoundError(f"Base snapshot {base_id} is no longer retained")

        key = (
            table.metadata.table_uuid,
            snapshot.snapshot_id,
            snapshot.manifest_list,
            base_id,
            base.manifest_list if base else None,
        )

        def read() -> SnapshotChanges:
            try:
                changes = () if base_id == snapshot_id else _manifest_changes(table, snapshot, base)
                return SnapshotChanges(snapshot_id, parent_id, changes, base_id=base_id)
            except Exception as exc:
                raise CatalogConnectionError(
                    "Unable to read the Iceberg manifest metadata needed for this comparison"
                ) from exc

        return self._cache.get_or_read(key, read)
