# P5 dual-provider PoC — POC-ONLY / DO NOT MERGE

This directory is a throw-away probe for one question:

> In a real DSH host, can one session use a Guard-owned reader and a second,
> tools-only provider (the shape Team would expose), and can Guard adopt that
> composition without giving up its execution/visibility guarantees?

It is **not** a product, not a P5/P6 deliverable, and must not be merged. The
product hooks it exercises live only on `poc/p5-dual-provider` and are marked
`POC-ONLY / DO NOT MERGE`.

## Fixed host

| item | value |
| --- | --- |
| DSH version | `0.3.0-rc.1` |
| source commit | `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87` |
| host install | `tests/homes/p0/install` (ignored) |
| Node | v24.21.0 |
| packages | 391 (390 + manually unpacked testkit) |
| lock SHA-256 | `e290539aed8e5ffb702e5401bc75044ff42c2c8bb46dd9856d9d91b6bbe8f592` |
| `dsh` bin SHA-256 | `d35e3bd512c438ff509e4b0d0a39fc63d07076d340ea9d6a2a848c3a7c7e74ce` |

No host source is modified. Everything runs in-process against the published
host packages; no TCP port is opened and no browser is involved.

## Prerequisites

Run from the worktree root:

```sh
npm ci --ignore-scripts
npm run p0:install
```

The published `dsh-agent-loop-testkit@0.3.0-rc.1` is not part of the normal
host install. Fetch and unpack it into the isolated install:

```sh
npm pack @deepseek-ai/dsh-agent-loop-testkit@0.3.0-rc.1 --pack-destination .artifacts/poc
mkdir -p tests/homes/p0/install/node_modules/@deepseek-ai/dsh-agent-loop-testkit
tar -xzf .artifacts/poc/deepseek-ai-dsh-agent-loop-testkit-0.3.0-rc.1.tgz \
  -C tests/homes/p0/install/node_modules/@deepseek-ai/dsh-agent-loop-testkit \
  --strip-components=1
```

Guard's built bundle has peer imports. The build output lives under
`.artifacts/poc/build/guard-*`, so expose the pinned host packages there:

```sh
mkdir -p .artifacts/node_modules/@deepseek-ai
ln -sfn ../../tests/homes/p0/install/node_modules/@deepseek-ai \
  .artifacts/node_modules/@deepseek-ai
```

Then build the Guard bundle used by every probe:

```sh
npm run build
```

`tests/homes/` and `.artifacts/` are gitignored. Each probe creates a new
`tests/homes/p5/poc/<label>-<timestamp>-<pid>/` with its own empty `DSH_HOME`,
fake `HOME`, workspace, sessions and storage, and removes it on exit.

## Probes

```sh
node tests/p5/poc/probe-baseline.mjs   # real Guard alone: trust + allow/deny
node tests/p5/poc/dual.mjs             # one preset, Guard + tools-only Team
node tests/p5/poc/ab.mjs               # packaging A/B, Team id vs Guard id
node tests/p5/poc/negative.mjs         # rejection and leakage cases
node tests/p5/poc/executor.mjs         # a second execution accessor in an isolate
node tests/p5/poc/lifecycle.mjs        # close, status re-arm, re-establish
```

Results are written to `.artifacts/poc/*-result.json`; stdout prints one
`PASS`/`FAIL` line per check.

`dual.mjs` and `ab.mjs` use `team-tools.mjs`, a fake tools-only provider that
registers `team_status`. It deliberately does **not** import Team code, Team
artifacts or Team databases.

`negative.mjs` covers:

- no declared extra tools → composition succeeds but Guard silently hides them;
- declared tool name overlapping a Guard capability → refused;
- provider service in a non-isolate preset → refused;
- provider re-registering `bash` → refused;
- provider providing a second root `fs` → refused by Cordis;
- a declared pass-through tool using host `fs` → reads what Guard denies.

## Known limits

- The `A` layout uses the Team preset id but not the real Team plugin, services
  or database. It proves mechanical composition, not Team co-installation.
- `tests/homes/p0/install` is a local pinned install, not a fresh npm
  resolution. The fingerprint above records exactly what was used.
- The Web/approval/subagent services are stubs. Approval, Web routes, Officer
  and consumer limits are out of scope.
- These probes do not prove P5 or P6 complete. See
  the main checkout's `.artifacts/research/p5-dual-provider-poc.md` for the full findings.
