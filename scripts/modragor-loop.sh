#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

MAX_ITERATIONS="${1:-${MAX_ITERATIONS:-10}}"
SLEEP_SECONDS="${2:-${SLEEP_SECONDS:-3}}"

MODEL_FILE="${MODEL_FILE:-$ROOT_DIR/model.json}"
STATES_FILE="${STATES_FILE:-$ROOT_DIR/states.json}"
PRD_FILE="${PRD_FILE:-$ROOT_DIR/prd.json}"
DRIFT_SNAPSHOT_FILE="${DRIFT_SNAPSHOT_FILE:-$ROOT_DIR/schema.snapshot.json}"
PREFLIGHT_CONTEXT_FILE="${PREFLIGHT_CONTEXT_FILE:-$ROOT_DIR/.modragor/preflight-context.json}"
PROGRESS_FILE="${PROGRESS_FILE:-$ROOT_DIR/progress.txt}"
AGENTS_FILE="${AGENTS_FILE:-$ROOT_DIR/AGENTS.md}"

MODRAGOR_AGENT_BIN="${MODRAGOR_AGENT_BIN:-claude}"
MODRAGOR_AGENT_ARGS="${MODRAGOR_AGENT_ARGS:---dangerously-skip-permissions -p}"
MODRAGOR_AGENT_MODE="${MODRAGOR_AGENT_MODE:-arg}"
MODRAGOR_POST_CHECKS_CMD="${MODRAGOR_POST_CHECKS_CMD:-}"

BLUE='\033[0;34m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
CYAN='\033[0;36m'
DIM='\033[2m'
NC='\033[0m'

show_banner() {
  echo ""
  echo -e "${CYAN}╔═══════════════════════════════════════════════════════════════╗${NC}"
  echo -e "${CYAN}║${NC}                      ${BLUE}M O D R A G O R${NC}                        ${CYAN}║${NC}"
  echo -e "${CYAN}║${NC}                Model Driven Agent Orchestrator              ${CYAN}║${NC}"
  echo -e "${CYAN}╚═══════════════════════════════════════════════════════════════╝${NC}"
  echo ""
}

check_dependencies() {
  local missing=0

  for dep in node npx jq "$MODRAGOR_AGENT_BIN"; do
    if ! command -v "$dep" >/dev/null 2>&1; then
      echo -e "${RED}[error]${NC} Missing dependency: $dep" >&2
      missing=1
    fi
  done

  if [ "$missing" -ne 0 ]; then
    exit 1
  fi

  if [ ! -f "$PRD_FILE" ] || [ ! -f "$MODEL_FILE" ] || [ ! -f "$STATES_FILE" ]; then
    echo -e "${RED}[error]${NC} model.json, states.json, and prd.json are required." >&2
    exit 1
  fi

  if [ ! -f "$PROGRESS_FILE" ]; then
    cat > "$PROGRESS_FILE" << 'PROGRESS'
# Modragor Progress

## Learnings
<!-- Cross-iteration findings and reusable patterns -->

---

## Session Log
PROGRESS
  fi

  if [ ! -f "$AGENTS_FILE" ]; then
    cat > "$AGENTS_FILE" << 'AGENTS'
# Modragor Agent Rituals

## Mandatory Gates
- Always run preflight before implementation
- Never bypass model/state contracts
- Never mark story done if tests fail
AGENTS
  fi
}

count_remaining() {
  jq '[.user_stories[] | select(.status != "done" and .status != "complete")] | length' "$PRD_FILE"
}

count_total() {
  jq '[.user_stories[]] | length' "$PRD_FILE"
}

build_prompt() {
  local iteration="$1"
  local context_json
  context_json="$(cat "$PREFLIGHT_CONTEXT_FILE")"

  cat <<PROMPT
You are Modragor, an autonomous coding agent. Complete exactly ONE user story this iteration.

## Inputs
- PRD: $PRD_FILE
- Model: $MODEL_FILE
- States: $STATES_FILE
- Progress: $PROGRESS_FILE
- Agent Rituals: $AGENTS_FILE

## Preflight Context (already validated)
$context_json

## Required workflow
1. Read PRD + progress + rituals.
2. Implement only selected story from preflight context.
3. Respect model.json relations/types and states.json transitions/guards.
4. Run quality checks (typecheck/tests/build).
   - For tests, run the selected story unit test file from selected_story.unit_test.file.
   - Do not block completion on unrelated pending-story tests.
5. Update prd.json story status only if checks pass.
6. If story status becomes done/complete:
   - set unit_test.status to "passing" (allowed values: pending|passing|failing).
   - never use "done" for unit_test.status.
7. Commit with conventional format: type(scope): message.
8. Append iteration notes to progress.txt.

## Completion rules
- If checks fail: do not mark story done and do not commit broken code.
- The loop will enforce schema + semantic validation after your response.
- Root PRD status must use only: pending | in_progress | complete | blocked.
- If all stories are done, output exactly: <modragor-complete>ALL DONE</modragor-complete>

## Iteration tag
- Iteration: $iteration
PROMPT
}

