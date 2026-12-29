#!/usr/bin/env node
// P0 D: fetch the published Team v0.4.0 release asset used by the native-Team
// experiment. This never commits or vendors Team code; the archive lives under
// the ignored tests/homes tree and is verified against a pinned SHA-256.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

export const TEAM_VERSION = '0.4.0'
export const TEAM_COMMIT = '67957acd751c8b33e0b2863cdf277aed9ffc1b24'
export const TEAM_SHA256 = '304796e8f18cb341f0d672e043b983a0c4dc02a77f204f31041fc92864a412d7'
export const TEAM_ARCHIVE = join(REPO_ROOT, 'tests', 'homes', 'p0', 'team-release', `dsh-agent-team-${TEAM_VERSION}.tgz`)
const TEAM_URL = `https://github.com/ArmourPiercer1/dsh-agent-team/releases/download/v${TEAM_VERSION}/dsh-agent-team-${TEAM_VERSION}.tgz`

function digest(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export async function ensureTeamArchive() {
  if (existsSync(TEAM_ARCHIVE) && digest(TEAM_ARCHIVE) === TEAM_SHA256) return TEAM_ARCHIVE
  mkdirSync(join(TEAM_ARCHIVE, '..'), { recursive: true })
  const response = await fetch(TEAM_URL, { redirect: 'follow' })
  if (!response.ok) throw new Error(`Team release download failed: HTTP ${response.status} ${TEAM_URL}`)
  const temp = `${TEAM_ARCHIVE}.download-${process.pid}`
  writeFileSync(temp, Buffer.from(await response.arrayBuffer()))
  if (digest(temp) !== TEAM_SHA256) {
    throw new Error(`Team release digest mismatch for ${TEAM_URL}; expected ${TEAM_SHA256}`)
  }
  renameSync(temp, TEAM_ARCHIVE)
  return TEAM_ARCHIVE
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(await ensureTeamArchive())
}
