#!/usr/bin/env bash
# Only builds and patches an isolated, fixed Guard snapshot. Linux x64.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd -P)
repo=$(git -C "$here" rev-parse --show-toplevel)
base=a4a72ae83bc4ebdc5db5d50fab748e35a64418b6
host=bb6cdc38265d7e445b9ae6e18ff025cc918a9b87
source_dir=$(cd "${DSH_SOURCE:?Point DSH_SOURCE at a built rc.1 checkout}" && pwd -P)
[[ $(git -C "$source_dir" rev-parse HEAD) == "$host" ]] || { echo 'Wrong DSH revision' >&2; exit 1; }
[[ -z $(git -C "$source_dir" status --porcelain --untracked-files=no) ]] || { echo 'Modified DSH sources' >&2; exit 1; }
git -C "$repo" cat-file -e "$base^{commit}"
node -e 'if (process.version !== "v24.22.3" || process.platform !== "linux" || process.arch !== "x64") throw Error("Use Linux x64 and Node v24.22.3")'
modules=(packages/{preset/agent-preset-registry,core/tools,test-support/agent-loop-testkit}/lib/index.js)
fingerprint() { (cd "$source_dir" && sha256sum "${modules[@]}"); }
before=$(fingerprint)
printf 'DSH %s\n%s\nGuard %s\n' "$host" "$before" "$base"
mkdir -p "$repo/tests/homes"
run=$(mktemp -d "$repo/tests/homes/scoped-root.XXXXXXXX")
git clone -q --no-checkout --no-hardlinks "$repo" "$run/subject"
cd "$run/subject"
git switch -q --detach "$base"
git apply --check "$here/fixture.patch"
npm ci --ignore-scripts --no-audit --no-fund --prefer-offline
# Provide the public runtime peer only to the disposable bundle.
peer="$source_dir/apps/cli/node_modules/@deepseek-ai/dsh-tool-fs-search"
test -f "$peer/package.json"
mkdir -p .artifacts/probe/node_modules/@deepseek-ai "$run/home"
ln -s "$peer" .artifacts/probe/node_modules/@deepseek-ai/dsh-tool-fs-search
probe() {
  env -i PATH="$PATH" HOME="$run/home" DSH_HOME="$run/home" DSH_SOURCE="$source_dir" \
    DSH_TELEMETRY_DISABLED=1 node "$@"
}
build() {
  probe --input-type=module -e '
    import { buildProduct } from "./scripts/build.mjs"
    import { writeFileSync } from "node:fs"
    const built = await buildProduct("guard", ".artifacts/probe")
    writeFileSync(".artifacts/probe/bundle.json", JSON.stringify({ root: built.root, hash: built.hash }))
    console.log("Guard archive SHA-256", built.hash)
  '
}
build
probe "$here/check.mjs" baseline
git apply "$here/fixture.patch"
build
probe "$here/check.mjs" revoke
probe "$here/check.mjs" unload
probe --test tests/p5/service-contract.test.mjs
[[ $(fingerprint) == "$before" ]] || { echo 'Host artifacts changed' >&2; exit 1; }
echo 'PASS isolated P5 scoped-root probe (synthetic collaboration only)'