run_agent() {
  local prompt="$1"
  local -a args=()

  if [ -n "$MODRAGOR_AGENT_ARGS" ]; then
    # shellcheck disable=SC2206
    args=($MODRAGOR_AGENT_ARGS)
  fi

  if [ "$MODRAGOR_AGENT_MODE" = "stdin" ]; then
    printf "%s\n" "$prompt" | "$MODRAGOR_AGENT_BIN" "${args[@]}"
  else
    "$MODRAGOR_AGENT_BIN" "${args[@]}" "$prompt"
  fi
}

run_post_iteration_gates() {
  echo -e "${BLUE}[info]${NC} Running post-agent structural validation"
  if ! "$ROOT_DIR/scripts/validate.sh" "$MODEL_FILE" "$STATES_FILE" "$PRD_FILE"; then
    echo -e "${RED}[error]${NC} Post-agent validation failed"
    return 1
  fi

  if [ -n "$MODRAGOR_POST_CHECKS_CMD" ]; then
    echo -e "${BLUE}[info]${NC} Running post-agent checks: ${DIM}$MODRAGOR_POST_CHECKS_CMD${NC}"
    if ! bash -lc "$MODRAGOR_POST_CHECKS_CMD"; then
      echo -e "${RED}[error]${NC} Post-agent checks failed"
      return 1
    fi
  fi

  return 0
}

normalize_prd_conventions() {
  local tmp_file
  tmp_file="$(mktemp -t modragor-prd.XXXXXX)"

  jq '
    .status = (if .status == "done" then "complete" else .status end)
    | .user_stories = ((.user_stories // []) | map(
        if ((.unit_test.status? // "") == "done")
        then .unit_test.status = "passing"
        else .
        end
      ))
    | ([.user_stories[]? | select(.status == "pending" or .status == "in_progress")] | length) as $remaining
    | .status = (
        if $remaining == 0 then "complete"
        elif .status == "complete" then "in_progress"
        else .status
        end
      )
  ' "$PRD_FILE" > "$tmp_file"

  mv "$tmp_file" "$PRD_FILE"
}

main() {
  show_banner
  check_dependencies

  local remaining
  remaining="$(count_remaining)"
  if [ "$remaining" -eq 0 ]; then
    echo -e "${GREEN}[ok]${NC} All stories already completed."
    exit 0
  fi

  local total
  total="$(count_total)"

  echo -e "${BLUE}[info]${NC} Starting Modragor loop"
  echo -e "${BLUE}[info]${NC} Stories remaining: ${YELLOW}$remaining${NC}/$total"
  echo -e "${BLUE}[info]${NC} Agent: $MODRAGOR_AGENT_BIN ($MODRAGOR_AGENT_MODE)"

  mkdir -p "$ROOT_DIR/logs"

  for ((i = 1; i <= MAX_ITERATIONS; i++)); do
    echo ""
    echo -e "${CYAN}═══════════════════════════════════════════════════════════${NC}"
    echo -e "${CYAN}  Iteration $i / $MAX_ITERATIONS${NC}"
    echo -e "${CYAN}═══════════════════════════════════════════════════════════${NC}"

    if ! "$ROOT_DIR/scripts/preflight.sh" "$MODEL_FILE" "$STATES_FILE" "$PRD_FILE" "$DRIFT_SNAPSHOT_FILE"; then
      echo -e "${RED}[error]${NC} Preflight failed. Loop stopped."
      exit 1
    fi

    local selected_story
    selected_story="$(jq -r '.selected_story.id + " - " + .selected_story.title' "$PREFLIGHT_CONTEXT_FILE")"
    echo -e "${BLUE}[info]${NC} Selected story: ${YELLOW}$selected_story${NC}"

    local prompt
    prompt="$(build_prompt "$i")"

    local timestamp
    timestamp="$(date '+%Y%m%d_%H%M%S')"
    local log_file="$ROOT_DIR/logs/modragor_loop_iter_${i}_${timestamp}.log"

    set +e
    local result
    result="$(run_agent "$prompt" 2>&1 | tee "$log_file")"
    local exit_code=$?
    set -e

    if [ "$exit_code" -ne 0 ]; then
      echo -e "${YELLOW}[warn]${NC} Agent exited with code $exit_code (continuing)"
    fi

    local completion_signaled=0
    if [[ "$result" == *"<modragor-complete>"* ]]; then
      completion_signaled=1
    fi

    normalize_prd_conventions

    if ! run_post_iteration_gates; then
      echo -e "${YELLOW}[warn]${NC} Iteration $i rejected by loop gates"
      if [ "$i" -lt "$MAX_ITERATIONS" ]; then
        echo -e "${BLUE}[info]${NC} Retrying next iteration in ${SLEEP_SECONDS}s"
        sleep "$SLEEP_SECONDS"
        continue
      fi
      break
    fi

    remaining="$(count_remaining)"
    if [ "$remaining" -eq 0 ]; then
      echo -e "${GREEN}[ok]${NC} All stories completed."
      exit 0
    fi

    if [ "$completion_signaled" -eq 1 ]; then
      echo -e "${YELLOW}[warn]${NC} Agent signaled completion but stories remain (${remaining}). Continuing."
    fi

    echo -e "${BLUE}[info]${NC} Remaining stories: ${YELLOW}$remaining${NC}. Sleeping ${SLEEP_SECONDS}s"
    sleep "$SLEEP_SECONDS"
  done

  echo -e "${RED}[error]${NC} Reached max iterations without full completion."
  exit 1
}

main
