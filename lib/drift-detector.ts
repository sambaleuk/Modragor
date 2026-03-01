import { readFile } from "node:fs/promises";

import {
  buildRelationalPlan,
  loadModelFromFile,
  type ModelDocument,
  type OnDeleteRule,
  type RelationalPlan
} from "./model-parser";

export interface SnapshotColumn {
  type: string;
  nullable: boolean;
  primary?: boolean;
}

export interface SnapshotForeignKey {
  column: string;
  referencesTable: string;
  referencesColumn: string;
  onDelete?: string;
}

export interface SnapshotIndex {
  name: string;
  fields: string[];
  unique?: boolean;
}

export interface SnapshotTable {
  columns: Record<string, SnapshotColumn>;
  foreignKeys?: SnapshotForeignKey[];
  indexes?: SnapshotIndex[];
}

export interface DatabaseSchemaSnapshot {
  tables: Record<string, SnapshotTable>;
}

export type DriftSeverity = "error" | "warn";

export interface DriftIssue {
  severity: DriftSeverity;
  code:
    | "missing_table"
    | "unexpected_table"
    | "missing_column"
    | "unexpected_column"
    | "column_type_mismatch"
    | "column_nullable_mismatch"
    | "missing_foreign_key"
    | "missing_index";
  message: string;
}

export interface DriftReport {
  hasDrift: boolean;
  issues: DriftIssue[];
}

function normalizeType(type: string): string {
  return type.replace(/\s+/g, " ").trim().toUpperCase();
}

function normalizeOnDelete(rule: string | undefined): string {
  if (!rule) {
    return "NO ACTION";
  }

  const normalized = rule.replace(/_/g, " ").toUpperCase();
  switch (normalized) {
    case "CASCADE":
    case "RESTRICT":
    case "SET NULL":
    case "NO ACTION":
      return normalized;
    default:
      return normalized;
  }
}

function onDeleteToSql(rule: OnDeleteRule): string {
  switch (rule) {
    case "cascade":
      return "CASCADE";
    case "restrict":
      return "RESTRICT";
    case "set_null":
      return "SET NULL";
    case "no_action":
      return "NO ACTION";
    default: {
      const exhaustive: never = rule;
      return exhaustive;
    }
  }
}

function buildExpectedSnapshotFromPlan(plan: RelationalPlan): DatabaseSchemaSnapshot {
  const tables: Record<string, SnapshotTable> = {};

  for (const table of plan.tables) {
    const columns: Record<string, SnapshotColumn> = {};

    for (const column of table.columns) {
      columns[column.name] = {
        type: normalizeType(column.sqlType),
        nullable: column.nullable,
        primary: column.primary
      };
    }

    tables[table.tableName] = {
      columns,
      foreignKeys: plan.foreignKeys
        .filter((foreignKey) => foreignKey.table === table.tableName)
        .map((foreignKey) => ({
          column: foreignKey.column,
          referencesTable: foreignKey.referencesTable,
          referencesColumn: foreignKey.referencesColumn,
          onDelete: onDeleteToSql(foreignKey.onDelete)
        })),
      indexes: table.indexes.map((index) => ({
        name: index.name ?? `idx_${table.tableName}_${index.fields.join("_")}`,
        fields: index.fields,
        unique: index.unique ?? false
      }))
    };
  }

  for (const joinTable of plan.joinTables) {
    tables[joinTable.name] = {
      columns: {
        [joinTable.leftColumn]: {
          type: "UUID",
          nullable: false,
          primary: true
        },
        [joinTable.rightColumn]: {
          type: "UUID",
          nullable: false,
          primary: true
        }
      },
      foreignKeys: [
        {
          column: joinTable.leftColumn,
          referencesTable: joinTable.leftTable,
          referencesColumn: "id",
          onDelete: "CASCADE"
        },
        {
          column: joinTable.rightColumn,
          referencesTable: joinTable.rightTable,
          referencesColumn: "id",
          onDelete: "CASCADE"
        }
      ],
      indexes: []
    };
  }

  return { tables };
}

function parseSnapshot(raw: unknown): DatabaseSchemaSnapshot {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Snapshot root must be an object");
  }

  const asRecord = raw as Record<string, unknown>;
  const tablesRaw = asRecord.tables;
  if (typeof tablesRaw !== "object" || tablesRaw === null || Array.isArray(tablesRaw)) {
    throw new Error("Snapshot must define a 'tables' object");
  }

  return raw as DatabaseSchemaSnapshot;
}

export function buildExpectedSnapshot(model: ModelDocument): DatabaseSchemaSnapshot {
  return buildExpectedSnapshotFromPlan(buildRelationalPlan(model));
}

