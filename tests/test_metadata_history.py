from unittest.mock import Mock

import pytest
from pyiceberg.io.pyarrow import PyArrowFileIO
from pyiceberg.serializers import ToOutputFile
from pyiceberg.table import Table
from pyiceberg.table.metadata import TableMetadataUtil

from icevue.catalog import IcebergCatalogService
from icevue.errors import (
    CatalogConnectionError,
    MetadataComparisonError,
    MetadataVersionNotFoundError,
)


def test_reads_only_the_retained_metadata_pair(tmp_path):
    initial_path = tmp_path / "initial.gz.metadata.json"
    middle_path = tmp_path / "middle.metadata.json"
    current_path = tmp_path / "current.metadata.json"
    metadata = {
        "format-version": 2,
        "table-uuid": "9c12d441-03fe-4693-9a96-a0705ddf69c1",
        "location": str(tmp_path),
        "last-sequence-number": 0,
        "last-updated-ms": 1000,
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
        "properties": {"write.target-file-size-bytes": "268435456"},
    }
    initial = TableMetadataUtil.parse_obj(metadata)
    middle_log = [{"metadata-file": str(initial_path), "timestamp-ms": 1000}]
    middle = TableMetadataUtil.parse_obj(
        {
            **metadata,
            "last-updated-ms": 2000,
            "current-schema-id": 1,
            "schemas": [
                *metadata["schemas"],
                {
                    "type": "struct",
                    "schema-id": 1,
                    "fields": [{"id": 1, "name": "customer_id", "type": "long", "required": True}],
                },
            ],
            "metadata-log": middle_log,
        }
    )
    current = TableMetadataUtil.parse_obj(
        {
            **metadata,
            "schemas": middle.model_dump(by_alias=True)["schemas"],
            "current-schema-id": 1,
            "last-updated-ms": 3000,
            "metadata-log": [
                *middle_log,
                {"metadata-file": str(middle_path), "timestamp-ms": 2000},
            ],
            "properties": {"write.target-file-size-bytes": "536870912"},
        }
    )

    io = PyArrowFileIO()
    ToOutputFile.table_metadata(initial, io.new_output(str(initial_path)))
    ToOutputFile.table_metadata(middle, io.new_output(str(middle_path)))
    io.new_input = Mock(wraps=io.new_input)
    table = Table(("db", "logs"), current, str(current_path), io, None)
    service = object.__new__(IcebergCatalogService)
    service._load_table = Mock(return_value=table)

    detail = service.table("db", "logs")
    initial_version, middle_version, current_version = detail.metadata_versions
    assert [item.timestamp_ms for item in detail.metadata_versions] == [1000, 2000, 3000]
    assert current_version.current
    assert detail.snapshots == []
    io.new_input.assert_not_called()

    with pytest.raises(MetadataVersionNotFoundError, match="no longer retained"):
        service.metadata_changes("db", "logs", str(tmp_path / "another.metadata.json"))
    with pytest.raises(MetadataComparisonError, match="No earlier retained"):
        service.metadata_changes("db", "logs", initial_version.id)
    io.new_input.assert_not_called()

    schema_change = service.metadata_changes("db", "logs", middle_version.id)
    assert schema_change.before.schema_version.fields[0].name == "id"
    assert schema_change.after.schema_version.fields[0].name == "customer_id"
    assert schema_change.before.properties == schema_change.after.properties
    assert [call.args[0] for call in io.new_input.call_args_list] == [
        str(initial_path),
        str(middle_path),
    ]

    io.new_input.reset_mock()
    property_change = service.metadata_changes("db", "logs", current_version.id)
    assert property_change.before_version == middle_version
    assert property_change.before.properties != property_change.after.properties
    io.new_input.assert_called_once_with(str(middle_path))

    middle_path.unlink()
    with pytest.raises(
        CatalogConnectionError, match="Unable to read the retained Iceberg metadata"
    ):
        service.metadata_changes("db", "logs", current_version.id)
