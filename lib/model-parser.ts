import { readFile } from "node:fs/promises";

export type AttributeType =
  | "uuid"
  | "string"
  | "text"
  | "integer"
  | "number"
  | "boolean"
  | "timestamp"
  | "date"
  | "json"
  | "state";

export type OnDeleteRule = "cascade" | "restrict" | "set_null" | "no_action";

export interface AttributeConstraints {
  min_length?: number;
  max_length?: number;
  min?: number;
  max?: number;
  pattern?: string;
  precision?: number;
  scale?: number;
  enum?: Array<string | number | boolean | null>;
}

export interface AttributeDefinition {
  type: AttributeType;
  primary?: boolean;
  required?: boolean;
  auto?: boolean;
  ref?: string;
  default?: unknown;
  constraints?: AttributeConstraints;
}

export interface RelationDefinition {
  target: string;
  type: "one-to-many" | "many-to-many" | "many-to-one";
  required?: boolean;
  label: string;
  on_delete?: OnDeleteRule;
  composition?: boolean;
  join_table?: string;
}

export interface IndexDefinition {
  name?: string;
  fields: string[];
  unique?: boolean;
}

export interface EntityDefinition {
  description: string;
  attributes: Record<string, AttributeDefinition>;
  relations?: RelationDefinition[];
  indexes?: IndexDefinition[];
}

export interface ModelDocument {
  $schema?: string;
  version: string;
  entities: Record<string, EntityDefinition>;
}

export interface ColumnPlan {
  name: string;
  sqlType: string;
  nullable: boolean;
  primary: boolean;
  auto: boolean;
  defaultValue?: unknown;
}

export interface TablePlan {
  entity: string;
  tableName: string;
  columns: ColumnPlan[];
  indexes: IndexDefinition[];
}

export interface ForeignKeyPlan {
  table: string;
  column: string;
  referencesTable: string;
  referencesColumn: string;
  onDelete: OnDeleteRule;
}

export interface JoinTablePlan {
  name: string;
  leftTable: string;
  rightTable: string;
  leftColumn: string;
  rightColumn: string;
}

export interface RelationalPlan {
  tables: TablePlan[];
  foreignKeys: ForeignKeyPlan[];
  joinTables: JoinTablePlan[];
}

const ENTITY_NAME_RE = /^[A-Z][A-Za-z0-9_]*$/;
const ATTRIBUTE_NAME_RE = /^[a-z][a-z0-9_]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function isAttributeType(value: unknown): value is AttributeType {
  return (
    typeof value === "string" &&
    [
      "uuid",
      "string",
      "text",
      "integer",
      "number",
      "boolean",
      "timestamp",
      "date",
      "json",
      "state"
    ].includes(value)
  );
}

function asString(value: unknown, fieldName: string): string {
  assert(typeof value === "string", `${fieldName} must be a string`);
  return value;
}

function asBoolean(value: unknown, fieldName: string): boolean {
  assert(typeof value === "boolean", `${fieldName} must be a boolean`);
  return value;
}

function parseAttributeDefinition(name: string, raw: unknown): AttributeDefinition {
  assert(isRecord(raw), `Attribute '${name}' must be an object`);
  assert(isAttributeType(raw.type), `Attribute '${name}.type' is invalid`);

  const parsed: AttributeDefinition = {
    type: raw.type
  };

  if (raw.primary !== undefined) {
    parsed.primary = asBoolean(raw.primary, `${name}.primary`);
  }
  if (raw.required !== undefined) {
    parsed.required = asBoolean(raw.required, `${name}.required`);
  }
  if (raw.auto !== undefined) {
    parsed.auto = asBoolean(raw.auto, `${name}.auto`);
  }
  if (raw.ref !== undefined) {
    parsed.ref = asString(raw.ref, `${name}.ref`);
  }
  if (raw.default !== undefined) {
    parsed.default = raw.default;
  }
  if (raw.constraints !== undefined) {
    assert(isRecord(raw.constraints), `${name}.constraints must be an object`);
    parsed.constraints = raw.constraints as AttributeConstraints;
  }

  if (parsed.type === "state") {
    assert(typeof parsed.ref === "string" && parsed.ref.length > 0, `Attribute '${name}' with type 'state' must define ref`);
  }

  return parsed;
}

