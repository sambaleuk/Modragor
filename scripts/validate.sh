#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCHEMA_DIR="${SCHEMA_DIR:-$ROOT_DIR/schemas}"

MODEL_FILE="${1:-${MODEL_FILE:-$ROOT_DIR/model.json}}"
STATES_FILE="${2:-${STATES_FILE:-$ROOT_DIR/states.json}}"
PRD_FILE="${3:-${PRD_FILE:-$ROOT_DIR/prd.json}}"

for file in "$MODEL_FILE" "$STATES_FILE" "$PRD_FILE"; do
  if [ ! -f "$file" ]; then
    echo "[error] Missing input file: $file" >&2
    exit 1
  fi
done

for schema in "$SCHEMA_DIR/model.schema.json" "$SCHEMA_DIR/states.schema.json" "$SCHEMA_DIR/prd.schema.json"; do
  if [ ! -f "$schema" ]; then
    echo "[error] Missing schema: $schema" >&2
    exit 1
  fi
done

node --input-type=module - "$MODEL_FILE" "$STATES_FILE" "$PRD_FILE" "$SCHEMA_DIR" << 'NODE'
import { readFile } from "node:fs/promises";
import path from "node:path";

import Ajv from "ajv";
import addFormats from "ajv-formats";

const [modelFile, statesFile, prdFile, schemaDir] = process.argv.slice(2);

const ajv = new Ajv({
  allErrors: true,
  strict: false,
  allowUnionTypes: true
});
addFormats(ajv);

async function readJson(filePath) {
  const raw = await readFile(filePath, "utf8");
  return JSON.parse(raw);
}

async function validateOne(dataPath, schemaName) {
  const [data, schema] = await Promise.all([
    readJson(dataPath),
    readJson(path.join(schemaDir, schemaName))
  ]);

  const validate = ajv.compile(schema);
  const ok = validate(data);

  if (!ok) {
    console.error(`[error] ${path.basename(dataPath)} does not match ${schemaName}`);
    for (const err of validate.errors ?? []) {
      const where = err.instancePath || "/";
      console.error(`  - ${where}: ${err.message}`);
    }
    return false;
  }

  console.log(`[ok] ${path.basename(dataPath)} matches ${schemaName}`);
  return true;
}

let allValid = true;
allValid = (await validateOne(modelFile, "model.schema.json")) && allValid;
allValid = (await validateOne(statesFile, "states.schema.json")) && allValid;
allValid = (await validateOne(prdFile, "prd.schema.json")) && allValid;

function isStoryDone(status) {
  return status === "done" || status === "complete";
}

function semanticError(message) {
  console.error(`[error] ${message}`);
  return false;
}

let semanticsValid = true;

if (allValid) {
  const [model, states, prd] = await Promise.all([
    readJson(modelFile),
    readJson(statesFile),
    readJson(prdFile)
  ]);

  const entities = model.entities ?? {};
  const machines = states.machines ?? {};

  for (const story of prd.user_stories ?? []) {
    const storyId = story.id ?? "unknown-story";

    for (const entityName of story.touches ?? []) {
      if (!entities[entityName]) {
        semanticsValid = semanticError(
          `Story '${storyId}' touches unknown entity '${entityName}'`
        ) && semanticsValid;
      }
    }

    if (typeof story.transition === "string" && story.transition.includes(".")) {
      const [machineName, eventName] = story.transition.split(".");
      const machine = machines[machineName];

      if (!machine) {
        semanticsValid = semanticError(
          `Story '${storyId}' references unknown machine '${machineName}'`
        ) && semanticsValid;
      } else {
        const hasEvent = Object.values(machine.states ?? {}).some((state) =>
          (state.transitions ?? []).some((transition) => transition.event === eventName)
        );
        if (!hasEvent) {
          semanticsValid = semanticError(
            `Story '${storyId}' references unknown event '${eventName}' in machine '${machineName}'`
          ) && semanticsValid;
        }
      }
    }

    if (isStoryDone(story.status)) {
      if (!story.completed_at) {
        semanticsValid = semanticError(
          `Story '${storyId}' is '${story.status}' but has no completed_at timestamp`
        ) && semanticsValid;
      }

      if (story.unit_test && story.unit_test.status !== "passing") {
        semanticsValid = semanticError(
          `Story '${storyId}' is '${story.status}' but unit_test.status is '${story.unit_test.status}' (expected 'passing')`
        ) && semanticsValid;
      }
    }
  }

  if (semanticsValid) {
    console.log("[ok] Cross-file semantic checks passed");
  }
}

if (!allValid || !semanticsValid) {
  process.exit(1);
}
NODE
