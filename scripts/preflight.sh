#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

MODEL_FILE="${MODEL_FILE:-${1:-$ROOT_DIR/model.json}}"
STATES_FILE="${STATES_FILE:-${2:-$ROOT_DIR/states.json}}"
PRD_FILE="${PRD_FILE:-${3:-$ROOT_DIR/prd.json}}"
DRIFT_SNAPSHOT_FILE="${DRIFT_SNAPSHOT_FILE:-${4:-$ROOT_DIR/schema.snapshot.json}}"
CONTEXT_FILE="${PREFLIGHT_CONTEXT_FILE:-$ROOT_DIR/.modragor/preflight-context.json}"

mkdir -p "$(dirname "$CONTEXT_FILE")"

"$ROOT_DIR/scripts/validate.sh" "$MODEL_FILE" "$STATES_FILE" "$PRD_FILE"

if [ ! -f "$DRIFT_SNAPSHOT_FILE" ]; then
  echo "[error] Drift snapshot is required but missing: $DRIFT_SNAPSHOT_FILE" >&2
  echo "[hint] Generate or provide a DB snapshot file before running preflight." >&2
  exit 1
fi

TMP_BASE="$(mktemp -t modragor-preflight.XXXXXX)"
TMP_TS="${TMP_BASE}.ts"
mv "$TMP_BASE" "$TMP_TS"
trap 'rm -f "$TMP_TS"' EXIT

cat > "$TMP_TS" << 'TS'
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

type StoryStatus = "pending" | "in_progress" | "done" | "complete" | "blocked";

interface Story {
  id: string;
  title: string;
  priority: "critical" | "high" | "medium" | "low";
  status: StoryStatus;
  depends_on?: string[];
  touches?: string[];
  transition?: string;
}

interface PrdDocument {
  user_stories: Story[];
}

interface ModelDocument {
  entities: Record<string, unknown>;
}

interface StatesDocument {
  machines: Record<
    string,
    {
      entity: string;
      states: Record<string, { transitions?: Array<{ event: string; target: string }> }>;
    }
  >;
}

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

async function readJson<T>(filePath: string): Promise<T> {
  const raw = await readFile(filePath, "utf8");
  return JSON.parse(raw) as T;
}

function statusIsDone(status: StoryStatus): boolean {
  return status === "done" || status === "complete";
}

function priorityRank(priority: Story["priority"]): number {
  switch (priority) {
    case "critical":
      return 0;
    case "high":
      return 1;
    case "medium":
      return 2;
    case "low":
      return 3;
    default:
      return 9;
  }
}

function pickNextStory(prd: PrdDocument): Story {
  const stories = prd.user_stories;
  assert(Array.isArray(stories) && stories.length > 0, "PRD has no user_stories");

  const byId = new Map(stories.map((story) => [story.id, story]));

  const candidates = stories
    .filter((story) => story.status === "pending" || story.status === "in_progress")
    .filter((story) => {
      const deps = story.depends_on ?? [];
      return deps.every((dep) => {
        const depStory = byId.get(dep);
        return Boolean(depStory) && statusIsDone(depStory.status);
      });
    })
    .sort((left, right) => {
      const priorityDelta = priorityRank(left.priority) - priorityRank(right.priority);
      if (priorityDelta !== 0) {
        return priorityDelta;
      }
      return left.id.localeCompare(right.id);
    });

  assert(candidates.length > 0, "No pending story with resolved dependencies");
  return candidates[0];
}

function validateTouchEntities(story: Story, model: ModelDocument): string[] {
  const touches = story.touches ?? [];
  assert(touches.length > 0, `Story '${story.id}' must define touches`);

  for (const entityName of touches) {
    assert(Boolean(model.entities[entityName]), `Story '${story.id}' touches unknown entity '${entityName}'`);
  }

  return touches;
}

function validateTransition(story: Story, states: StatesDocument): {
  machineName: string;
  eventName: string;
} {
  assert(typeof story.transition === "string" && story.transition.includes("."), `Story '${story.id}' must define transition as Machine.event`);
  const [machineName, eventName] = story.transition.split(".");

  assert(Boolean(machineName) && Boolean(eventName), `Story '${story.id}' has invalid transition '${story.transition}'`);

  const machine = states.machines[machineName];
  assert(Boolean(machine), `Story '${story.id}' references unknown machine '${machineName}'`);

  const eventExists = Object.values(machine.states).some((state) =>
    (state.transitions ?? []).some((transition) => transition.event === eventName)
  );

  assert(eventExists, `Story '${story.id}' references unknown event '${eventName}' in machine '${machineName}'`);

  return { machineName, eventName };
}

async function main(): Promise<void> {
  const [modelPath, statesPath, prdPath, snapshotPath, contextPath, rootDir] = process.argv.slice(2);

  const [model, states, prd] = await Promise.all([
    readJson<ModelDocument>(modelPath),
    readJson<StatesDocument>(statesPath),
    readJson<PrdDocument>(prdPath)
  ]);

  const selectedStory = pickNextStory(prd);
  const touches = validateTouchEntities(selectedStory, model);
  const transition = validateTransition(selectedStory, states);

  const driftModulePath = pathToFileURL(path.join(rootDir, "lib", "drift-detector.ts")).href;
  const driftModule = (await import(driftModulePath)) as {
    runDriftDetectionFromFiles: (options: { modelPath: string; snapshotPath: string }) => Promise<{
      report: { hasDrift: boolean; issues: Array<{ severity: string; message: string }> };
    }>;
  };

  const driftResult = await driftModule.runDriftDetectionFromFiles({
    modelPath,
    snapshotPath
  });

  if (driftResult.report.hasDrift) {
    const messages = driftResult.report.issues
      .filter((issue) => issue.severity === "error")
      .map((issue) => `- ${issue.message}`)
      .join("\n");
    throw new Error(`Drift detected between model and snapshot.\n${messages}`);
  }

  const context = {
    generated_at: new Date().toISOString(),
    selected_story: selectedStory,
    touches,
    transition,
    machine: states.machines[transition.machineName],
    entities: Object.fromEntries(touches.map((entityName) => [entityName, model.entities[entityName]])),
    drift: {
      hasDrift: driftResult.report.hasDrift,
      issueCount: driftResult.report.issues.length,
      warnings: driftResult.report.issues
        .filter((issue) => issue.severity === "warn")
        .map((issue) => issue.message)
    }
  };

  await writeFile(contextPath, `${JSON.stringify(context, null, 2)}\n`, "utf8");

  console.log(`[ok] Selected story: ${selectedStory.id} - ${selectedStory.title}`);
  console.log(`[ok] Touch entities: ${touches.join(", ")}`);
  console.log(`[ok] Transition: ${transition.machineName}.${transition.eventName}`);
  console.log(`[ok] Preflight context written to ${contextPath}`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[error] ${message}`);
  process.exit(1);
});
TS

npx tsx "$TMP_TS" "$MODEL_FILE" "$STATES_FILE" "$PRD_FILE" "$DRIFT_SNAPSHOT_FILE" "$CONTEXT_FILE" "$ROOT_DIR"
