/* v040-scenarios
[{"group":"guard","product":"guard","host":"none","backend":"none","owner":"P6","variant":"skills-read","evidence":["test:pass"],"tests":[["skill-read-fd-pin","Guard skill reads stay on the opened fd when the path is swapped","A skill instruction file is read through a no-follow descriptor after its real path is checked; replacing the path with an outside symlink at the check/read seam does not change the bytes returned"]]}]
*/
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readGuardSkillText } from '../../../packages/dsh-adapter/src/guard-skills.ts'

test('skill read is pinned to the checked descriptor across a path swap', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'guard-skill-workspace-'))
  const outside = mkdtempSync(join(tmpdir(), 'guard-skill-outside-'))
  const directory = join(workspace, '.dsh', 'skills', 'race')
  mkdirSync(directory, { recursive: true })
  const path = join(directory, 'SKILL.md')
  writeFileSync(path, '---\nname: race\ndescription: Inside.\n---\n\nINSIDE_BODY\n')
  writeFileSync(join(outside, 'SKILL.md'), '---\nname: race\ndescription: Outside.\n---\n\nOUTSIDE_BODY\n')
  let swapped = false
  const result = await readGuardSkillText(path, workspace, undefined, () => {
    unlinkSync(path)
    symlinkSync(join(outside, 'SKILL.md'), path)
    swapped = true
    assert.equal(realpathSync(path), realpathSync(join(outside, 'SKILL.md')))
  })
  assert.equal(swapped, true)
  assert.match(result?.raw ?? '', /INSIDE_BODY/)
  assert.equal((result?.raw ?? '').includes('OUTSIDE_BODY'), false)
})
