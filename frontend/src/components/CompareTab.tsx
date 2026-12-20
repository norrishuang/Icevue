import { useEffect, useMemo, useState } from "react";
import { GitCompareArrows } from "lucide-react";
import { getCatalog, getTable } from "../api";
import type { CatalogConfig, CatalogTree, TableDetail, TableRef } from "../types";
import { EmptyState, ErrorState, LoadingState } from "./Common";
import { TableComparison } from "./TableComparison";

function tableKey(table: TableRef): string {
  return JSON.stringify([table.namespace, table.name]);
}

function TargetComparison({ catalog, source, sourceCatalog, target }: {
  catalog: CatalogConfig;
  source: TableDetail;
  sourceCatalog: string;
  target: TableRef;
}) {
  const [detail, setDetail] = useState<TableDetail | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const { namespace, name } = target;

  useEffect(() => {
    const controller = new AbortController();
    getTable(catalog.id, { namespace, name }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setDetail(result);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : "Unable to load target table");
        }
      });
    return () => controller.abort();
  }, [catalog.id, namespace, name, retry]);

  if (error) {
    return <ErrorState title="Target table unavailable" message={error} onRetry={() => {
      setError("");
      setRetry((value) => value + 1);
    }} />;
  }
  if (!detail) return <LoadingState label={`Loading target table ${namespace}.${name}`} />;
  return <TableComparison source={source} target={detail}
    sourceCatalog={sourceCatalog} targetCatalog={catalog.name} />;
}

function TargetTables({ catalog, source, sourceCatalog }: {
  catalog: CatalogConfig;
  source: TableDetail;
  sourceCatalog: string;
}) {
  const [tree, setTree] = useState<CatalogTree | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const tables = useMemo(() => new Map(
    tree?.namespaces.flatMap((item) => item.tables.map((table) => [tableKey(table), table] as const)),
  ), [tree]);
  const sourceKey = tableKey(source);
  const targetKey = selectedKey ?? (tables.has(sourceKey) ? sourceKey : "");
  const target = tables.get(targetKey);

  useEffect(() => {
    const controller = new AbortController();
    getCatalog(catalog.id, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setTree(result);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : "Unable to list target tables");
        }
      });
    return () => controller.abort();
  }, [catalog.id, retry]);

  if (error) {
    return <ErrorState title="Target Catalog unavailable" message={error} onRetry={() => {
      setError("");
      setRetry((value) => value + 1);
    }} />;
  }
  if (!tree) return <LoadingState label={`Loading tables from ${catalog.name}`} />;
  if (tables.size === 0) {
    return <EmptyState title="Target Catalog is empty" detail="There are no Iceberg tables to compare." />;
  }

  return (
    <>
      <label className="select-control compare-picker">
        <span>Target table</span>
        <select value={targetKey} onChange={(event) => setSelectedKey(event.target.value)}>
          <option value="">Select a table</option>
          {tree.namespaces.filter((item) => item.tables.length > 0).map((item) => (
            <optgroup key={item.namespace} label={item.display_name}>
              {item.tables.map((table) => (
                <option key={tableKey(table)} value={tableKey(table)}>{table.namespace}.{table.name}</option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      {target ? (
        <TargetComparison key={targetKey} catalog={catalog} source={source}
          sourceCatalog={sourceCatalog} target={target} />
      ) : <EmptyState title="Select a target table" detail="Choose the table to compare with the current table." />}
    </>
  );
}

export function CompareTab({ source, sourceCatalog, sourceCatalogId, catalogs }: {
  source: TableDetail;
  sourceCatalog: string;
  sourceCatalogId: string;
  catalogs: CatalogConfig[];
}) {
  const [catalogId, setCatalogId] = useState<string | null>(null);
  const choices = catalogs.filter((catalog) => catalog.id !== sourceCatalogId);
  const selectedId = catalogId ?? (choices.length === 1 ? choices[0].id : "");
  const target = choices.find((catalog) => catalog.id === selectedId);

  if (!choices.length) {
    return <EmptyState icon={<GitCompareArrows size={25} />} title="Add another Catalog"
      detail="Configure a second Catalog in Catalog settings to compare tables." />;
  }

  return (
    <div className="tab-content compare-tab">
      <label className="select-control compare-picker">
        <span>Target Catalog</span>
        <select value={target?.id ?? ""} onChange={(event) => setCatalogId(event.target.value)}>
          <option value="">Select a Catalog</option>
          {choices.map((catalog) => <option key={catalog.id} value={catalog.id}>{catalog.name}</option>)}
        </select>
      </label>
      {target ? (
        <TargetTables key={target.id} catalog={target} source={source} sourceCatalog={sourceCatalog} />
      ) : <EmptyState title="Select a target Catalog" detail="Choose a Catalog to browse its tables." />}
    </div>
  );
}