function parseRelationDefinition(raw: unknown, entityName: string): RelationDefinition {
  assert(isRecord(raw), `Relation on '${entityName}' must be an object`);

  const type = asString(raw.type, `Relation type on '${entityName}'`);
  assert(
    ["one-to-many", "many-to-many", "many-to-one"].includes(type),
    `Invalid relation type '${type}' on '${entityName}'`
  );

  const relation: RelationDefinition = {
    target: asString(raw.target, `Relation target on '${entityName}'`),
    type: type as RelationDefinition["type"],
    label: asString(raw.label, `Relation label on '${entityName}'`)
  };

  if (raw.required !== undefined) {
    relation.required = asBoolean(raw.required, `Relation required on '${entityName}'`);
  }
  if (raw.on_delete !== undefined) {
    const onDelete = asString(raw.on_delete, `Relation on_delete on '${entityName}'`);
    assert(
      ["cascade", "restrict", "set_null", "no_action"].includes(onDelete),
      `Invalid on_delete value '${onDelete}' on '${entityName}'`
    );
    relation.on_delete = onDelete as OnDeleteRule;
  }
  if (raw.composition !== undefined) {
    relation.composition = asBoolean(raw.composition, `Relation composition on '${entityName}'`);
  }
  if (raw.join_table !== undefined) {
    relation.join_table = asString(raw.join_table, `Relation join_table on '${entityName}'`);
  }

  if (relation.type === "many-to-many") {
    assert(!!relation.join_table, `Relation '${entityName} -> ${relation.target}' many-to-many requires join_table`);
  }

  return relation;
}

function parseIndexDefinition(raw: unknown, entityName: string): IndexDefinition {
  assert(isRecord(raw), `Index on '${entityName}' must be an object`);
  assert(Array.isArray(raw.fields), `Index fields on '${entityName}' must be an array`);

  const fields = raw.fields.map((field, index) => asString(field, `Index field[${index}] on '${entityName}'`));
  assert(fields.length > 0, `Index on '${entityName}' must include at least one field`);

  const index: IndexDefinition = {
    fields
  };

  if (raw.name !== undefined) {
    index.name = asString(raw.name, `Index name on '${entityName}'`);
  }
  if (raw.unique !== undefined) {
    index.unique = asBoolean(raw.unique, `Index unique on '${entityName}'`);
  }

  return index;
}

export function parseModel(raw: unknown): ModelDocument {
  assert(isRecord(raw), "model.json root must be an object");
  assert(typeof raw.version === "string", "model.version must be a string");
  assert(isRecord(raw.entities), "model.entities must be an object");

  const entities: Record<string, EntityDefinition> = {};

  for (const [entityName, entityRaw] of Object.entries(raw.entities)) {
    assert(ENTITY_NAME_RE.test(entityName), `Invalid entity name '${entityName}'`);
    assert(isRecord(entityRaw), `Entity '${entityName}' must be an object`);
    assert(typeof entityRaw.description === "string", `Entity '${entityName}' must include a description`);
    assert(isRecord(entityRaw.attributes), `Entity '${entityName}.attributes' must be an object`);

    const attributes: Record<string, AttributeDefinition> = {};
    for (const [attributeName, attributeRaw] of Object.entries(entityRaw.attributes)) {
      assert(ATTRIBUTE_NAME_RE.test(attributeName), `Invalid attribute name '${entityName}.${attributeName}'`);
      attributes[attributeName] = parseAttributeDefinition(`${entityName}.${attributeName}`, attributeRaw);
    }

    const relations: RelationDefinition[] = [];
    if (entityRaw.relations !== undefined) {
      assert(Array.isArray(entityRaw.relations), `Entity '${entityName}.relations' must be an array`);
      for (const relationRaw of entityRaw.relations) {
        const parsedRelation = parseRelationDefinition(relationRaw, entityName);
        assert(ENTITY_NAME_RE.test(parsedRelation.target), `Invalid relation target '${parsedRelation.target}' in '${entityName}'`);
        relations.push(parsedRelation);
      }
    }

    const indexes: IndexDefinition[] = [];
    if (entityRaw.indexes !== undefined) {
      assert(Array.isArray(entityRaw.indexes), `Entity '${entityName}.indexes' must be an array`);
      for (const indexRaw of entityRaw.indexes) {
        indexes.push(parseIndexDefinition(indexRaw, entityName));
      }
    }

    entities[entityName] = {
      description: entityRaw.description,
      attributes,
      relations,
      indexes
    };
  }

  for (const [entityName, entity] of Object.entries(entities)) {
    for (const relation of entity.relations ?? []) {
      assert(!!entities[relation.target], `Entity '${entityName}' references missing relation target '${relation.target}'`);
    }
  }

  return {
    $schema: typeof raw.$schema === "string" ? raw.$schema : undefined,
    version: raw.version,
    entities
  };
}

export async function loadModelFromFile(path: string): Promise<ModelDocument> {
  const file = await readFile(path, "utf8");
  const parsed = JSON.parse(file) as unknown;
  return parseModel(parsed);
}

