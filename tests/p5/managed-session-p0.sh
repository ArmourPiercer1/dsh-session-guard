#!/usr/bin/env bash
# Real DSH host P5.1 contract test against a pinned published DSH package plus
# the published agent-loop testkit. No DSH source checkout is required.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd -P)
repo=$(git -C "$here" rev-parse --show-toplevel)
[[ $(node -v) == 'v24.22.3' ]] || { echo 'Use Node 24.22.3 (actions/setup-node)' >&2; exit 1; }
host=${DSH_P5_HOST_ROOT:-$repo/tests/homes/p5-host}
stamp="$host/.p5-host-lock.sha256"
mkdir -p "$host" "$repo/tests/homes/p5-npm-cache"
cp "$here/host/package.json" "$host/package.json"
cp "$here/host/package-lock.json" "$host/package-lock.json"
want=$(sha256sum "$here/host/package-lock.json" | awk '{print $1}')
echo "P5 host lock SHA-256 $want (DSH 0.3.0-rc.1, agent-loop-testkit 0.3.0-rc.1)"
if [[ ! -f "$host/node_modules/@deepseek-ai/dsh/package.json" ||
      ! -f "$host/node_modules/@deepseek-ai/dsh-agent-loop-testkit/package.json" ||
      ! -f "$stamp" || $(cat "$stamp") != "$want" ]]; then
  npm ci --prefix "$host" --ignore-scripts --no-audit --no-fund --prefer-offline \
    --cache "$repo/tests/homes/p5-npm-cache"
  printf '%s\n' "$want" > "$stamp"
fi
P5_HOST="$host" node -e 'const fs = require("fs"); const join = require("path").join; const root = process.env.P5_HOST; for (const [name, expected] of [["@deepseek-ai/dsh", "0.3.0-rc.1"], ["@deepseek-ai/dsh-agent-loop-testkit", "0.3.0-rc.1"]]) { const actual = JSON.parse(fs.readFileSync(join(root, "node_modules", name, "package.json"), "utf8")).version; if (actual !== expected) throw new Error(`${name}@${actual}, expected ${expected}`) }'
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
run=$(mktemp -d "$repo/tests/homes/p5-managed-p0.XXXXXXXX")
mkdir -p "$run/home" "$run/dsh-home"
env -i PATH="$PATH" HOME="$run/home" DSH_HOME="$run/dsh-home" DSH_PACKAGE_ROOT="$host" \
  DSH_TELEMETRY_DISABLED=1 TZ=UTC LANG=C.UTF-8 node "$here/managed-session.mjs"
