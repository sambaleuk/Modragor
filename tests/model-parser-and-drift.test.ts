import { describe, expect, it } from "vitest";

import {
  buildRelationalPlan,
  generateSqlSchema,
  parseModel,
  type ModelDocument
} from "../lib/model-parser";
import {
  buildExpectedSnapshot,
  detectDrift,
  type DatabaseSchemaSnapshot
} from "../lib/drift-detector";

const model: ModelDocument = parseModel({
  version: "1.0.0",
  entities: {
    Contract: {
      description: "Legal contract",
      attributes: {
        id: { type: "uuid", primary: true },
        title: { type: "string", required: true },
        status: { type: "state", ref: "ContractLifecycle", required: true }
      },
      relations: [
        {
          target: "Client",
          type: "many-to-one",
          required: true,
          label: "belongs_to",
          on_delete: "restrict"
        },
        {
          target: "Clause",
          type: "one-to-many",
          composition: true,
          label: "contains"
        }
      ],
      indexes: [{ fields: ["title"] }]
    },
    Client: {
      description: "Client",
      attributes: {
        id: { type: "uuid", primary: true },
        name: { type: "string", required: true }
      },
      relations: [],
      indexes: []
    },
    Clause: {
      description: "Clause",
      attributes: {
        id: { type: "uuid", primary: true },
        body: { type: "text", required: true }
      },
      relations: [],
      indexes: []
    }
  }
});

describe("model-parser + drift-detector", () => {
  it("builds relational plan with foreign keys", () => {
    const plan = buildRelationalPlan(model);
    const fkKeys = plan.foreignKeys.map((fk) => `${fk.table}.${fk.column}->${fk.referencesTable}`);

    expect(fkKeys).toContain("contract.client_id->client");
    expect(fkKeys).toContain("clause.contract_id->contract");
  });

  it("generates SQL schema from model", () => {
    const sql = generateSqlSchema(model);

    expect(sql).toContain("CREATE TABLE IF NOT EXISTS \"contract\"");
    expect(sql).toContain("FOREIGN KEY (\"client_id\")");
    expect(sql).toContain("ON DELETE RESTRICT");
  });

  it("detects drift when a required column is missing", () => {
    const expected = buildExpectedSnapshot(model);

    const actual: DatabaseSchemaSnapshot = {
      tables: {
        ...expected.tables,
        contract: {
          ...expected.tables.contract,
          columns: Object.fromEntries(
            Object.entries(expected.tables.contract.columns).filter(([name]) => name !== "client_id")
          ),
          foreignKeys: expected.tables.contract.foreignKeys,
          indexes: expected.tables.contract.indexes
        }
      }
    };

    const report = detectDrift(expected, actual);

    expect(report.hasDrift).toBe(true);
    expect(report.issues.some((issue) => issue.code === "missing_column")).toBe(true);
  });
});
