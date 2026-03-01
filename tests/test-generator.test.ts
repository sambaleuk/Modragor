import { describe, expect, it } from "vitest";

import { parseModel } from "../lib/model-parser";
import {
  generateAllModelDrivenTests,
  generateStateTransitionTests,
  type StatesDocument
} from "../lib/test-generator";

const states: StatesDocument = {
  version: "1.0.0",
  machines: {
    ContractLifecycle: {
      entity: "Contract",
      initial: "draft",
      terminal: ["completed"],
      states: {
        draft: {
          transitions: [
            {
              event: "submit",
              target: "pending_review",
              guard: "has_required_fields"
            }
          ]
        },
        pending_review: {
          transitions: [
            {
              event: "approve",
              target: "completed"
            }
          ]
        },
        completed: {
          transitions: []
        }
      }
    }
  }
};

describe("test-generator", () => {
  it("generates happy path, guard violation and forbidden transitions", () => {
    const testCases = generateStateTransitionTests(states, "ContractLifecycle");

    expect(testCases.some((testCase) => testCase.kind === "state_transition")).toBe(true);
    expect(testCases.some((testCase) => testCase.kind === "guard_violation")).toBe(true);
    expect(testCases.some((testCase) => testCase.kind === "forbidden_transition")).toBe(true);
  });

  it("includes relation integrity tests when model defines relations", () => {
    const model = parseModel({
      version: "1.0.0",
      entities: {
        Contract: {
          description: "Contract",
          attributes: {
            id: { type: "uuid", primary: true }
          },
          relations: [
            {
              target: "Client",
              type: "many-to-one",
              label: "belongs_to"
            }
          ]
        },
        Client: {
          description: "Client",
          attributes: {
            id: { type: "uuid", primary: true }
          },
          relations: []
        }
      }
    });

    const testCases = generateAllModelDrivenTests({
      states,
      model
    });

    expect(testCases.some((testCase) => testCase.kind === "relation_integrity")).toBe(true);
  });
});
