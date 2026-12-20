"""Resolve historical partition values from the spec of each manifest."""

from pyiceberg.table import Table
from pyiceberg.typedef import Record

PartitionValues = tuple[tuple[str, str | None], ...]
PartitionKey = tuple[int, PartitionValues]


class PartitionLabels:
    def __init__(self, table: Table):
        self._specs = table.specs()
        source_ids = {field.source_id for spec in self._specs.values() for field in spec.fields}
        self._source_types = {
            field_id: schema.find_type(field_id)
            for schema in table.metadata.schemas
            for field_id in source_ids & schema.field_ids
        }

    def key(self, spec_id: int, partition: Record) -> PartitionKey:
        values = []
        for index, field in enumerate(self._specs[spec_id].fields):
            value = partition[index]
            source_type = self._source_types.get(field.source_id)
            if value is not None:
                value = (
                    field.transform.to_human_string(source_type, value)
                    if source_type is not None
                    else str(value)
                )
            values.append((field.name, value))
        return spec_id, tuple(values)
