#!/usr/bin/env bash
# Real DSH host P5.1 contract test. Requires a built, clean DSH rc.1 checkout
# at bb6cdc38265d7e445b9ae6e18ff025cc918a9b87 and Node 24.22.3.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd -P)
repo=$(git -C "$here" rev-parse --show-toplevel)
host=bb6cdc38265d7e445b9ae6e18ff025cc918a9b87
source_dir=$(cd "${DSH_SOURCE:?Point DSH_SOURCE at the built fixed rc.1 checkout}" && pwd -P)
[[ $(git -C "$source_dir" rev-parse HEAD) == "$host" ]] || { echo 'Wrong DSH revision' >&2; exit 1; }
[[ -z $(git -C "$source_dir" status --porcelain --untracked-files=no) ]] || { echo 'Modified DSH sources' >&2; exit 1; }
[[ $(node -v) == 'v24.22.3' ]] || { echo 'Use Node 24.22.3 (actions/setup-node)' >&2; exit 1; }
mkdir -p "$repo/.artifacts/probe/node_modules/@deepseek-ai"
peer="$source_dir/apps/cli/node_modules/@deepseek-ai/dsh-tool-fs-search"
[[ -f "$peer/package.json" ]] || { echo 'DSH peer dsh-tool-fs-search missing' >&2; exit 1; }
ln -sfn "$peer" "$repo/.artifacts/probe/node_modules/@deepseek-ai/dsh-tool-fs-search"
cd "$repo"
node --input-type=module -e '
  import { mkdirSync, writeFileSync } from "node:fs"
  import { buildProduct } from "./scripts/build.mjs"
  mkdirSync(".artifacts/probe", { recursive: true })
  const built = await buildProduct("guard", ".artifacts/probe")
  writeFileSync(".artifacts/probe/bundle.json", JSON.stringify({ root: built.root, hash: built.hash }))
  console.log("Guard archive SHA-256", built.hash)
'
run=$(mktemp -d "$repo/tests/homes/p5-managed.XXXXXXXX")
mkdir -p "$run/home" "$run/dsh-home"
env -i PATH="$PATH" HOME="$run/home" DSH_HOME="$run/dsh-home" DSH_SOURCE="$source_dir" \
  DSH_TELEMETRY_DISABLED=1 TZ=UTC LANG=C.UTF-8 node "$here/managed-session.mjs"