export function getEntitySubset(model: ModelDocument, entityNames: string[]): ModelDocument {
  const subset: Record<string, EntityDefinition> = {};

  for (const entityName of entityNames) {
    const entity = model.entities[entityName];
    assert(!!entity, `Entity '${entityName}' does not exist in model`);
    subset[entityName] = entity;
  }

  return {
    $schema: model.$schema,
    version: model.version,
    entities: subset
  };
}

export function toSnakeCase(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[-\s]+/g, "_")
    .toLowerCase();
}

export function entityToTableName(entityName: string): string {
  return toSnakeCase(entityName);
}

function attributeToSqlType(attribute: AttributeDefinition): string {
  switch (attribute.type) {
    case "uuid":
      return "UUID";
    case "string":
      return attribute.constraints?.max_length ? `VARCHAR(${attribute.constraints.max_length})` : "VARCHAR(255)";
    case "text":
      return "TEXT";
    case "integer":
      return "INTEGER";
    case "number":
      return "NUMERIC";
    case "boolean":
      return "BOOLEAN";
    case "timestamp":
      return "TIMESTAMP";
    case "date":
      return "DATE";
    case "json":
      return "JSONB";
    case "state":
      return "VARCHAR(100)";
    default: {
      const exhaustiveCheck: never = attribute.type;
      return exhaustiveCheck;
    }
  }
}

function attributeToTsType(attribute: AttributeDefinition): string {
  switch (attribute.type) {
    case "uuid":
    case "string":
    case "text":
    case "timestamp":
    case "date":
    case "state":
      return "string";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "json":
      return "Record<string, unknown>";
    default: {
      const exhaustiveCheck: never = attribute.type;
      return exhaustiveCheck;
    }
  }
}

function addColumnIfMissing(table: TablePlan, column: ColumnPlan): void {
  const exists = table.columns.some((current) => current.name === column.name);
  if (!exists) {
    table.columns.push(column);
  }
}

export function buildRelationalPlan(model: ModelDocument): RelationalPlan {
  const tables: TablePlan[] = [];
  const foreignKeys: ForeignKeyPlan[] = [];
  const joinTables: JoinTablePlan[] = [];

  const tableByEntity = new Map<string, TablePlan>();

  for (const [entityName, entity] of Object.entries(model.entities)) {
    const tableName = entityToTableName(entityName);

    const columns: ColumnPlan[] = Object.entries(entity.attributes).map(([attributeName, attribute]) => ({
      name: attributeName,
      sqlType: attributeToSqlType(attribute),
      nullable: !attribute.primary && !attribute.required,
      primary: Boolean(attribute.primary),
      auto: Boolean(attribute.auto),
      defaultValue: attribute.default
    }));

    const table: TablePlan = {
      entity: entityName,
      tableName,
      columns,
      indexes: entity.indexes ?? []
    };

    tables.push(table);
    tableByEntity.set(entityName, table);
  }

  const seenForeignKeyKey = new Set<string>();
  const seenJoinTables = new Set<string>();

  for (const [entityName, entity] of Object.entries(model.entities)) {
    const sourceTable = tableByEntity.get(entityName);
    if (!sourceTable) {
      continue;
    }

    for (const relation of entity.relations ?? []) {
      const targetTable = tableByEntity.get(relation.target);
      if (!targetTable) {
        continue;
      }

      if (relation.type === "many-to-one") {
        const column = `${toSnakeCase(relation.target)}_id`;
        addColumnIfMissing(sourceTable, {
          name: column,
          sqlType: "UUID",
          nullable: !relation.required,
          primary: false,
          auto: false
        });

        const key = `${sourceTable.tableName}.${column}->${targetTable.tableName}.id`;
        if (!seenForeignKeyKey.has(key)) {
          foreignKeys.push({
            table: sourceTable.tableName,
            column,
            referencesTable: targetTable.tableName,
            referencesColumn: "id",
            onDelete: relation.on_delete ?? "no_action"
          });
          seenForeignKeyKey.add(key);
        }
      }

      if (relation.type === "one-to-many") {
        const column = `${toSnakeCase(entityName)}_id`;
        addColumnIfMissing(targetTable, {
          name: column,
          sqlType: "UUID",
          nullable: !relation.required,
          primary: false,
          auto: false
        });

        const onDelete: OnDeleteRule = relation.on_delete ?? (relation.composition ? "cascade" : "no_action");
        const key = `${targetTable.tableName}.${column}->${sourceTable.tableName}.id`;
        if (!seenForeignKeyKey.has(key)) {
          foreignKeys.push({
            table: targetTable.tableName,
            column,
            referencesTable: sourceTable.tableName,
            referencesColumn: "id",
            onDelete
          });
          seenForeignKeyKey.add(key);
        }
      }

      if (relation.type === "many-to-many" && relation.join_table) {
        if (!seenJoinTables.has(relation.join_table)) {
          joinTables.push({
            name: relation.join_table,
            leftTable: sourceTable.tableName,
            rightTable: targetTable.tableName,
            leftColumn: `${toSnakeCase(entityName)}_id`,
            rightColumn: `${toSnakeCase(relation.target)}_id`
          });
          seenJoinTables.add(relation.join_table);
        }
      }
    }
  }

  return {
    tables,
    foreignKeys,
    joinTables
  };
}

