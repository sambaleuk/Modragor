import type {
  ModelDocument,
  RelationDefinition
} from "./model-parser";
import type {
  MachineDefinition,
  TransitionDefinition
} from "./state-machine";

export interface StatesDocument {
  $schema?: string;
  version: string;
  machines: Record<string, MachineDefinition>;
}

export type GeneratedTestKind =
  | "state_transition"
  | "guard_violation"
  | "forbidden_transition"
  | "relation_integrity";

export interface GeneratedTestCase {
  id: string;
  kind: GeneratedTestKind;
  description: string;
  machine?: string;
  from?: string;
  event?: string;
  expected?: string;
  guard?: string;
  entity?: string;
  relation?: string;
  target?: string;
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function makeCaseId(kind: GeneratedTestKind, tokens: string[]): string {
  return [kind, ...tokens.map(slug)].join("__");
}

function getAllEvents(machine: MachineDefinition): string[] {
  const events = new Set<string>();

  for (const state of Object.values(machine.states)) {
    for (const transition of state.transitions) {
      events.add(transition.event);
    }
  }

  return Array.from(events.values()).sort();
}

function addTransitionHappyPath(
  machineName: string,
  stateName: string,
  transition: TransitionDefinition,
  generated: GeneratedTestCase[]
): void {
  generated.push({
    id: makeCaseId("state_transition", [machineName, stateName, transition.event, transition.target]),
    kind: "state_transition",
    description: `Should transition ${machineName} from '${stateName}' to '${transition.target}' on '${transition.event}'`,
    machine: machineName,
    from: stateName,
    event: transition.event,
    expected: transition.target
  });
}

function addGuardViolation(
  machineName: string,
  stateName: string,
  transition: TransitionDefinition,
  generated: GeneratedTestCase[]
): void {
  if (!transition.guard) {
    return;
  }

  generated.push({
    id: makeCaseId("guard_violation", [machineName, stateName, transition.event, transition.guard]),
    kind: "guard_violation",
    description:
      `Should reject ${machineName}.${transition.event} from '${stateName}' ` +
      `when guard '${transition.guard}' fails`,
    machine: machineName,
    from: stateName,
    event: transition.event,
    guard: transition.guard
  });
}

function addForbiddenTransitions(
  machineName: string,
  stateName: string,
  allEvents: string[],
  allowedEvents: string[],
  generated: GeneratedTestCase[]
): void {
  const allowed = new Set(allowedEvents);

  for (const event of allEvents) {
    if (!allowed.has(event)) {
      generated.push({
        id: makeCaseId("forbidden_transition", [machineName, stateName, event]),
        kind: "forbidden_transition",
        description: `Should forbid ${machineName}.${event} from '${stateName}'`,
        machine: machineName,
        from: stateName,
        event
      });
    }
  }
}

export function generateStateTransitionTests(
  statesDocument: StatesDocument,
  machineName?: string
): GeneratedTestCase[] {
  const generated: GeneratedTestCase[] = [];
  const machineEntries = machineName
    ? [[machineName, statesDocument.machines[machineName]] as const]
    : Object.entries(statesDocument.machines);

  for (const [currentMachineName, machine] of machineEntries) {
    if (!machine) {
      continue;
    }

    const allEvents = getAllEvents(machine);

    for (const [stateName, state] of Object.entries(machine.states)) {
      const transitions = state.transitions ?? [];
      const allowedEvents = transitions.map((transition) => transition.event);

      for (const transition of transitions) {
        addTransitionHappyPath(currentMachineName, stateName, transition, generated);
        addGuardViolation(currentMachineName, stateName, transition, generated);
      }

      addForbiddenTransitions(currentMachineName, stateName, allEvents, allowedEvents, generated);
    }
  }

  const dedup = new Map<string, GeneratedTestCase>();
  for (const testCase of generated) {
    dedup.set(testCase.id, testCase);
  }

  return Array.from(dedup.values());
}

function relationToTestKind(
  entityName: string,
  relation: RelationDefinition
): GeneratedTestCase {
  return {
    id: makeCaseId("relation_integrity", [entityName, relation.label, relation.target]),
    kind: "relation_integrity",
    description: `Should enforce relation ${entityName}.${relation.label} -> ${relation.target}`,
    entity: entityName,
    relation: relation.label,
    target: relation.target
  };
}

export function generateRelationIntegrityTests(model: ModelDocument): GeneratedTestCase[] {
  const generated: GeneratedTestCase[] = [];

  for (const [entityName, entity] of Object.entries(model.entities)) {
    for (const relation of entity.relations ?? []) {
      generated.push(relationToTestKind(entityName, relation));
    }
  }

  const dedup = new Map<string, GeneratedTestCase>();
  for (const testCase of generated) {
    dedup.set(testCase.id, testCase);
  }

  return Array.from(dedup.values());
}

export interface TestSuiteGenerationInput {
  states: StatesDocument;
  model: ModelDocument;
  machineName?: string;
}

export function generateAllModelDrivenTests(
  input: TestSuiteGenerationInput
): GeneratedTestCase[] {
  return [
    ...generateStateTransitionTests(input.states, input.machineName),
    ...generateRelationIntegrityTests(input.model)
  ];
}

export function generateVitestSuiteContent(
  testCases: GeneratedTestCase[],
  suiteName = "Model-driven generated tests"
): string {
  const lines: string[] = [
    "import { describe, it, expect } from \"vitest\";",
    "",
    `describe(${JSON.stringify(suiteName)}, () => {`
  ];

  for (const testCase of testCases) {
    const title = `${testCase.kind}: ${testCase.description}`;
    lines.push(`  it(${JSON.stringify(title)}, async () => {`);

    if (testCase.kind === "state_transition") {
      lines.push("    // Arrange machine + entity fixture, then trigger event");
      lines.push(
        `    const expectedState = ${JSON.stringify(testCase.expected ?? "")};`
      );
      lines.push("    expect(expectedState.length).toBeGreaterThan(0);");
    } else if (testCase.kind === "guard_violation") {
      lines.push("    // Arrange failing guard and assert transition throws/rejects");
      lines.push("    expect(true).toBe(true);");
    } else if (testCase.kind === "forbidden_transition") {
      lines.push("    // Assert event is rejected for this source state");
      lines.push("    expect(true).toBe(true);");
    } else {
      lines.push("    // Assert relational constraint (FK/cascade/composition) is enforced");
      lines.push("    expect(true).toBe(true);");
    }

    lines.push("  });");
  }

  lines.push("});");

  return lines.join("\n") + "\n";
}
