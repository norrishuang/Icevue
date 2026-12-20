import { useMemo } from "react";
import { displayFieldPath, schemaFields } from "../schemaFields";
import type { SchemaField, SchemaVersion } from "../types";
import { EmptyState } from "./Common";

interface FieldChange {
  label: string;
  before: string | null;
  after: string | null;
}

interface SchemaChange extends FieldChange {
  key: string | number;
  path: string;
}

type MatchFields = "id" | "path";

function indexFields(fields: SchemaField[], match: MatchFields) {
  return new Map(schemaFields(fields).map(({ field, path }) => [
    match === "id" ? field.id : JSON.stringify(path),
    { field, path: match === "id" ? path.join(".") : displayFieldPath(path) },
  ] as const));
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

function compareSchemas(from: SchemaVersion, to: SchemaVersion, match: MatchFields, showMatches: boolean) {
  const before = indexFields(from.fields, match);
  const after = indexFields(to.fields, match);
  const changes: SchemaChange[] = [];
  // Keep the destination's field order, then show removed fields in source order.
  for (const [key, target] of after) {
    const source = before.get(key);
    const fieldChanges = source
      ? compareFields(source.field, target.field)
      : [{ label: "Added", before: null, after: describe(target.field) }];
    if (showMatches && fieldChanges.length === 0) {
      const value = describe(target.field);
      fieldChanges.push({ label: "Matching", before: value, after: value });
    }
    for (const change of fieldChanges) changes.push({ key, path: target.path, ...change });
  }
  for (const [key, source] of before) {
    if (!after.has(key)) {
      changes.push({ key, path: source.path, label: "Removed", before: describe(source.field), after: null });
    }
  }
  return changes;
}

export function SchemaComparison({ from, to, match = "id", showMatches = false }: {
  from: SchemaVersion;
  to: SchemaVersion;
  match?: MatchFields;
  showMatches?: boolean;
}) {
  const changes = useMemo(() => compareSchemas(from, to, match, showMatches), [from, to, match, showMatches]);

  if (changes.length === 0) {
    return <EmptyState title="No field changes" detail={match === "id" ? `Schema ${from.schema_id} and Schema ${to.schema_id} have the same field definitions.` : "The tables have the same field definitions by path."} />;
  }

  return (
    <div className="data-table-wrap" role="region" aria-label="Schema comparison results" tabIndex={0}>
      <table className="data-table schema-comparison" aria-label="Schema changes">
        <thead>
          <tr>
            {match === "id" && <th className="cell-id" scope="col">ID</th>}
            <th scope="col">Field</th>
            <th scope="col">Change</th>
            <th scope="col">{match === "id" ? "Before" : "Source"}</th>
            <th scope="col">{match === "id" ? "After" : "Target"}</th>
          </tr>
        </thead>
        <tbody>
          {changes.map(({ key, path, label, before, after }) => (
            <tr key={JSON.stringify([key, label])}>
              {match === "id" && <td className="cell-id">{key}</td>}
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
