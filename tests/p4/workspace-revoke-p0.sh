#!/usr/bin/env bash
# P4 same-workspace revocation test against the pinned DSH package host.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd -P)
repo=$(git -C "$here" rev-parse --show-toplevel)
[[ $(node -v) == 'v24.22.3' ]] || { echo 'Use Node 24.22.3 (actions/setup-node)' >&2; exit 1; }
host=${DSH_P4_HOST_ROOT:-$repo/tests/homes/p4-host}
host_src="$here/../p5/host"
stamp="$host/.p4-host-lock.sha256"
mkdir -p "$host" "$repo/tests/homes/p4-npm-cache"
cp "$host_src/package.json" "$host/package.json"
cp "$host_src/package-lock.json" "$host/package-lock.json"
want=$(sha256sum "$host_src/package-lock.json" | awk '{print $1}')
echo "P4 host lock SHA-256 $want (DSH 0.3.0-rc.1, agent-loop-testkit 0.3.0-rc.1)"
if [[ ! -f "$host/node_modules/@deepseek-ai/dsh/package.json" ||
      ! -f "$host/node_modules/@deepseek-ai/dsh-agent-loop-testkit/package.json" ||
      ! -f "$stamp" || $(cat "$stamp") != "$want" ]]; then
  npm ci --prefix "$host" --ignore-scripts --no-audit --no-fund --prefer-offline \
    --cache "$repo/tests/homes/p4-npm-cache"
  printf '%s\n' "$want" > "$stamp"
fi
P4_HOST="$host" node -e 'const fs = require("fs"); const join = require("path").join; const root = process.env.P4_HOST; for (const [name, expected] of [["@deepseek-ai/dsh", "0.3.0-rc.1"], ["@deepseek-ai/dsh-agent-loop-testkit", "0.3.0-rc.1"]]) { const actual = JSON.parse(fs.readFileSync(join(root, "node_modules", name, "package.json"), "utf8")).version; if (actual !== expected) throw new Error(`${name}@${actual}, expected ${expected}`) }'
cd "$repo"
node --input-type=module -e '
  import { mkdirSync, writeFileSync } from "node:fs"
  import { buildProduct } from "./scripts/build.mjs"
  mkdirSync(".artifacts/probe", { recursive: true })
  const built = await buildProduct("guard", ".artifacts/probe")
  writeFileSync(".artifacts/probe/bundle.json", JSON.stringify({ root: built.root, hash: built.hash }))
  console.log("Guard archive SHA-256", built.hash)
'
mkdir -p "$repo/.artifacts/probe/node_modules/@deepseek-ai"
ln -sfn "$host/node_modules/@deepseek-ai/dsh-tool-fs-search" "$repo/.artifacts/probe/node_modules/@deepseek-ai/dsh-tool-fs-search"
run=$(mktemp -d "$repo/tests/homes/p4-workspace-p0.XXXXXXXX")
mkdir -p "$run/home" "$run/dsh-home"
env -i PATH="$PATH" HOME="$run/home" DSH_HOME="$run/dsh-home" DSH_PACKAGE_ROOT="$host" \
  DSH_TELEMETRY_DISABLED=1 TZ=UTC LANG=C.UTF-8 node "$here/workspace-revoke.mjs"
mkdir -p "$run/perf-home" "$run/perf-dsh-home"
env -i PATH="$PATH" HOME="$run/perf-home" DSH_HOME="$run/perf-dsh-home" DSH_PACKAGE_ROOT="$host" \
  DSH_TELEMETRY_DISABLED=1 TZ=UTC LANG=C.UTF-8 node "$repo/tests/p6/perf-cache.mjs"
mkdir -p "$run/poc-home" "$run/poc-dsh-home"
env -i PATH="$PATH" HOME="$run/poc-home" DSH_HOME="$run/poc-dsh-home" DSH_PACKAGE_ROOT="$host" \
  DSH_TELEMETRY_DISABLED=1 TZ=UTC LANG=C.UTF-8 node "$repo/tests/poc/p6-external-tools.mjs"
