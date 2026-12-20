import { useMemo } from "react";
import type { SchemaField, SchemaVersion } from "../types";
import { EmptyState } from "./Common";

interface FieldAtPath {
  field: SchemaField;
  path: string;
}

interface FieldChange {
  label: string;
  before: string | null;
  after: string | null;
}

interface SchemaChange extends FieldChange {
  id: number;
  path: string;
}

function indexFields(fields: SchemaField[]): Map<number, FieldAtPath> {
  const byId = new Map<number, FieldAtPath>();

  function visit(siblings: SchemaField[], prefix: string) {
    for (const field of siblings) {
      const path = `${prefix}${field.name}`;
      byId.set(field.id, { field, path });
      if (field.children) visit(field.children, `${path}.`);
    }
  }

  visit(fields, "");
  return byId;
}

function requirement(field: SchemaField): string {
  return field.required ? "Required" : "Optional";
}

function describe(field: SchemaField): string {
  return `${field.type_kind ?? field.type} · ${requirement(field)}`;
}

function compareFields(before: SchemaField, after: SchemaField): FieldChange[] {
  // Compare a container's own type separately from changes to its children.
  const values: FieldChange[] = [
    { label: "Renamed", before: before.name, after: after.name },
    {
      label: "Type changed",
      before: before.type_kind ?? before.type,
      after: after.type_kind ?? after.type,
    },
    { label: "Requiredness changed", before: requirement(before), after: requirement(after) },
    { label: "Documentation changed", before: before.doc, after: after.doc },
  ];
  return values.filter((change) => change.before !== change.after);
}

function compareSchemas(from: SchemaVersion, to: SchemaVersion) {
  const before = indexFields(from.fields);
  const after = indexFields(to.fields);
  const changes: SchemaChange[] = [];
  // Keep the destination's field order, then show removed fields in source order.
  for (const [id, target] of after) {
    const source = before.get(id);
    const fieldChanges = source
      ? compareFields(source.field, target.field)
      : [{ label: "Added", before: null, after: describe(target.field) }];
    for (const change of fieldChanges) changes.push({ id, path: target.path, ...change });
  }
  for (const [id, source] of before) {
    if (!after.has(id)) {
      changes.push({ id, path: source.path, label: "Removed", before: describe(source.field), after: null });
    }
  }
  return changes;
}

export function SchemaComparison({ from, to }: { from: SchemaVersion; to: SchemaVersion }) {
  const changes = useMemo(() => compareSchemas(from, to), [from, to]);

  if (changes.length === 0) {
    return <EmptyState title="No field changes" detail={`Schema ${from.schema_id} and Schema ${to.schema_id} have the same field definitions.`} />;
  }

  return (
    <div className="data-table-wrap" role="region" aria-label="Schema comparison results" tabIndex={0}>
      <table className="data-table schema-comparison" aria-label="Schema changes">
        <thead>
          <tr>
            <th className="cell-id" scope="col">ID</th>
            <th scope="col">Field</th>
            <th scope="col">Change</th>
            <th scope="col">Before</th>
            <th scope="col">After</th>
          </tr>
        </thead>
        <tbody>
          {changes.map(({ id, path, label, before, after }) => (
            <tr key={`${id}-${label}`}>
              <td className="cell-id">{id}</td>
              <td><strong>{path}</strong></td>
              <td className="schema-comparison__change" data-change={label}>{label}</td>
              <td>{before ?? "—"}</td>
              <td>{after ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
