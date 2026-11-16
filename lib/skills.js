/**
 * Bundled trellis skill provider + legacy project-copy migration.
 *
 * The 15 `trellis-*` skills ship with the package as the authoritative copy and
 * are served through DSH's skill registry: `registerBundledSkillProvider` calls
 * `ctx.skills.registerProvider(...)` during plugin apply, so the harness reads
 * each `SKILL.md` straight from the package's `skills/` folder. A normal turn
 * writes nothing into the workspace.
 *
 * Older plugin versions physically copied those skills into every project's
 * `.agents/skills/`. `migrateProjectSkillCopies` cleans that up on first sight
 * (gated on the `.trellis-version` marker those installs wrote), removing only
 * the exact official names plus the shared `_templates/` and the marker itself,
 * and leaving any user-created custom skill untouched.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertPolicyAllowsWrite } from './archive.js'

const here = path.dirname(fileURLToPath(import.meta.url))
/** Absolute directory of the packaged `skills/` folder (provider resource root). */
export const skillsRoot = path.resolve(here, '..', 'skills')

/** Version marker written by pre-0.6 project-copy installs (migration signal). */
export const VERSION_FILE_NAME = '.trellis-version'

/** Provider name advertised on `ctx.skills`. */
export const SKILL_PROVIDER_NAME = 'trellis'

/**
 * Standard precedence rank for packaged skill providers. Mirrors
 * `BUNDLED_SKILL_RANK` from `@deepseek-ai/dsh-skill`; defined locally to keep
 * this package free of a hard dependency on the registry package.
 */
const BUNDLED_SKILL_RANK = 600

/** The 15 bundled skill directory names under `skillsRoot`. */
export const SKILL_DIRS = [
  'trellis-start',
  'trellis-brainstorm',
  'trellis-before-dev',
  'trellis-check',
  'trellis-update-spec',
  'trellis-finish-work',
  'trellis-continue',
  'trellis-break-loop',
  'trellis-channel',
  'trellis-meta',
  'trellis-session-insight',
  'trellis-spec-bootstrap',
  'trellis-feat',
  'trellis-issue',
  'trellis-refactor',
]

/** Invocation policy shared by every bundled trellis skill. */
const INVOCATION = Object.freeze({ modelInvocable: true, userInvocable: true })

/**
 * Resource base for every bundled skill. Points at the package `skills/` root
 * (the parent of both the skill dirs and `_templates/`) so skill bodies that
 * reference `_templates/...` resolve correctly.
 */
const RESOURCE_BASE = Object.freeze({
  kind: 'directory',
  path: skillsRoot.split(path.sep).join('/'),
})

/**
 * Project-level template files that are deprecated in this release and must be
 * pruned from existing projects when the plugin runs there (self-healing).
 *
 * Two locations mirror the two init paths:
 *  - `.agents/skills/_templates/...` — written by old project-copy installs
 *    (now removed wholesale by `migrateProjectSkillCopies`);
 *  - `.trellis/templates/...`        — initialized by createTaskRecord on first
 *    use of a work type (lib/task.js).
 *
 * The list is deliberately hard-coded and relative: pruning NEVER touches any
 * `tasks/` directory (historical artifacts stay intact) and never scans
 * user content — only these exact relative paths are unlinked when present.
 */
export const DEPRECATED_PROJECT_TEMPLATES = [
  path.join('.agents', 'skills', '_templates', 'feat', 'implement.md'),
  path.join('.agents', 'skills', '_templates', 'refactor', 'checklist.yaml'),
  path.join('.trellis', 'templates', 'feat', 'implement.md'),
  path.join('.trellis', 'templates', 'refactor', 'checklist.yaml'),
]

/** Log a warning through ctx.logger without ever throwing into the turn. */
function warn(ctx, message) {
  try {
    if (ctx && ctx.logger && typeof ctx.logger.warn === 'function') ctx.logger.warn(message)
  } catch {
    /* logging is best-effort */
  }
}

/**
 * Prune deprecated project template files (self-healing migration).
 *
 * The harness fs (ctx.fs) has no delete primitive, so this uses node:fs
 * unlink — a tightly-bounded exception like the archive move: paths are
 * hard-coded relative, validated to sit inside the project root, and fenced by
 * `assertPolicyAllowsWrite` (fail-closed on read-only / outside-workspace
 * policies). Failures never throw into the turn: a prune that cannot run
 * (e.g. read-only sandbox) is skipped silently so breadcrumb injection keeps
 * working; the next writable turn retries.
 * @param {import('@deepseek-ai/dsh-fs').FileSystem} dshFs ctx.fs.
 * @param {string} root normalized project root (allowlist-matched).
 * @param {object} [opts] { sandboxPolicy? } resolved per-call policy.
 * @returns {Promise<{ pruned: string[], skipped: string[] }>}
 */