export function detectDrift(expected: DatabaseSchemaSnapshot, actual: DatabaseSchemaSnapshot): DriftReport {
  const issues: DriftIssue[] = [];

  const expectedTableNames = Object.keys(expected.tables);
  const actualTableNames = Object.keys(actual.tables);

  for (const expectedTableName of expectedTableNames) {
    const expectedTable = expected.tables[expectedTableName];
    const actualTable = actual.tables[expectedTableName];

    if (!actualTable) {
      issues.push({
        severity: "error",
        code: "missing_table",
        message: `Expected table '${expectedTableName}' is missing from schema snapshot`
      });
      continue;
    }

    for (const [expectedColumnName, expectedColumn] of Object.entries(expectedTable.columns)) {
      const actualColumn = actualTable.columns[expectedColumnName];

      if (!actualColumn) {
        issues.push({
          severity: "error",
          code: "missing_column",
          message: `Expected column '${expectedTableName}.${expectedColumnName}' is missing`
        });
        continue;
      }

      if (normalizeType(expectedColumn.type) !== normalizeType(actualColumn.type)) {
        issues.push({
          severity: "error",
          code: "column_type_mismatch",
          message:
            `Column '${expectedTableName}.${expectedColumnName}' type mismatch: ` +
            `expected '${expectedColumn.type}', got '${actualColumn.type}'`
        });
      }

      if (expectedColumn.nullable !== actualColumn.nullable) {
        issues.push({
          severity: "error",
          code: "column_nullable_mismatch",
          message:
            `Column '${expectedTableName}.${expectedColumnName}' nullability mismatch: ` +
            `expected '${expectedColumn.nullable}', got '${actualColumn.nullable}'`
        });
      }
    }

    for (const actualColumnName of Object.keys(actualTable.columns)) {
      if (!expectedTable.columns[actualColumnName]) {
        issues.push({
          severity: "warn",
          code: "unexpected_column",
          message: `Unexpected column '${expectedTableName}.${actualColumnName}' found in snapshot`
        });
      }
    }

    for (const expectedForeignKey of expectedTable.foreignKeys ?? []) {
      const hasForeignKey = (actualTable.foreignKeys ?? []).some((actualForeignKey) => {
        return (
          actualForeignKey.column === expectedForeignKey.column &&
          actualForeignKey.referencesTable === expectedForeignKey.referencesTable &&
          actualForeignKey.referencesColumn === expectedForeignKey.referencesColumn &&
          normalizeOnDelete(actualForeignKey.onDelete) === normalizeOnDelete(expectedForeignKey.onDelete)
        );
      });

      if (!hasForeignKey) {
        issues.push({
          severity: "error",
          code: "missing_foreign_key",
          message:
            `Missing foreign key '${expectedTableName}.${expectedForeignKey.column}' -> ` +
            `'${expectedForeignKey.referencesTable}.${expectedForeignKey.referencesColumn}'`
        });
      }
    }

    for (const expectedIndex of expectedTable.indexes ?? []) {
      const hasIndex = (actualTable.indexes ?? []).some((actualIndex) => {
        return (
          actualIndex.name === expectedIndex.name ||
          (actualIndex.fields.join(",") === expectedIndex.fields.join(",") &&
            Boolean(actualIndex.unique) === Boolean(expectedIndex.unique))
        );
      });

      if (!hasIndex) {
        issues.push({
          severity: "warn",
          code: "missing_index",
          message: `Expected index '${expectedIndex.name}' on '${expectedTableName}' is missing`
        });
      }
    }
  }

  for (const actualTableName of actualTableNames) {
    if (!expected.tables[actualTableName]) {
      issues.push({
        severity: "warn",
        code: "unexpected_table",
        message: `Unexpected table '${actualTableName}' found in snapshot`
      });
    }
  }

  return {
    hasDrift: issues.some((issue) => issue.severity === "error"),
    issues
  };
}

export interface DriftRunOptions {
  modelPath: string;
  snapshotPath: string;
}

export async function runDriftDetectionFromFiles(options: DriftRunOptions): Promise<{
  expected: DatabaseSchemaSnapshot;
  actual: DatabaseSchemaSnapshot;
  report: DriftReport;
}> {
  const model = await loadModelFromFile(options.modelPath);
  const expected = buildExpectedSnapshot(model);

  const snapshotRaw = await readFile(options.snapshotPath, "utf8");
  const parsedSnapshot = parseSnapshot(JSON.parse(snapshotRaw) as unknown);

  const report = detectDrift(expected, parsedSnapshot);

  return {
    expected,
    actual: parsedSnapshot,
    report
  };
}
