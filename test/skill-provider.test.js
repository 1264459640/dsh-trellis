import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createBundledSkillProvider,
  registerBundledSkillProvider,
  parseSkillFrontmatter,
  readPackagedSkill,
  SKILL_DIRS,
  SKILL_PROVIDER_NAME,
} from '../lib/skills.js'

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

test('parseSkillFrontmatter extracts name/description and strips the block', () => {
  const raw = '---\nname: demo-skill\ndescription: "示例：用于演示的 skill"\n---\n\n# demo\n\nbody'
  const parsed = parseSkillFrontmatter(raw)
  assert.equal(parsed.name, 'demo-skill')
  assert.equal(parsed.description, '示例：用于演示的 skill')
  assert.equal(parsed.content, '# demo\n\nbody')
})

test('parseSkillFrontmatter rejects missing frontmatter or fields', () => {
  assert.throws(() => parseSkillFrontmatter('# no frontmatter'))
  assert.throws(() => parseSkillFrontmatter('---\nname: x\n---\nbody'))
  assert.throws(() => parseSkillFrontmatter('---\ndescription: "d"\n---\nbody'))
})

test('list() returns all bundled skills with valid metadata', async () => {
  const provider = createBundledSkillProvider({})
  assert.equal(provider.name, SKILL_PROVIDER_NAME)
  const obs = await provider.list({})
  assert.equal(obs.complete, true)
  assert.equal(obs.candidates.length, SKILL_DIRS.length)
  const names = obs.candidates.map((c) => c.name).sort()
  for (const id of SKILL_DIRS) assert.ok(names.includes(id), `missing ${id}`)
  for (const c of obs.candidates) {
    assert.match(c.name, KEBAB)
    assert.ok(c.description.length > 0)
    assert.equal(c.provider, 'trellis')
    assert.equal(c.source, 'bundled')
    assert.equal(c.rank, 600)
    assert.deepEqual(c.invocation, { modelInvocable: true, userInvocable: true })
    assert.equal(c.resourceBase.kind, 'directory')
    assert.ok(c.resourceBase.path.split('/').pop() === 'skills', 'resource base must be the skills root')
    assert.ok(c.locator.endsWith('SKILL.md'))
  }
})

test('get() returns the body without frontmatter', async () => {
  const provider = createBundledSkillProvider({})
  const obs = await provider.list({})
  const feat = obs.candidates.find((c) => c.name === 'trellis-feat')
  assert.ok(feat, 'trellis-feat candidate missing')
  const def = await provider.get(feat, {})
  assert.equal(def.name, 'trellis-feat')
  assert.ok(def.content.startsWith('# trellis-feat'))
  assert.doesNotMatch(def.content, /^---/)
  assert.equal(def.provider, 'trellis')
  assert.equal(def.source, 'bundled')
  assert.deepEqual(def.invocation, { modelInvocable: true, userInvocable: true })
})

test('readPackagedSkill returns an error result for an unknown skill', () => {
  const read = readPackagedSkill('does-not-exist')
  assert.ok(read.error instanceof Error)
})

test('registerBundledSkillProvider registers a provider on ctx.skills', () => {
  let captured
  const ctx = {
    skills: {
      registerProvider(create) {
        captured = create({ signal: new AbortController().signal, invalidate() {} })
        return () => {}
      },
    },
  }
  const dispose = registerBundledSkillProvider(ctx)
  assert.equal(typeof dispose, 'function')
  assert.equal(captured.name, SKILL_PROVIDER_NAME)
})

test('registerBundledSkillProvider is a no-op without a skills service', () => {
  const dispose = registerBundledSkillProvider({})
  assert.equal(typeof dispose, 'function')
})