export async function pruneDeprecatedProjectTemplates(dshFs, root, { sandboxPolicy } = {}) {
  const pruned = []
  const skipped = []
  for (const rel of DEPRECATED_PROJECT_TEMPLATES) {
    const abs = path.join(root, rel)
    try {
      const target = await dshFs.resolve(abs)
      const info = await dshFs.stat(target)
      if (!info) continue
      // Policy fence for the node:fs mutation (fail-closed, mirrors archive).
      try {
        assertPolicyAllowsWrite(sandboxPolicy, rel.replace(/\\/g, '/'), root)
      } catch (err) {
        skipped.push(rel)
        continue
      }
      // unlink takes the real path string, not the resolved fs target object.
      fs.unlinkSync(abs)
      pruned.push(rel)
      console.log(`[trellis] pruned deprecated template: ${rel}`)
    } catch {
      /* absent or unreadable — nothing to prune */
    }
  }
  return { pruned, skipped }
}

/**
 * Parse the minimal YAML frontmatter of a SKILL.md.
 *
 * Bundled skills carry only `name` and `description`, both single-line. Values
 * wrapped in double quotes are JSON-decoded (so escapes round-trip); other
 * values are trimmed as-is. This avoids pulling in a YAML dependency.
 * @param {string} raw full SKILL.md text.
 * @returns {{ name: string, description: string, content: string }}
 * @throws When the frontmatter or a required field is missing.
 */
export function parseSkillFrontmatter(raw) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)
  if (!match) throw new Error('missing YAML frontmatter')
  let name
  let description
  for (const line of match[1].split(/\r?\n/)) {
    const field = /^(name|description):[ \t]*(.*)$/.exec(line)
    if (!field) continue
    let value = field[2].trim()
    if (value.startsWith('"')) {
      value = JSON.parse(value)
    } else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1)
    }
    if (field[1] === 'name') name = value
    else description = value
  }
  if (typeof name !== 'string' || name.length === 0) throw new Error('frontmatter missing name')
  if (typeof description !== 'string' || description.length === 0) throw new Error('frontmatter missing description')
  return { name, description, content: raw.slice(match[0].length).trim() }
}

/**
 * Read and parse one packaged skill by its directory name.
 * @param {string} skillName directory under `skillsRoot`.
 * @returns {{ name: string, description: string, content: string, path: string } | { error: Error }}
 */
export function readPackagedSkill(skillName) {
  const file = path.join(skillsRoot, skillName, 'SKILL.md')
  try {
    const raw = fs.readFileSync(file, 'utf8')
    return { ...parseSkillFrontmatter(raw), path: file }
  } catch (error) {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }
}

/**
 * Build the bundled skill provider object consumed by `ctx.skills.registerProvider`.
 * `list` reads only each frontmatter (cheap); `get` reads the full body on demand.
 * @param {object} ctx plugin context (used only for logging).
 * @returns {{ name: string, list: Function, get: Function }}
 */
export function createBundledSkillProvider(ctx) {
  return {
    name: SKILL_PROVIDER_NAME,
    async list(options = {}) {
      const candidates = []
      let complete = true
      for (const id of SKILL_DIRS) {
        if (options && options.signal) options.signal.throwIfAborted?.()
        const read = readPackagedSkill(id)
        if (read.error) {
          complete = false
          warn(ctx, `trellis skill "${id}" unavailable: ${read.error.message}`)
          continue
        }
        candidates.push({
          name: read.name,
          description: read.description,
          invocation: { ...INVOCATION },
          provider: SKILL_PROVIDER_NAME,
          source: 'bundled',
          rank: BUNDLED_SKILL_RANK,
          resourceBase: RESOURCE_BASE,
          locator: read.path,
        })
      }
      return { candidates, complete }
    },
    async get(candidate, options = {}) {
      if (options && options.signal) options.signal.throwIfAborted?.()
      const read = readPackagedSkill(candidate.name)
      if (read.error) return undefined
      return {
        name: read.name,
        description: read.description,
        invocation: { ...INVOCATION },
        provider: SKILL_PROVIDER_NAME,
        source: 'bundled',
        resourceBase: RESOURCE_BASE,
        path: read.path,
        content: read.content,
      }
    },
  }
}

