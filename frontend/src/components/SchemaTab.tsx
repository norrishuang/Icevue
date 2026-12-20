import { useMemo, useState } from "react";
import { Braces, Check, GitCompareArrows, Search } from "lucide-react";
import type { SchemaVersion, SchemaVersionPair, TableDetail } from "../types";
import { EmptyState } from "./Common";
import { SchemaComparison } from "./SchemaComparison";

function SchemaSelect({ label, schemas, value, onChange }: {
  label: string;
  schemas: SchemaVersion[];
  value: number;
  onChange: (id: number) => void;
}) {
  return (
    <label className="select-control">
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(Number(event.target.value))}>
        {schemas.map((schema) => (
          <option key={schema.schema_id} value={schema.schema_id}>
            Schema {schema.schema_id}{schema.current ? " · current" : ""}
          </option>
        ))}
      </select>
    </label>
  );
}

export function SchemaTab({ table, initialSchemaId, initialComparison }: {
  table: TableDetail;
  initialSchemaId?: number;
  initialComparison?: SchemaVersionPair;
}) {
  const current = table.schemas.find((schema) => schema.current) ?? table.schemas[0];
  const [schemaId, setSchemaId] = useState(initialSchemaId ?? current?.schema_id ?? 0);
  const [query, setQuery] = useState("");
  const [comparison, setComparison] = useState<SchemaVersionPair | null>(initialComparison ?? null);
  const schema = table.schemas.find((item) => item.schema_id === schemaId) ?? current;
  const fields = useMemo(() => {
    const lowered = query.trim().toLowerCase();
    if (!lowered) return schema?.fields ?? [];
    return (schema?.fields ?? []).filter((field) =>
      `${field.name} ${field.type} ${field.doc ?? ""}`.toLowerCase().includes(lowered),
    );
  }, [query, schema]);

  if (!schema) {
    return <EmptyState title="No schema" detail="No schema metadata was returned." />;
  }

  const from = table.schemas.find((item) => item.schema_id === comparison?.fromId);
  const to = table.schemas.find((item) => item.schema_id === comparison?.toId);
  const comparing = Boolean(from && to);

  function startComparison(selected: SchemaVersion) {
    const index = table.schemas.indexOf(selected);
    const previous = table.schemas[index - 1];
    const source = previous ?? selected;
    const target = previous ? selected : table.schemas[index + 1];
    setComparison({ fromId: source.schema_id, toId: target.schema_id });
  }

  return (
    <div className="tab-content">
      <div className="table-toolbar schema-toolbar">
        <div className="toolbar-title">
          <Braces size={17} />
          {comparing ? <strong>Schema changes</strong> : (
            <>
              <strong>{schema.fields.length} fields</strong>
              <span>Schema ID {schema.schema_id}</span>
            </>
          )}
        </div>
        {from && to ? (
          <>
            <SchemaSelect label="From" schemas={table.schemas} value={from.schema_id}
              onChange={(fromId) => setComparison({ fromId, toId: to.schema_id })} />
            <SchemaSelect label="To" schemas={table.schemas} value={to.schema_id}
              onChange={(toId) => setComparison({ fromId: from.schema_id, toId })} />
          </>
        ) : (
          <>
            <label className="compact-search">
              <Search size={14} />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Filter fields"
              />
            </label>
            <SchemaSelect label="Version" schemas={table.schemas} value={schema.schema_id}
              onChange={setSchemaId} />
          </>
        )}
        {table.schemas.length > 1 && (
          <button className="button" onClick={() => comparing ? setComparison(null) : startComparison(schema)}>
            <GitCompareArrows size={15} />
            {comparing ? "Back to fields" : "Compare versions"}
          </button>
        )}
      </div>
      {from && to ? <SchemaComparison from={from} to={to} /> : (
        <div className="data-table-wrap">
          <table className="data-table schema-table">
            <thead>
              <tr>
                <th className="cell-id">ID</th>
                <th>Column</th>
                <th>Type</th>
                <th>Required</th>
                <th>Documentation</th>
              </tr>
            </thead>
            <tbody>
              {fields.map((field) => (
                <tr key={field.id}>
                  <td className="cell-id">{field.id}</td>
                  <td><strong>{field.name}</strong></td>
                  <td><code className="type-code">{field.type}</code></td>
                  <td>
                    {field.required ? (
                      <span className="required-badge"><Check size={12} /> Required</span>
                    ) : (
                      <span className="muted">Optional</span>
                    )}
                  </td>
                  <td className="cell-doc">{field.doc ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {fields.length === 0 && (
            <EmptyState title="No matching fields" detail={`No fields match “${query}”.`} />
          )}
        </div>
      )}
    </div>
  );
}