function serializeSqlDefault(value: unknown): string {
  if (value === null) {
    return "NULL";
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  if (typeof value === "string") {
    return `'${value.replace(/'/g, "''")}'`;
  }

  return `'${JSON.stringify(value).replace(/'/g, "''")}'`;
}

function onDeleteSql(rule: OnDeleteRule): string {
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
      const exhaustiveCheck: never = rule;
      return exhaustiveCheck;
    }
  }
}

export function generateSqlSchema(model: ModelDocument): string {
  const plan = buildRelationalPlan(model);
  const statements: string[] = [];

  for (const table of plan.tables) {
    const columnsSql = table.columns.map((column) => {
      const parts = [
        `\"${column.name}\"`,
        column.sqlType,
        column.primary ? "PRIMARY KEY" : "",
        !column.nullable ? "NOT NULL" : "",
        column.auto && column.sqlType === "TIMESTAMP" ? "DEFAULT CURRENT_TIMESTAMP" : "",
        column.defaultValue !== undefined ? `DEFAULT ${serializeSqlDefault(column.defaultValue)}` : ""
      ].filter((part) => part.length > 0);

      return `  ${parts.join(" ")}`;
    });

    statements.push(`CREATE TABLE IF NOT EXISTS \"${table.tableName}\" (\n${columnsSql.join(",\n")}\n);`);
  }

  for (const joinTable of plan.joinTables) {
    statements.push(
      [
        `CREATE TABLE IF NOT EXISTS \"${joinTable.name}\" (`,
        `  \"${joinTable.leftColumn}\" UUID NOT NULL,`,
        `  \"${joinTable.rightColumn}\" UUID NOT NULL,`,
        `  PRIMARY KEY (\"${joinTable.leftColumn}\", \"${joinTable.rightColumn}\"),`,
        `  FOREIGN KEY (\"${joinTable.leftColumn}\") REFERENCES \"${joinTable.leftTable}\"(\"id\") ON DELETE CASCADE,`,
        `  FOREIGN KEY (\"${joinTable.rightColumn}\") REFERENCES \"${joinTable.rightTable}\"(\"id\") ON DELETE CASCADE`,
        `);`
      ].join("\n")
    );
  }

  for (const foreignKey of plan.foreignKeys) {
    statements.push(
      `ALTER TABLE \"${foreignKey.table}\" ADD CONSTRAINT \"fk_${foreignKey.table}_${foreignKey.column}\" ` +
        `FOREIGN KEY (\"${foreignKey.column}\") REFERENCES \"${foreignKey.referencesTable}\"(\"${foreignKey.referencesColumn}\") ` +
        `ON DELETE ${onDeleteSql(foreignKey.onDelete)};`
    );
  }

  for (const table of plan.tables) {
    for (const index of table.indexes) {
      const indexName = index.name ?? `idx_${table.tableName}_${index.fields.join("_")}`;
      const uniqueClause = index.unique ? "UNIQUE " : "";
      const fields = index.fields.map((field) => `\"${field}\"`).join(", ");
      statements.push(`CREATE ${uniqueClause}INDEX IF NOT EXISTS \"${indexName}\" ON \"${table.tableName}\" (${fields});`);
    }
  }

  return statements.join("\n\n");
}

export function generateTypeDefinitions(model: ModelDocument): string {
  const chunks: string[] = [
    "/* eslint-disable @typescript-eslint/consistent-type-definitions */",
    "/* Auto-generated by Modragor model-parser */"
  ];

  for (const [entityName, entity] of Object.entries(model.entities)) {
    chunks.push(`export interface ${entityName} {`);

    for (const [attributeName, attribute] of Object.entries(entity.attributes)) {
      const optional = !attribute.primary && !attribute.required ? "?" : "";
      const tsType = attributeToTsType(attribute);
      chunks.push(`  ${attributeName}${optional}: ${tsType};`);
    }

    chunks.push("}");
    chunks.push("");
  }

  return chunks.join("\n").trimEnd() + "\n";
}
