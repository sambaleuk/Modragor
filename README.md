# Modragor

**Model Driven Agent Orchestrator**

AI coding agents are fast. They are also blind.

They generate code from a prompt, pass the tests you wrote, and move on. Nobody checks if the database schema from Agent A is compatible with what Agent B just shipped. Nobody validates that a "signed" contract cannot magically revert to "draft" because a third agent did not know the state machine existed.

Modragor fixes this by doing something unfashionable: **modeling before coding**.

## What It Does

Modragor is a framework for autonomous AI agent loops (Claude Code, Codex CLI, Gemini CLI, or any coding agent). It adds a structural layer between your product requirements and your code.

Three JSON files. That is the whole system.

- `model.json` defines your data contracts: entities, attributes, relations, cardinalities, composition rules.
- `states.json` defines state machines for business entities: valid transitions, guard conditions, side effects.
- `prd.json` is the execution driver (inherited from Nexus Loop), enriched with:
  - `touches`: entities from `model.json` impacted by the story
  - `transition`: state machine event reference (`Machine.event`)
  - typed tests: `state_transition`, `guard_violation`, `relation_integrity`

Before any coding starts, Modragor runs a **pre-flight** check:

1. Load relevant model slice
2. Load relevant state machine
3. Detect drift between expected model and current schema snapshot

If drift exists, the agent stops. No code on broken foundations.

## First Run Results

First real loop executed on a complex domain with:

- `Contract -> Clause` (one-to-many, composition, cascade delete)
- `Contract -> ReviewRequest` (one-to-many, composition)
- `Contract <-> User` (many-to-many via `contract_reviewers`)

Three user stories executed in sequence:

| Story | Description | Commit |
|---|---|---|
| US-101 | Submit contract for review (guard: `has_required_fields`, transition: `draft -> pending_review`, action: create `ReviewRequest`) | `fd65c1f` |
| US-102 | Add clause with one-to-many integrity | `9d26734` |
| US-103 | Assign reviewer with many-to-many uniqueness guard | `f83a3ba` |

Three iterations. Three clean commits. Typecheck, build, and tests passing at each step.

### Drift Detection Validation

After the three-story run, `contract_reviewers` was intentionally removed from schema snapshot and the loop was rerun.

Pre-flight blocked execution immediately:

```text
Expected table 'contract_reviewers' is missing from schema snapshot
```

Agent never reached implementation phase. Structural gate is non-bypassable.

## Cross-File Validation

`scripts/validate.sh` enforces semantic coherence across all model files:

- Every entity in `touches` must exist in `model.json`
- Every `transition` must reference a valid machine and event in `states.json`
- A story marked `done` must have:
  - `completed_at` set
  - `unit_test.status = "passing"`

## Quick Start

```bash
# Clone
git clone https://github.com/sambaleuk/Modragor.git
cd Modragor

# Install
npm install

# Validate model files
./scripts/validate.sh

# Run pre-flight
./scripts/preflight.sh

# Start loop
./scripts/modragor-loop.sh
```

## Architecture

```text
modragor/
├── schemas/
│   ├── model.schema.json
│   ├── states.schema.json
│   └── prd.schema.json
├── lib/
│   ├── state-machine.ts
│   ├── model-parser.ts
│   ├── drift-detector.ts
│   └── test-generator.ts
├── scripts/
│   ├── modragor-loop.sh
│   ├── preflight.sh
│   └── validate.sh
├── templates/
└── examples/
    └── atticus/
```

## Relationship to Nexus Loop and XRoads

Modragor does not replace Nexus Loop or XRoads. It sits underneath them.

- **Nexus Loop** handles iteration cycle: read story, implement, test, commit, next.
- **XRoads** handles parallelism: multi-agent isolated worktrees and merge strategy.
- **Modragor** handles structural integrity:
  - data coherence (`model.json`)
  - behavioral coherence (`states.json`)
  - foundation coherence (pre-flight drift check)

XRoads is the factory floor. Nexus Loop is the assembly line. Modragor is the engineering blueprint.

## When to Use Modragor

Use Modragor when at least two of these are true:

- Multiple agents working in parallel
- Shared relational domain entities
- Business entities with non-trivial lifecycle state machines

Modragor is less useful for:

- Single-agent isolated scopes (landing pages, simple CLI, isolated UI)
- Early prototypes with daily model churn
- Flows where one human reviews every structural change manually

If you run multiple stateless agents on a relational domain, you need Modragor.

## Who Built It

Built by **Birahim MBOW** at Neurogrid.

Born from Merise lectures in Toulouse and production pain running multi-agent coding systems.

## License

Apache 2.0
