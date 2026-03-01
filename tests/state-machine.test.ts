import { describe, expect, it } from "vitest";

import {
  GuardRejectedError,
  InvalidTransitionError,
  StateMachine,
  type MachineDefinition
} from "../lib/state-machine";

const machineDefinition: MachineDefinition = {
  entity: "Contract",
  initial: "draft",
  terminal: ["completed", "cancelled"],
  states: {
    draft: {
      transitions: [
        {
          event: "submit",
          target: "pending_review",
          guard: "has_required_fields",
          action: "notify_reviewer"
        },
        {
          event: "cancel",
          target: "cancelled"
        }
      ]
    },
    pending_review: {
      transitions: [
        {
          event: "approve",
          target: "active"
        },
        {
          event: "reject",
          target: "draft"
        }
      ]
    },
    active: {
      transitions: [
        {
          event: "complete",
          target: "completed"
        }
      ]
    },
    completed: {
      transitions: []
    },
    cancelled: {
      transitions: []
    }
  }
};

describe("StateMachine", () => {
  it("transitions when guard passes", async () => {
    const actions: string[] = [];

    const machine = new StateMachine(machineDefinition, {
      guards: {
        has_required_fields: () => true
      },
      actions: {
        notify_reviewer: () => {
          actions.push("notify_reviewer");
        }
      }
    });

    const result = await machine.transition("draft", "submit", {
      hasClauses: true
    });

    expect(result.to).toBe("pending_review");
    expect(actions).toEqual(["notify_reviewer"]);
  });

  it("rejects transition when guard fails", async () => {
    const machine = new StateMachine(machineDefinition, {
      guards: {
        has_required_fields: () => false
      },
      actions: {
        notify_reviewer: () => {
          return;
        }
      }
    });

    await expect(machine.transition("draft", "submit")).rejects.toBeInstanceOf(GuardRejectedError);
  });

  it("rejects forbidden transition", async () => {
    const machine = new StateMachine(machineDefinition, {
      guards: {
        has_required_fields: () => true
      },
      actions: {
        notify_reviewer: () => {
          return;
        }
      }
    });

    await expect(machine.transition("draft", "approve")).rejects.toBeInstanceOf(InvalidTransitionError);
  });

  it("blocks transitions from terminal states", async () => {
    const machine = new StateMachine(machineDefinition, {
      guards: {
        has_required_fields: () => true
      },
      actions: {
        notify_reviewer: () => {
          return;
        }
      }
    });

    await expect(machine.transition("completed", "submit")).rejects.toBeInstanceOf(InvalidTransitionError);
    expect(machine.canTransition("completed", "submit")).toBe(false);
  });
});