/**
 * Register the bundled trellis provider on `ctx.skills`.
 *
 * Called synchronously from the plugin's `apply()` (registration belongs there;
 * remote discovery does not). Returns the registry's disposer, or a no-op when
 * the skills service is unavailable (keeps older hosts from throwing).
 * @param {object} ctx plugin context carrying `ctx.skills`.
 * @returns {(() => void)}
 */
export function registerBundledSkillProvider(ctx) {
  if (!ctx || !ctx.skills || typeof ctx.skills.registerProvider !== 'function') {
    warn(ctx, 'ctx.skills.registerProvider unavailable; bundled trellis skills not registered')
    return () => {}
  }
  return ctx.skills.registerProvider(() => createBundledSkillProvider(ctx))
}

/**
 * Remove skill directories copied into a project by older plugin versions.
 *
 * Gated on the `.trellis-version` marker those installs wrote into
 * `.agents/skills/`: no marker means the folder is the user's, so nothing is
 * touched. With the marker present, unlink only the known official skill dirs,
 * the shared `_templates/` dir, and the marker itself. `dsh-fs` has no delete
 * primitive, so this uses node:fs — bounded to hard-coded relative paths,
 * verified to be direct children of `.agents/skills`, and fenced by
 * `assertPolicyAllowsWrite` (fail-closed on read-only / outside-workspace
 * policies). It never scans user content beyond those exact names.
 *
 * @param {import('@deepseek-ai/dsh-fs').FileSystem} dshFs ctx.fs (kept for parity with the breadcrumb path).
 * @param {string} root normalized project root (allowlist-matched).
 * @param {object} [opts] { sandboxPolicy? } resolved per-call policy.
 * @returns {Promise<{ pruned: string[], skipped: string[], migrated: boolean }>}
 */
export async function migrateProjectSkillCopies(dshFs, root, { sandboxPolicy } = {}) {
  const pruned = []
  const skipped = []
  const skillsAbs = path.join(root, '.agents', 'skills')
  const resolvedSkillsAbs = path.resolve(skillsAbs)

  const markerAbs = path.join(skillsAbs, VERSION_FILE_NAME)
  let hasMarker = false
  try {
    const markerTarget = await dshFs.resolve(markerAbs)
    const info = await dshFs.stat(markerTarget)
    hasMarker = Boolean(info)
  } catch {
    /* absent or unreadable */
  }
  // node:fs fallback: some fs backends do not stat directories; the marker is a file.
  if (!hasMarker) {
    try {
      hasMarker = fs.existsSync(markerAbs)
    } catch {
      /* ignore */
    }
  }

  if (!hasMarker) {
    // Nothing of ours to migrate; still prune deprecated `.trellis/templates` files.
    try {
      await pruneDeprecatedProjectTemplates(dshFs, root, { sandboxPolicy })
    } catch {
      /* never throw into the turn */
    }
    return { pruned, skipped, migrated: false }
  }

  const dirTargets = [
    ...SKILL_DIRS.map((id) => path.join('.agents', 'skills', id)),
    path.join('.agents', 'skills', '_templates'),
  ]

  for (const rel of dirTargets) {
    const abs = path.join(root, rel)
    let exists = false
    try {
      exists = fs.existsSync(abs)
    } catch {
      exists = false
    }
    if (!exists) continue
    // Direct-child guard: never delete outside or above .agents/skills.
    if (path.resolve(path.dirname(abs)) !== resolvedSkillsAbs) {
      skipped.push(rel)
      continue
    }
    try {
      assertPolicyAllowsWrite(sandboxPolicy, rel.replace(/\\/g, '/'), root)
    } catch {
      skipped.push(rel)
      continue
    }
    try {
      fs.rmSync(abs, { recursive: true, force: true })
      pruned.push(rel)
      console.log(`[trellis] removed legacy project skill copy: ${rel}`)
    } catch {
      skipped.push(rel)
    }
  }

  // Remove the marker last, once the official dirs are gone.
  const markerRel = path.join('.agents', 'skills', VERSION_FILE_NAME)
  try {
    if (fs.existsSync(markerAbs) && path.resolve(path.dirname(markerAbs)) === resolvedSkillsAbs) {
      assertPolicyAllowsWrite(sandboxPolicy, markerRel.replace(/\\/g, '/'), root)
      fs.unlinkSync(markerAbs)
      pruned.push(markerRel)
    }
  } catch {
    skipped.push(markerRel)
  }

  try {
    await pruneDeprecatedProjectTemplates(dshFs, root, { sandboxPolicy })
  } catch {
    /* never throw into the turn */
  }

  return { pruned, skipped, migrated: pruned.length > 0 }
}
