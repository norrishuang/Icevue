import { useMemo, useState } from "react";
import { displayFieldPath, schemaFields } from "../schemaFields";
import type { MetadataConfiguration, TableDetail } from "../types";
import { EmptyState } from "./Common";
import { SchemaComparison } from "./SchemaComparison";

interface Definition {
  value: string;
  unresolved?: boolean;
}

interface ComparisonRow {
  key?: string;
  name: string;
  source?: Definition;
  target?: Definition;
}

function change({ source, target }: ComparisonRow): string {
  if (source?.unresolved || target?.unresolved) return "Unresolved";
  if (!source) return "Added";
  if (!target) return "Removed";
  return source.value === target.value ? "Matching" : "Changed";
}

function ComparisonRows({ title, rows, showMatches, empty }: {
  title: string;
  rows: ComparisonRow[];
  showMatches: boolean;
  empty: string;
}) {
  const visible = showMatches ? rows : rows.filter((row) => change(row) !== "Matching");
  if (!visible.length) return <p className="comparison-note">{empty}</p>;

  return (
    <div className="data-table-wrap" role="region" aria-label={`${title} comparison results`} tabIndex={0}>
      <table className="data-table comparison-table" aria-label={title}>
        <thead>
          <tr><th scope="col">Item</th><th scope="col">Change</th><th scope="col">Source</th><th scope="col">Target</th></tr>
        </thead>
        <tbody>
          {visible.map((row) => {
            const status = change(row);
            return (
              <tr key={row.key ?? row.name}>
                <th scope="row">{row.name}</th>
                <td className="schema-comparison__change" data-change={status}>{status}</td>
                <td>{row.source?.value === "" ? '""' : row.source?.value ?? "—"}</td>
                <td>{row.target?.value === "" ? '""' : row.target?.value ?? "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function layout(table: MetadataConfiguration, sameTable: boolean) {
  const paths = new Map(schemaFields(table.schema_version?.fields ?? []).map(({ field, path }) =>
    [field.id, displayFieldPath(path)] as const,
  ));
  const column = (id: number) => paths.get(id) ?? `Unresolved source (field ID ${id})`;
  const spec = table.partition_spec;
  const order = table.sort_order;

  return {
    partitions: spec?.fields.map((field) => ({
      value: `${displayFieldPath([field.name])} ← ${field.transform}(${column(field.source_id)})${
        sameTable ? ` · partition field ${field.field_id}, source field ${field.source_id}` : ""
      }`,
      unresolved: !paths.has(field.source_id),
    })),
    sort: order?.fields.map((field) => ({
      value: `${field.transform}(${column(field.source_id)}) · ${field.direction} · ${field.null_order}${
        sameTable ? ` · source field ${field.source_id}` : ""
      }`,
      unresolved: !paths.has(field.source_id),
    })),
  };
}

function byPosition(left: Definition[], right: Definition[]): ComparisonRow[] {
  return Array.from({ length: Math.max(left.length, right.length) }, (_, index) => ({
    name: String(index + 1), source: left[index], target: right[index],
  }));
}

function propertyRows(source: MetadataConfiguration, target: MetadataConfiguration): ComparisonRow[] {
  const keys = [...new Set([...Object.keys(source.properties), ...Object.keys(target.properties)])]
    .sort((a, b) => a.localeCompare(b));
  const property = (table: MetadataConfiguration, key: string) =>
    Object.hasOwn(table.properties, key) ? { value: table.properties[key] } : undefined;
  return [
    {
      name: "Iceberg format version",
      source: { value: String(source.format_version) },
      target: { value: String(target.format_version) },
    },
    ...keys.map((key) => ({ name: key, key: `property:${key}`, source: property(source, key), target: property(target, key) })),
  ];
}

function configuration(table: TableDetail): MetadataConfiguration {
  return {
    format_version: table.format_version,
    schema_version: table.schemas.find((item) => item.schema_id === table.current_schema_id) ?? null,
    partition_spec: table.partition_specs.find((item) => item.spec_id === table.default_spec_id) ?? null,
    sort_order: table.sort_orders.find((item) => item.order_id === table.default_sort_order_id) ?? null,
    properties: table.properties,
  };
}

export function TableComparison({ source, target, sourceCatalog, targetCatalog }: {
  source: TableDetail;
  target: TableDetail;
  sourceCatalog: string;
  targetCatalog: string;
}) {
  return (
    <div className="table-comparison">
      <dl className="comparison-tables">
        <div><dt>Source</dt><dd>{sourceCatalog} / <strong>{source.identifier}</strong></dd></div>
        <div><dt>Target</dt><dd>{targetCatalog} / <strong>{target.identifier}</strong></dd></div>
      </dl>
      <MetadataComparison source={configuration(source)} target={configuration(target)} />
    </div>
  );
}

export function MetadataComparison({ source, target, sameTable = false }: {
  source: MetadataConfiguration;
  target: MetadataConfiguration;
  sameTable?: boolean;
}) {
  const [showMatches, setShowMatches] = useState(false);
  const sourceLayout = useMemo(() => layout(source, sameTable), [source, sameTable]);
  const targetLayout = useMemo(() => layout(target, sameTable), [target, sameTable]);
  const properties = useMemo(() => propertyRows(source, target), [source, target]);
  const from = source.schema_version;
  const to = target.schema_version;

  return (
    <>
      <label className="comparison-checkbox">
        <input type="checkbox" checked={showMatches} onChange={(event) => setShowMatches(event.target.checked)} />
        Show matching values
      </label>
      <section aria-label="Schema comparison">
        <h2>Schema</h2>
        {from && to ? <SchemaComparison from={from} to={to} match={sameTable ? "id" : "path"} showMatches={showMatches} /> : (
          <EmptyState title="Schema unavailable" detail="Both tables need a current schema for comparison." />
        )}
      </section>
      <section aria-label="Partition spec comparison">
        <h2>Partition spec</h2>
        {sourceLayout.partitions && targetLayout.partitions ? (
          <ComparisonRows title="Partition fields" showMatches={showMatches}
            rows={byPosition(sourceLayout.partitions, targetLayout.partitions)}
            empty={!sourceLayout.partitions.length && !targetLayout.partitions.length
              ? "Both tables are unpartitioned." : "Partition specs match."} />
        ) : <p className="comparison-note">A default partition spec is unavailable.</p>}
      </section>
      <section aria-label="Sort order comparison">
        <h2>Sort order</h2>
        {sourceLayout.sort && targetLayout.sort ? (
          <ComparisonRows title="Sort fields" showMatches={showMatches}
            rows={byPosition(sourceLayout.sort, targetLayout.sort)}
            empty={!sourceLayout.sort.length && !targetLayout.sort.length
              ? "Both tables are unsorted." : "Sort orders match."} />
        ) : <p className="comparison-note">A default sort order is unavailable.</p>}
      </section>
      <section aria-label="Table properties comparison">
        <h2>Table properties</h2>
        <ComparisonRows title="Table properties" showMatches={showMatches} rows={properties}
          empty="Iceberg format versions and stored table properties match." />
      </section>
    </>
  );
}
