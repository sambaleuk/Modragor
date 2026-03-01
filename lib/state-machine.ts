export interface TransitionDefinition {
  event: string;
  target: string;
  guard?: string;
  action?: string;
  description?: string;
}

export interface StateDefinition {
  description?: string;
  transitions: TransitionDefinition[];
}

export interface MachineDefinition {
  entity: string;
  initial: string;
  terminal?: string[];
  states: Record<string, StateDefinition>;
}

export type GuardContext = Readonly<Record<string, unknown>>;
export type GuardResolver = (context: GuardContext) => boolean;
export type ActionResolver = (context: GuardContext) => void | Promise<void>;

export interface MachineRuntime {
  guards?: Record<string, GuardResolver>;
  actions?: Record<string, ActionResolver>;
}

export interface TransitionResult {
  from: string;
  event: string;
  to: string;
  action?: string;
}

export class StateMachineError extends Error {}

export class InvalidMachineDefinitionError extends StateMachineError {}

export class InvalidTransitionError extends StateMachineError {}

export class GuardRejectedError extends StateMachineError {}

export class UnknownGuardError extends StateMachineError {}

export class UnknownActionError extends StateMachineError {}

function normalizeStateDefinition(state: StateDefinition): StateDefinition {
  return {
    description: state.description,
    transitions: state.transitions ?? []
  };
}

function assertValidMachineDefinition(definition: MachineDefinition): void {
  const stateNames = Object.keys(definition.states);

  if (stateNames.length === 0) {
    throw new InvalidMachineDefinitionError("Machine must define at least one state");
  }

  if (!definition.states[definition.initial]) {
    throw new InvalidMachineDefinitionError(
      `Initial state '${definition.initial}' does not exist in machine states`
    );
  }

  for (const terminalState of definition.terminal ?? []) {
    if (!definition.states[terminalState]) {
      throw new InvalidMachineDefinitionError(
        `Terminal state '${terminalState}' does not exist in machine states`
      );
    }
  }

  for (const [stateName, state] of Object.entries(definition.states)) {
    for (const transition of state.transitions ?? []) {
      if (!definition.states[transition.target]) {
        throw new InvalidMachineDefinitionError(
          `State '${stateName}' has transition '${transition.event}' to unknown target '${transition.target}'`
        );
      }
      if (!transition.event || transition.event.trim().length === 0) {
        throw new InvalidMachineDefinitionError(
          `State '${stateName}' has transition with empty event name`
        );
      }
    }
  }
}

export class StateMachine {
  private readonly definition: MachineDefinition;
  private readonly guards: Record<string, GuardResolver>;
  private readonly actions: Record<string, ActionResolver>;

  constructor(definition: MachineDefinition, runtime: MachineRuntime = {}) {
    const normalizedStates: Record<string, StateDefinition> = {};

    for (const [name, state] of Object.entries(definition.states)) {
      normalizedStates[name] = normalizeStateDefinition(state);
    }

    this.definition = {
      entity: definition.entity,
      initial: definition.initial,
      terminal: definition.terminal ?? [],
      states: normalizedStates
    };
    this.guards = runtime.guards ?? {};
    this.actions = runtime.actions ?? {};

    assertValidMachineDefinition(this.definition);
  }

  getInitialState(): string {
    return this.definition.initial;
  }

  getStates(): string[] {
    return Object.keys(this.definition.states);
  }

  getEvents(): string[] {
    const events = new Set<string>();

    for (const state of Object.values(this.definition.states)) {
      for (const transition of state.transitions) {
        events.add(transition.event);
      }
    }

    return Array.from(events.values()).sort();
  }

  isTerminal(state: string): boolean {
    return (this.definition.terminal ?? []).includes(state);
  }

  canTransition(currentState: string, event: string, context: GuardContext = {}): boolean {
    const transition = this.findTransition(currentState, event);

    if (!transition) {
      return false;
    }

    if (this.isTerminal(currentState)) {
      return false;
    }

    if (!transition.guard) {
      return true;
    }

    const guardResolver = this.guards[transition.guard];
    if (!guardResolver) {
      throw new UnknownGuardError(
        `Guard '${transition.guard}' is referenced but no implementation was provided`
      );
    }

    return guardResolver(context);
  }

  getAvailableTransitions(currentState: string): TransitionDefinition[] {
    const state = this.definition.states[currentState];

    if (!state) {
      return [];
    }

    if (this.isTerminal(currentState)) {
      return [];
    }

    return state.transitions;
  }

  async transition(
    currentState: string,
    event: string,
    context: GuardContext = {}
  ): Promise<TransitionResult> {
    if (this.isTerminal(currentState)) {
      throw new InvalidTransitionError(
        `State '${currentState}' is terminal and cannot transition`
      );
    }

    const transition = this.findTransition(currentState, event);
    if (!transition) {
      throw new InvalidTransitionError(
        `No transition exists from state '${currentState}' on event '${event}'`
      );
    }

    if (transition.guard) {
      const guardResolver = this.guards[transition.guard];
      if (!guardResolver) {
        throw new UnknownGuardError(
          `Guard '${transition.guard}' is referenced but no implementation was provided`
        );
      }

      const passed = guardResolver(context);
      if (!passed) {
        throw new GuardRejectedError(
          `Guard '${transition.guard}' rejected transition '${event}' from '${currentState}'`
        );
      }
    }

    if (transition.action) {
      const actionResolver = this.actions[transition.action];
      if (!actionResolver) {
        throw new UnknownActionError(
          `Action '${transition.action}' is referenced but no implementation was provided`
        );
      }
      await actionResolver(context);
    }

    return {
      from: currentState,
      event,
      to: transition.target,
      action: transition.action
    };
  }

  private findTransition(currentState: string, event: string): TransitionDefinition | undefined {
    const state = this.definition.states[currentState];

    if (!state) {
      throw new InvalidTransitionError(`Unknown current state '${currentState}'`);
    }

    return state.transitions.find((item) => item.event === event);
  }
}
