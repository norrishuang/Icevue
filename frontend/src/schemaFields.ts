import type { SchemaField } from "./types";

export function schemaFields(fields: SchemaField[], prefix: string[] = []): {
  field: SchemaField;
  path: string[];
}[] {
  return fields.flatMap((field) => {
    const path = [...prefix, field.name];
    return [{ field, path }, ...schemaFields(field.children ?? [], path)];
  });
}

export function displayFieldPath(path: string[]): string {
  return path.map((name) => /^[\p{L}\p{N}_-]+$/u.test(name) ? name : JSON.stringify(name)).join(".");
}