mkdir -p "$run/external-home" "$run/external-dsh-home"
env -i PATH="$PATH" HOME="$run/external-home" DSH_HOME="$run/external-dsh-home" DSH_PACKAGE_ROOT="$host" \
  DSH_TELEMETRY_DISABLED=1 TZ=UTC LANG=C.UTF-8 node "$repo/tests/p6/external-policy.mjs"
mkdir -p "$run/skills-home" "$run/skills-dsh-home"
env -i PATH="$PATH" HOME="$run/skills-home" DSH_HOME="$run/skills-dsh-home" DSH_PACKAGE_ROOT="$host" \
  DSH_TELEMETRY_DISABLED=1 TZ=UTC LANG=C.UTF-8 node "$repo/tests/p6/skills.mjs"
mkdir -p "$run/extreme-home" "$run/extreme-dsh-home"
env -i PATH="$PATH" HOME="$run/extreme-home" DSH_HOME="$run/extreme-dsh-home" DSH_PACKAGE_ROOT="$host" \
  DSH_TELEMETRY_DISABLED=1 TZ=UTC LANG=C.UTF-8 node "$repo/tests/p6/extreme.mjs"
mkdir -p "$run/isolation-home" "$run/isolation-dsh-home"
env -i PATH="$PATH" HOME="$run/isolation-home" DSH_HOME="$run/isolation-dsh-home" DSH_PACKAGE_ROOT="$host" \
  DSH_TELEMETRY_DISABLED=1 TZ=UTC LANG=C.UTF-8 node "$repo/tests/p6/isolation.mjs"
mkdir -p "$run/reconnect-home" "$run/reconnect-dsh-home"
env -i PATH="$PATH" HOME="$run/reconnect-home" DSH_HOME="$run/reconnect-dsh-home" DSH_PACKAGE_ROOT="$host" \
  DSH_TELEMETRY_DISABLED=1 TZ=UTC LANG=C.UTF-8 node "$repo/tests/p6/reconnect.mjs"
mkdir -p "$run/reconnect-exhaustion-home" "$run/reconnect-exhaustion-dsh-home"
env -i PATH="$PATH" HOME="$run/reconnect-exhaustion-home" DSH_HOME="$run/reconnect-exhaustion-dsh-home" DSH_PACKAGE_ROOT="$host" \
  DSH_TELEMETRY_DISABLED=1 TZ=UTC LANG=C.UTF-8 node "$repo/tests/p6/reconnect-exhaustion.mjs"
mkdir -p "$run/reconnect-tools-home" "$run/reconnect-tools-dsh-home"
env -i PATH="$PATH" HOME="$run/reconnect-tools-home" DSH_HOME="$run/reconnect-tools-dsh-home" DSH_PACKAGE_ROOT="$host" \
  DSH_TELEMETRY_DISABLED=1 TZ=UTC LANG=C.UTF-8 node "$repo/tests/p6/reconnect-tools.mjs"
mkdir -p "$run/exec-host-home" "$run/exec-host-dsh-home"
env -i PATH="$PATH" HOME="$run/exec-host-home" DSH_HOME="$run/exec-host-dsh-home" DSH_PACKAGE_ROOT="$host" \
  DSH_TELEMETRY_DISABLED=1 TZ=UTC LANG=C.UTF-8 node "$repo/tests/p6/exec-host.mjs"
mkdir -p "$run/native-exec-host-home" "$run/native-exec-host-dsh-home"
env -i PATH="$PATH" HOME="$run/native-exec-host-home" DSH_HOME="$run/native-exec-host-dsh-home" DSH_PACKAGE_ROOT="$host" \
  DSH_TELEMETRY_DISABLED=1 TZ=UTC LANG=C.UTF-8 node "$repo/tests/p6/native-exec-host.mjs"
