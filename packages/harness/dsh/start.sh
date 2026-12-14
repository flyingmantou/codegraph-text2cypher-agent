#!/usr/bin/env bash
set -euo pipefail

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
project_dir="$(cd -- "$runtime_dir/../../.." && pwd)"

if [[ -z "${CODEGRAPH_DSH_ROOT:-}" && -d "$project_dir/../deepseek-harness" ]]; then
  CODEGRAPH_DSH_ROOT="$project_dir/../deepseek-harness"
fi
checkout="${CODEGRAPH_DSH_ROOT:?Set CODEGRAPH_DSH_ROOT to the built dsh source directory (e.g. ../deepseek-harness)}"
checkout="$(cd -- "$checkout" && pwd)"

if [[ -z "${CODEGRAPH_NODE:-}" && -x "$checkout/.course-node/bin/node" ]]; then
  node_bin="$checkout/.course-node/bin/node"
else
  node_bin="${CODEGRAPH_NODE:-node}"
fi

cd "$project_dir"

export DSH_HOME="${CODEGRAPH_DSH_HOME:-$project_dir/.runtime/dsh-home}"
export DSH_AGENTS_HOME="$DSH_HOME/agents"
export DSH_TELEMETRY_DISABLED=1
mkdir -p "$DSH_HOME"
exec "$node_bin" --env-file-if-exists="${CODEGRAPH_ENV_FILE:-$project_dir/.env}" \
  "$checkout/apps/cli/lib/bin.js" web --patch "$runtime_dir/runtime.patch.yml" \
  --host 127.0.0.1 --port "${CODEGRAPH_PORT:-3441}" --no-open
