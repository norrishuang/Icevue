"""File size distribution and partition diagnostics for an Iceberg snapshot."""

from bisect import bisect_left
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from itertools import chain
from operator import attrgetter

from icevue.errors import SmallFilesNotFoundError
from icevue.file_sizes import MIB, build_distribution
from icevue.models import (
    FileSizeDistribution,
    SmallFile,
    SmallFilePartition,
    SmallFileSort,
    SmallFilesPage,
    TableHealth,
)
from icevue.partition_values import PartitionKey

DEFAULT_SMALL_FILE_THRESHOLD = 32 * MIB


@dataclass(frozen=True, slots=True)
class DataFileSize:
    path: str
    size_bytes: int
    record_count: int


@dataclass(frozen=True, slots=True)
class PartitionFiles:
    key: PartitionKey
    files: list[DataFileSize]
    total_bytes: int

    def small_file_count(self, threshold: int) -> int:
        return bisect_left(self.files, threshold, key=attrgetter("size_bytes"))

    def summary(self, index: int, small_count: int) -> SmallFilePartition:
        spec_id, values = self.key
        return SmallFilePartition(
            index=index,
            spec_id=spec_id,
            values=dict(values),
            data_file_count=len(self.files),
            small_file_count=small_count,
            total_bytes=self.total_bytes,
        )


class FileSizeIndex:
    def __init__(
        self,
        snapshot_id: int,
        manifests: Iterable[tuple[list[tuple[PartitionKey, DataFileSize]], int, int]],
    ):
        self.snapshot_id = snapshot_id
        grouped: dict[PartitionKey, list[DataFileSize]] = defaultdict(list)
        delete_count = delete_bytes = 0
        self.manifest_count = 0
        for files, count, size in manifests:
            self.manifest_count += 1
            delete_count += count
            delete_bytes += size
            for key, file in files:
                grouped[key].append(file)

        self.partitions = []
        for key in sorted(grouped, key=lambda key: (key[0], repr(key[1]))):
            files = grouped[key]
            files.sort(key=attrgetter("size_bytes", "path"))
            total_bytes = sum(file.size_bytes for file in files)
            self.partitions.append(PartitionFiles(key, files, total_bytes))

        self._distribution = build_distribution(
            (
                (file.size_bytes, file.record_count)
                for file in chain.from_iterable(partition.files for partition in self.partitions)
            ),
            snapshot_id=snapshot_id,
            target_bytes=0,  # Applied per histogram request to reflect current table settings.
            delete_file_count=delete_count,
            delete_file_bytes=delete_bytes,
        )

    @property
    def file_count(self) -> int:
        return self._distribution.data_file_count

    def distribution(self, target: int, source: str) -> FileSizeDistribution:
        return self._distribution.model_copy(
            update={
                "target_file_size_bytes": target,
                "target_file_size_source": source,
            }
        )

    def health(self) -> TableHealth:
        threshold = DEFAULT_SMALL_FILE_THRESHOLD
        small_files = most_small_files = 0
        top_index = None
        for index, partition in enumerate(self.partitions):
            count = partition.small_file_count(threshold)
            small_files += count
            if count > most_small_files:
                most_small_files = count
                top_index = index

        top_partition = (
            self.partitions[top_index].summary(top_index, most_small_files)
            if top_index is not None else None
        )

        return TableHealth(
            snapshot_id=str(self.snapshot_id),
            threshold_bytes=threshold,
            data_file_count=self.file_count,
            small_file_count=small_files,
            delete_file_count=self._distribution.delete_file_count,
            delete_file_bytes=self._distribution.delete_file_bytes,
            manifest_count=self.manifest_count,
            top_partition=top_partition,
        )

    def page(
        self,
        threshold: int,
        sort: SmallFileSort,
        page: int,
        page_size: int,
        partition: int | None,
    ) -> SmallFilesPage:
        start = (page - 1) * page_size
        stop = start + page_size
        result = SmallFilesPage(
            snapshot_id=str(self.snapshot_id),
            threshold_bytes=threshold,
            page=page,
            page_size=page_size,
            total=0,
        )

        if partition is not None:
            if partition >= len(self.partitions):
                raise SmallFilesNotFoundError("Partition was not found in this snapshot")
            group = self.partitions[partition]
            count = group.small_file_count(threshold)
            result.partition = group.summary(partition, count)
            result.total = count
            result.files = [
                SmallFile(
                    path=file.path, size_bytes=file.size_bytes, record_count=file.record_count
                )
                for file in group.files[start : min(stop, count)]
            ]
            return result

        ranked = []
        for index, group in enumerate(self.partitions):
            count = group.small_file_count(threshold)
            if count:
                score = {
                    "count": count,
                    "ratio": count / len(group.files),
                    "bytes": group.total_bytes,
                }[sort]
                ranked.append((-score, -count, index))
        ranked.sort()
        result.total = len(ranked)
        result.partitions = [
            self.partitions[index].summary(index, -negative_count)
            for _, negative_count, index in ranked[start:stop]
        ]
        return result
