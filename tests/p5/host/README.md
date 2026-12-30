# P5 real-host package pin

P5.1 uses the published `@deepseek-ai/dsh@0.3.0-rc.1` host and the published
`@deepseek-ai/dsh-agent-loop-testkit@0.3.0-rc.1` test support in CI. The DSH
release corresponds to the fixed P0 host source commit
`bb6cdc38265d7e445b9ae6e18ff025cc918a9b87` recorded by `tests/p0/host-lock.json`.
This directory pins the package graph needed by the real-host P5 test without
requiring a DSH source checkout.

- `package-lock.json` SHA-256: `4ab7afa3c7f714327c1614188c5acce4d20ac34a765617dc37a764952315422a`
- `package.json` SHA-256: `8a2c3fa2b91b6afa0476f1f1fd43ecb51ee94111aa20f19f997b3a9d23cb7659`
- Host and testkit versions: `0.3.0-rc.1`
- Runner: `npm run p5:managed:p0` (requires Node `24.22.3`)
- CI job: `p5-managed` in `.github/workflows/engineering.yml`

The source-checkout runner `npm run p5:managed` remains available for local
work; both runners execute `tests/p5/managed-session.mjs` against the same
public DSH API.
