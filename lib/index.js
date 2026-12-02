/**
 * trellis-workflow — self-contained Trellis workflow trigger for DSH.
 *
 * A static Cordis plugin (loaded by the profile's plugin loader, not the
 * dynamic-cordis sandbox). It:
 *
 *  1. subscribes to the per-turn `agent/pre-step` waterfall, resolves the
 *     session's project by cwd, reads that project's `.trellis` runtime state
 *     (session file → active task → task.json → stage-aware phase) and phase breadcrumb,
 *     and injects a user-role breadcrumb message into the turn — the same shape
 *     `@deepseek-ai/dsh-agent-instructions` uses, scoped to an allowlist so it
 *     is effectively workspace-level;
 *  2. registers the 15 `trellis-*` skills as a built-in provider on
 *     `ctx.skills` (registerProvider) so the harness reads them straight from
 *     the package's `skills/` folder — nothing is copied into the workspace;
 *     older project copies left in `.agents/skills/` are migrated away;
 *  3. registers diagnostic and task management tools (`trellis_state`,
 *     `trellis_task_create`, `trellis_task_update`, `trellis_task_archive`);
 *  4. injects `.trellis/doc.json`'s configured files as bounded BODIES
 *     (`trellis:spec-index`) when an allowlisted project declares them, and
 *     falls back to a compact `.trellis/spec/` index otherwise — the replacement
 *     for the spec guidance that used to ride along with `.trellis/workflow.md`,
 *     which this plugin no longer creates or injects (a project-level
 *     `[workflow-state:*]` override block is still READ, see composeBreadcrumb);
 *  5. validates the active task slug (`<work-type>-<mm-dd>-<name>`, see
 *     `skills/_templates/work-types.md`) and surfaces a warning in both the
 *     per-turn breadcrumb and `trellis_state` when it does not conform.
 *
 * No Trellis AGPL source is vendored; workflow semantics are rewritten.
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import path from 'node:path'
import { NAME, SCHEMA, SOURCE_KIND, API_PREFIX } from './meta.js'
import { normalizePath, matchAllowlist, trellisPaths } from './resolve.js'
import {
  activeTaskFromSession,
  activeTaskForSession,
  activeTaskPointer,
  taskSummaryOf,
  phaseForTask,
  composeBreadcrumb,
  validateSlug,
  ymKeyFromSlug,
  stageOnTrack,
  fallbackStage,
} from './state.js'
import {
  shouldSkip,
  buildBreadcrumbMessage,
  findActiveStep,
  formatStepPrompt,
  formatStepReminder,
  getStagePractices,
  formatPracticesPrompt,
} from './breadcrumb.js'
import { registerBundledSkillProvider, migrateProjectSkillCopies } from './skills.js'
import { registerTrellisSettings } from './settings.js'
import { isTrustedApiRequest } from './trust.js'
import {
  validateCreateArgs,
  createTaskRecord,
  validateUpdateArgs,
  updateTaskRecord,
  bindTaskPointer,
  unbindTaskPointer,
  bindSessionToExistingTask,
  skipTaskPointer,
  sessionFileBasename,
  cascadeParentStatus,
} from './task.js'
import { validateArchiveArgs, archiveTaskRecord } from './archive.js'
import { buildBoard, invalidateArchiveBucket, clearArchiveCache } from './board.js'
import { createArtifactUpdateTool } from './artifact.js'
import {
  applyReadonlyPolicy,
  applyReadonlySections,
  appendReadonlyInstruction,
} from './readonly.js'
import {
  evaluateDocConfig,
  readDocConfigSnapshot,
  resolveSpecIndexInstruction,
  appendSpecInstruction,
  saveProjectDocConfig,
} from './spec.js'

/**
 * Extract the plain text from a message's content blocks (or a plain string)
 * so escape-hatch matching sees the user's actual words.
 * @param {unknown} message the last message of the turn.
 * @returns {string}
 */
function extractMessageText(message) {
  if (!message) return ''
  const content = message.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((b) => (b && typeof b.text === 'string' ? b.text : ''))
      .join('\n')
      .trim()
  }
  return ''
}

/**
 * Read an absolute-path UTF-8 text file that may not exist.
 * @param {import('@deepseek-ai/dsh-fs').FileSystem} fs ctx.fs.
 * @param {string} absPath absolute file path.
 * @returns {Promise<string | undefined>}
 */
async function readOptionalText(fs, absPath) {
  try {
    const target = await fs.resolve(absPath)
    const info = await fs.stat(target)
    if (!info) return undefined
    return await fs.readText(target)
  } catch {
    return undefined
  }
}

/**
 * Resolve the Trellis phase + breadcrumb for a project root.
 * @param {import('@deepseek-ai/dsh-fs').FileSystem} fs
 * @param {string} root normalized project root.
 * @param {boolean} inline codex-inline dispatch flag.
 * @param {string | undefined} [sessionId] live session id; when present the
 *   active task resolves through THAT session's own pointer file first
 *   (explicit bind/unbind state), falling back to the canonical-preferring
 *   project-wide pick for legacy sessions without a pointer file.
 */
async function resolveProjectState(fs, root, inline = false, sessionId = undefined) {
  const p = trellisPaths(root)

  // 1. Deterministic runtime session pick: the exact `dsh-session.json` wins
  //    when it carries a current_task; otherwise the lexically-first file that
  //    does. No mtime anywhere — FsInfo exposes none (see lib/state.js).
  //    With a session id, that session's own pointer file is authoritative
  //    when present (activeTaskForSession), so parallel sessions can each bind
  //    their own task without clobbering one another.
  let activeTask = null
  let skipState = false
  try {
    const dirTarget = await fs.resolve(p.runtimeDir)
    const entries = await fs.listDir(dirTarget)
    const parsed = []
    for (const entry of entries) {
      if (!entry.name || !entry.name.endsWith('.json')) continue
      try {
        const text = await fs.readText(entry.target)
        const { taskDir, skipped } = activeTaskFromSession(JSON.parse(text))
        parsed.push({ name: entry.name, taskDir: taskDir || null, skipped: skipped === true })
        if (entry.name === `${sessionFileBasename(sessionId)}.json`) {
          skipState = skipped === true
        }
      } catch {
        parsed.push({ name: entry.name, taskDir: null, skipped: false })
      }
    }
    const picked = activeTaskForSession(parsed, sessionId ? sessionFileBasename(sessionId) + '.json' : undefined)
    if (picked) activeTask = picked
  } catch {
    /* no runtime dir */
  }
  let workType = null
  let task = null
  if (activeTask) {
    const norm = activeTask.replace(/\\/g, '/')
    const base = norm.startsWith('.trellis')
      ? root + '/' + norm.replace(/^\.?\//, '')
      : norm
    const taskJson = base.endsWith('/task.json') ? base : base + '/task.json'
    const taskText = await readOptionalText(fs, taskJson)
    if (taskText) {
      try {
        const parsed = JSON.parse(taskText)
        workType = parsed && parsed.work && typeof parsed.work.type === 'string' ? parsed.work.type : null
        task = parsed
      } catch {
        /* ignore malformed task.json */
      }
    }
  }

  // 3. Phase + breadcrumb text (project workflow.md → bundled fallback).
  //    Phase is stage-aware (phaseForTask): a refactor task at scan/design or
  //    an issue at report/analyze stays in the planning (read-only) phase even
  //    if task.status drifted to in_progress, per work-types.md's mapping.
  const phase = phaseForTask(task, inline)
  const workflow = await readOptionalText(fs, p.workflow)
  const crumb = composeBreadcrumb(phase, { workflow, sourceProject: root })

  // 4. Strict slug check: the task dir must follow `<work-type>-<mm-dd>-<name>`
  //    (see skills/_templates/work-types.md). On failure the warning is
  //    appended to the breadcrumb text so the model sees it every turn.
  let slug = null
  let slugCheck = null
  if (activeTask) {
    slug = activeTask.replace(/\\/g, '/').split('/').filter(Boolean).pop() || null
    slugCheck = slug ? validateSlug(slug, workType) : null
  }
  let text = crumb.text
  if (slugCheck && !slugCheck.valid) {
    text +=
      `\n\n⚠️ Trellis task slug 不合规：当前任务目录为 \`.trellis/tasks/${slug}/\`。` +
      `${slugCheck.reason}；建议 slug 改为 \`${slugCheck.expected}\`。`
  }
  return { phase, activeTask, slug, slugCheck, text, source: crumb.source, task, skipState }
}

/**
 * Read a JSON request body with a size cap. Resolves with the parsed value
 * (or null for an empty body); rejects with an Error carrying `statusCode`
 * for oversized / invalid JSON.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} limit max body bytes.
 * @returns {Promise<any | null>}
 */
function readJsonBody(req, limit = 16384) {
  return new Promise((resolve, reject) => {
    let settled = false
    const done = (fn, value) => {
      if (!settled) {
        settled = true
        fn(value)
      }
    }
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > limit) {
        done(reject, Object.assign(new Error('body too large'), { statusCode: 400 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text) {
        done(resolve, null)
        return
      }
      try {
        done(resolve, JSON.parse(text))
      } catch {
        done(reject, Object.assign(new Error('invalid json'), { statusCode: 400 }))
      }
    })
    req.on('error', (err) => done(reject, err))
  })
}

/**
 * Write a JSON response. Errors returned by the task-state route never carry
 * paths or underlying error details — only stable status words.
 * @param {import('node:http').ServerResponse} res
 * @param {number} status HTTP status code.
 * @param {object} payload JSON-safe body.
 */
function respondJson(res, status, payload) {
  const text = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(text)
}

/**
 * How long a rendered spec index may be reused. `system-prompt/assemble` fires
 * per model REQUEST, not per session turn, so resolving configured docs every
 * time would put a directory walk on a hot path that previously touched no fs
 * at all. A few seconds of staleness is invisible (specs change at commit
 * granularity) and keeps the steady-state cost at zero fs calls.
 */
const SPEC_INDEX_TTL_MS = 5000

/** Rendered spec index per project root: root -> { text, at }. */
const specIndexCache = new Map()

/** Bound the cache so a long-lived process cannot accumulate project roots. */
const SPEC_INDEX_CACHE_CAP = 8

/**
 * Settings-level injection budget, in the KB vocabulary the settings form and
 * `.trellis/doc.json` speak. `lib/spec.js` owns the precedence and clamping; the
 * host only forwards the configured defaults.
 * @param {object} effective unwrapped effective config.
 * @returns {{ fileKB: unknown, totalKB: unknown }}
 */
function specBudgetOf(effective) {
  return {
    fileKB: effective ? effective.docFileBudgetKB : undefined,
    totalKB: effective ? effective.docTotalBudgetKB : undefined,
  }
}

/**
 * Resolve the rendered `trellis:spec-index` body for a project root, memoized
 * for {@link SPEC_INDEX_TTL_MS}. Returns null when the project carries no specs
 * (including every failure mode — see lib/spec.js) so the caller injects
 * nothing at all.
 *
 * The budget is part of the cache key: changing a setting must not keep serving
 * the text rendered under the old budget for the rest of the TTL.
 * @param {import('@deepseek-ai/dsh-fs').FileSystem} fs ctx.fs.
 * @param {string} root normalized project root.
 * @param {AbortSignal | undefined} signal request-scoped cancellation.
 * @param {{ fileKB?: unknown, totalKB?: unknown }} [settingsBudget] settings-level KB budget.
 * @returns {Promise<string | null>}
 */
async function resolveSpecIndex(fs, root, signal, settingsBudget) {
  const budget = settingsBudget && typeof settingsBudget === 'object' ? settingsBudget : {}
  const key = specIndexCacheKey(root, budget)
  const now = Date.now()
  const hit = specIndexCache.get(key)
  if (hit && now - hit.at < SPEC_INDEX_TTL_MS) return hit.text

  const text = await resolveSpecIndexInstruction(fs, root, {
    signal,
    configPath: trellisPaths(root).docConfig,
    budget,
  })

  lruSet(specIndexCache, key, { text, at: now }, SPEC_INDEX_CACHE_CAP)
  return text
}

/**
 * Cache key for one (project root, budget) pair. The NUL separator keeps roots
 * that contain the separator characters from colliding.
 * @param {string} root normalized project root.
 * @param {{ fileKB?: unknown, totalKB?: unknown }} budget settings-level budget.
 * @returns {string}
 */
function specIndexCacheKey(root, budget) {
  return `${root}\u0000${String(budget ? budget.fileKB : '')}:${String(budget ? budget.totalKB : '')}`
}

/**
 * Drop every cached spec-index body for a project root, across all budgets.
 * Used after a `doc.json` save so the next assembly reads what was just written.
 * @param {string} root normalized project root.
 */
function invalidateSpecIndex(root) {
  const prefix = `${root}\u0000`
  for (const key of [...specIndexCache.keys()]) {
    if (key.startsWith(prefix)) specIndexCache.delete(key)
  }
}

/**
 * Insert-or-bump an entry in a Map, evicting the oldest key past `cap` (LRU).
 * @param {Map<string, unknown>} map
 * @param {string} key
 * @param {unknown} value
 * @param {number} cap
 */
function lruSet(map, key, value, cap) {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  if (map.size > cap) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
}

/** The Cordis plugin. */
export default {
  name: NAME,
  inject: ['fs', 'skills', 'tools', 'agents'],
  // The schema MUST be declared as `Config` (capital): cordis exposes a plugin's
  // schema at `runtime.Config`, which is exactly what dsh-settings' describe()
  // reads (`entry.fiber.runtime.Config`). With a lowercase `config` the entry is
  // never listed, so its Plugins-page form silently disappears.
  Config: SCHEMA,
  apply(ctx, config) {
    // --- effective config: Web Settings form layered over entry config ---
    const effectiveConfig = registerTrellisSettings(ctx, config)

    // --- bundled skills: registered on ctx.skills, never copied to workspace --
    // Registration is synchronous by contract and belongs in apply(); the
    // harness reads SKILL.md bodies from the package's own `skills/` folder.
    registerBundledSkillProvider(ctx)

    const summaries = new Map()
    const CACHE_LIMIT = 128
    // A process-local mutation epoch fences asynchronous summary reads. One
    // bounded cache + one token avoids retaining per-session version maps.
    // Reads do not advance it, so concurrent refreshes cannot starve each other.
    let summaryEpoch = Symbol()
    const cacheSummary = (sessionId, value) => {
      lruSet(summaries, sessionId, value, CACHE_LIMIT)
    }
    const invalidateSummary = (sessionId) => {
      summaryEpoch = Symbol()
      summaries.delete(sessionId)
    }
    const refreshSessionSummary = async (root, sessionId, inline) => {
      for (;;) {
        const epoch = summaryEpoch
        const st = await resolveProjectState(ctx.fs, root, inline, sessionId)
        const value = taskSummaryOf(st.task, { matched: true, phase: st.phase })
        if (epoch === summaryEpoch) {
          cacheSummary(sessionId, value)
          return value
        }
        // A mutation completed while IO was pending. Resolve again rather
        // than publishing the old snapshot (also safe across cache eviction).
      }
    }

    // --- diagnostic tool ---------------------------------------------------
    const stateTool = defineTool({
      name: 'trellis_state',
      description:
        'Report the Trellis workflow phase for a project. Reads the project .trellis runtime (active task, status) and workflow.md, like the per-turn breadcrumb. Also validates the active task slug follows `<work-type>-<mm-dd>-<name>` (e.g. feat-01-15-<short-name>).',
      // defineTool expects a ParameterSchemaSpec: an implicit-open property map.
      parameters: {
        cwd: { type: 'string', description: 'Optional absolute project dir. Defaults to the calling session cwd.' },
        inline: { type: 'boolean', description: 'Assume codex-inline dispatch mode. Default false.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            project: { type: 'string' },
            phase: { type: 'string' },
            activeTask: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            breadcrumbSource: { type: 'string' },
            matched: { type: 'boolean' },
            slug: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            slugValid: { oneOf: [{ type: 'boolean' }, { type: 'null' }] },
            slugExpected: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            slugReason: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          },
        },
        render(args, value) {
          return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
        },
      },
      async execute(args, exec) {
        const cwd = normalizePath(
          args.cwd || (exec.agent && exec.agent.session && exec.agent.session.header.cwd),
        )
        const root = matchAllowlist(cwd, effectiveConfig.get().allowlist)
        if (!root) {
          return { project: '', phase: 'no_task', activeTask: null, breadcrumbSource: 'outside-allowlist', matched: false, slug: null, slugValid: null, slugExpected: null, slugReason: null }
        }
        const st = await resolveProjectState(
          ctx.fs,
          root,
          args.inline === true,
          exec.agent && exec.agent.session && typeof exec.agent.session.id === 'string'
            ? exec.agent.session.id
            : undefined,
        )
        return {
          project: root,
          phase: st.phase,
          activeTask: st.activeTask,
          breadcrumbSource: st.source,
          matched: true,
          slug: st.slug,
          slugValid: st.slugCheck ? st.slugCheck.valid : null,
          slugExpected: st.slugCheck ? st.slugCheck.expected : null,
          slugReason: st.slugCheck ? st.slugCheck.reason : null,
        }
      },
    })
    const disposeTool = ctx.tools.register(stateTool)
    ctx.effect(() => disposeTool)

    // --- task creation tool ------------------------------------------------
    // `trellis_task_create`: create a task AND synchronously bind the runtime
    // session pointer(s) to it, so the breadcrumb / phase / Web chip see the
    // new task immediately without the model hand-writing .runtime session
    // files (the failure mode this tool fixes). Writes go through ctx.fs with
    // the per-call sandbox policy, mirroring the harness's own editor tools.
    const createTool = defineTool({
      name: 'trellis_task_create',
      description:
        'Create a Trellis task in the current project and synchronously bind this session to it: writes `.trellis/tasks/<slug>/task.json` (status=planning), seeds the bundled artifact templates for the work type, initializes `.trellis/templates/` on first use, and updates `.trellis/.runtime/sessions/` `current_task` so the breadcrumb/phase/Web chip resolve the new task immediately. Slug must follow `<work-type>-<mm-dd>-<name>` (e.g. feat-08-15-billing-export); when omitted it is derived from workType + today + name/title. Ask for user consent before creating.',
      parameters: {
        title: { type: 'string', description: 'Task title (required).' },
        workType: { type: 'string', description: 'feat | issue | refactor (required).' },
        slug: { type: 'string', description: 'Optional explicit task slug `<work-type>-<mm-dd>-<name>`; defaults to workType + today + name/title.' },
        name: { type: 'string', description: 'Optional short name used when deriving the slug (defaults to title).' },
        mode: { type: 'string', description: 'quick | standard (default standard).' },
        status: { type: 'string', description: 'planning (default) | in_progress | completed.' },
        stage: { type: 'string', description: 'Optional initial work.stage; defaults to the track head (feat→prd, issue→report, refactor→scan).' },
        parentSlug: { oneOf: [{ type: 'string' }, { type: 'null' }], description: 'Optional parent task slug this task belongs to (single-parent pointer). Omit or pass null for an independent task; illegal values (. / .. / off-charset) are rejected.' },
        description: { type: 'string', description: 'Optional task description.' },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              spec: { type: 'string' },
              acceptance: { type: 'array', items: { type: 'string' } },
              status: { type: 'string' },
              verification: { type: 'string' },
              verify: { type: 'boolean' },
              verified: { type: 'boolean' },
              verifiedBy: { type: 'string' },
              verificationNotes: { type: 'string' },
              blockedReason: { type: 'string' },
            },
          },
          description: 'Optional initial execution steps: each step needs id, title and at least one measurable acceptance criterion.',
        },
        cwd: { type: 'string', description: 'Optional absolute project dir. Defaults to the calling session cwd.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean' },
            error: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            project: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            slug: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            taskDir: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            title: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            status: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            workType: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            stage: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            phase: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            sessionFiles: { oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }] },
            seeded: { oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }] },
            initialized: { oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }] },
          },
        },
        render(args, value) {
          return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
        },
      },
      async execute(args, exec) {
        const cwd = normalizePath(
          args.cwd || (exec.agent && exec.agent.session && exec.agent.session.header.cwd),
        )
        const root = matchAllowlist(cwd, effectiveConfig.get().allowlist)
        if (!root) {
          return { ok: false, error: '项目不在 allowlist 内；请先在 Web 设置或配置里把项目根加入 trellis-workflow.allowlist', project: null, slug: null, taskDir: null, title: null, status: null, workType: null, stage: null, phase: null, sessionFiles: null, seeded: null, initialized: null }
        }

        const validated = validateCreateArgs(args)
        if (!validated.ok) {
          return { ok: false, error: validated.error, project: root, slug: null, taskDir: null, title: null, status: null, workType: null, stage: null, phase: null, sessionFiles: null, seeded: null, initialized: null }
        }

        // Per-call sandbox policy, like the harness editor tools (a sandboxing
        // fs needs the session policy so writes fence against the right root).
        const policy = ctx.fs.sandboxMode === void 0 ? void 0 : ctx.get('sandboxPolicy')
        if (ctx.fs.sandboxMode !== void 0 && policy === void 0) {
          throw new Error('trellis_task_create: the mounted filesystem confines but ctx.sandboxPolicy is missing')
        }
        const sandboxPolicy = policy
          ? policy.resolve({ ...(exec.agent === void 0 ? {} : { session: exec.agent.session }) })
          : void 0
        const sessionId =
          exec.agent && exec.agent.session && typeof exec.agent.session.id === 'string'
            ? exec.agent.session.id
            : void 0

        try {
          const result = await createTaskRecord(ctx.fs, root, validated.args, { signal: exec.signal, sessionId }, sandboxPolicy)
          if (!result.ok) {
            return { ok: false, error: result.error, project: root, slug: null, taskDir: null, title: null, status: null, workType: null, stage: null, phase: null, sessionFiles: null, seeded: null, initialized: null }
          }
          // A newer explicit bind may have completed while creation was
          // awaiting IO. Publish the actual binding, not the creation target.
          if (sessionId) {
            invalidateSummary(sessionId)
            await refreshSessionSummary(root, sessionId, effectiveConfig.get().inline === true)
          }
          return {
            ok: true,
            error: null,
            project: root,
            slug: result.slug,
            taskDir: result.taskDir,
            title: result.taskJson.title,
            status: result.taskJson.status,
            workType: result.taskJson.work.type,
            stage: result.taskJson.work.stage,
            phase: phaseForTask(result.taskJson, effectiveConfig.get().inline === true),
            sessionFiles: result.sessionFiles,
            seeded: result.seeded,
            initialized: result.initialized,
          }
        } catch (error) {
          // Map sandbox denials to the model-facing marker (like the harness
          // editor tools) so the escalation flow stays recognizable.
          if (error && error.code === 'FS_SANDBOX_DENIED') {
            const mode = sandboxPolicy && sandboxPolicy.mode !== void 0 ? sandboxPolicy.mode : 'unknown'
            throw new Error(`[sandbox: file access denied under ${mode} mode]`)
          }
          throw error
        }
      },
    })
    const disposeCreateTool = ctx.tools.register(createTool)
    ctx.effect(() => disposeCreateTool)

    // --- task bind / unbind tools -------------------------------------------
    // `trellis_task_bind` / `trellis_task_unbind`: the model-facing halves of the
    // session↔task pointer the Web chip has always exposed through the bind
    // route. Before this pair, a fresh session could only CREATE a task (and
    // `trellis_task_create` refuses an existing slug) or ask the user to click
    // the chip; an already-bound session had no way back to `no_task`, which
    // also blocked the "unbind → trellis_task_skip" path. Writes reuse
    // bindTaskPointer / unbindTaskPointer so the route and the tools cannot
    // drift apart.
    const bindTool = defineTool({
      name: 'trellis_task_bind',
      description:
        'Bind THIS session to an existing Trellis task (switch the session\'s active task without creating anything): validates the slug, requires `.trellis/tasks/<slug>/task.json` to exist, refuses completed tasks, then rewrites the session\'s runtime pointer and refreshes the breadcrumb/phase/Web chip. Binding changes which task `trellis_artifact_update` targets by default, so confirm with the user before switching an active session to a different task.',
      parameters: {
        slug: { type: 'string', description: 'Task slug to bind: the `.trellis/tasks/<slug>` directory name (e.g. feat-11-03-doc-body-injection).' },
        cwd: { type: 'string', description: 'Optional absolute project dir. Defaults to the calling session cwd.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean' },
            error: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            project: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            slug: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            taskDir: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            title: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            status: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            workType: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            stage: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            phase: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            sessionFile: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          },
        },
        render(args, value) {
          return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
        },
      },
      async execute(args, exec) {
        const cwd = normalizePath(
          args.cwd || (exec.agent && exec.agent.session && exec.agent.session.header.cwd),
        )
        const root = matchAllowlist(cwd, effectiveConfig.get().allowlist)
        const empty = {
          ok: false,
          error: null,
          project: null,
          slug: null,
          taskDir: null,
          title: null,
          status: null,
          workType: null,
          stage: null,
          phase: null,
          sessionFile: null,
        }
        if (!root) {
          return {
            ...empty,
            error: '项目不在 allowlist 内；请先在 Web 设置或配置里把项目根加入 trellis-workflow.allowlist',
          }
        }
        // Per-call sandbox policy, like the harness editor tools.
        const policy = ctx.fs.sandboxMode === void 0 ? void 0 : ctx.get('sandboxPolicy')
        if (ctx.fs.sandboxMode !== void 0 && policy === void 0) {
          throw new Error('trellis_task_bind: the mounted filesystem confines but ctx.sandboxPolicy is missing')
        }
        const sandboxPolicy = policy
          ? policy.resolve({ ...(exec.agent === void 0 ? {} : { session: exec.agent.session }) })
          : void 0
        const sessionId =
          exec.agent && exec.agent.session && typeof exec.agent.session.id === 'string'
            ? exec.agent.session.id
            : void 0
        const safeSlug = typeof args.slug === 'string' ? args.slug.trim() : ''

        try {
          const result = await bindSessionToExistingTask(ctx.fs, root, sessionId, safeSlug, {
            signal: exec.signal,
            sandboxPolicy,
          })
          if (!result.ok) {
            return { ...empty, project: root, error: result.error }
          }
          const inline = effectiveConfig.get().inline === true
          // Refresh the summary from the ACTUAL pointer (a newer bind may have
          // landed while this one awaited IO); `slug` below still reports this
          // request's target.
          if (sessionId) {
            invalidateSummary(sessionId)
            await refreshSessionSummary(root, sessionId, inline)
          }
          const taskJson = result.taskJson
          const work = taskJson.work && typeof taskJson.work === 'object' ? taskJson.work : {}
          return {
            ok: true,
            error: null,
            project: root,
            slug: safeSlug,
            taskDir: `.trellis/tasks/${safeSlug}`,
            title: typeof taskJson.title === 'string' ? taskJson.title : null,
            status: typeof taskJson.status === 'string' ? taskJson.status : null,
            workType: typeof work.type === 'string' ? work.type : null,
            stage: typeof work.stage === 'string' ? work.stage : null,
            phase: phaseForTask(taskJson, inline),
            sessionFile: result.sessionFile,
          }
        } catch (error) {
          // Map sandbox denials to the model-facing marker, like the harness
          // editor tools, so the escalation flow stays recognizable.
          if (error && error.code === 'FS_SANDBOX_DENIED') {
            const mode = sandboxPolicy && sandboxPolicy.mode !== void 0 ? sandboxPolicy.mode : 'unknown'
            throw new Error(`[sandbox: file access denied under ${mode} mode]`)
          }
          throw error
        }
      },
    })
    const disposeBindTool = ctx.tools.register(bindTool)
    ctx.effect(() => disposeBindTool)

    const unbindTool = defineTool({
      name: 'trellis_task_unbind',
      description:
        'Unbind THIS session from its active Trellis task: writes `current_task: null` to the session\'s own runtime pointer (platform fields are preserved) and refreshes the breadcrumb/phase/Web chip. Use it to return to the no-task state — for example before `trellis_task_skip`, which is rejected while a task is bound. It never modifies the task itself.',
      parameters: {
        cwd: { type: 'string', description: 'Optional absolute project dir. Defaults to the calling session cwd.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean' },
            error: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            project: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            sessionFile: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            currentTask: { type: 'null' },
          },
        },
        render(args, value) {
          return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
        },
      },
      async execute(args, exec) {
        const cwd = normalizePath(
          args.cwd || (exec.agent && exec.agent.session && exec.agent.session.header.cwd),
        )
        const root = matchAllowlist(cwd, effectiveConfig.get().allowlist)
        const empty = { ok: false, error: null, project: null, sessionFile: null, currentTask: null }
        if (!root) {
          return {
            ...empty,
            error: '项目不在 allowlist 内；请先在 Web 设置或配置里把项目根加入 trellis-workflow.allowlist',
          }
        }
        const policy = ctx.fs.sandboxMode === void 0 ? void 0 : ctx.get('sandboxPolicy')
        if (ctx.fs.sandboxMode !== void 0 && policy === void 0) {
          throw new Error('trellis_task_unbind: the mounted filesystem confines but ctx.sandboxPolicy is missing')
        }
        const sandboxPolicy = policy
          ? policy.resolve({ ...(exec.agent === void 0 ? {} : { session: exec.agent.session }) })
          : void 0
        const sessionId =
          exec.agent && exec.agent.session && typeof exec.agent.session.id === 'string'
            ? exec.agent.session.id
            : void 0

        try {
          const sessionFile = await unbindTaskPointer(ctx.fs, root, sessionId, {
            signal: exec.signal,
            sandboxPolicy,
          })
          if (sessionId) {
            invalidateSummary(sessionId)
            await refreshSessionSummary(root, sessionId, effectiveConfig.get().inline === true)
          }
          return { ok: true, error: null, project: root, sessionFile, currentTask: null }
        } catch (error) {
          if (error && error.code === 'FS_SANDBOX_DENIED') {
            const mode = sandboxPolicy && sandboxPolicy.mode !== void 0 ? sandboxPolicy.mode : 'unknown'
            throw new Error(`[sandbox: file access denied under ${mode} mode]`)
          }
          throw error
        }
      },
    })
    const disposeUnbindTool = ctx.tools.register(unbindTool)
    ctx.effect(() => disposeUnbindTool)

    // --- task skip tool ------------------------------------------------------
    // `trellis_task_skip`: authorize THIS session to write without going
    // through the task workflow (the `no_task` read-only fallback's escape
    // hatch). Writes `skipped: true` on the session's own pointer file and
    // clears `current_task`, moving the session from undecided → authorized.
    // One-way: after skipping, the only way back onto the task track is
    // `trellis_task_create`. Ask for user consent BEFORE calling.
    const skipTool = defineTool({
      name: 'trellis_task_skip',
      description:
        'Authorize this session to work without a Trellis task (skip the task workflow for this conversation): writes `skipped: true` to this session\'s runtime pointer and clears any task binding, so the read-only undecided tool surface unlocks to full write access. Only valid while the session has NO active task; if the session is bound to a task, this is rejected. One-way: after skipping, create a task via `trellis_task_create` to re-enter the task track. ASK FOR USER CONSENT before calling — skipping waives planning-phase write protection for this session.',
      parameters: {
        cwd: { type: 'string', description: 'Optional absolute project dir. Defaults to the calling session cwd.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean' },
            error: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            project: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            sessionFile: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            skipped: { type: 'boolean' },
          },
        },
        render(args, value) {
          return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
        },
      },
      async execute(args, exec) {
        const cwd = normalizePath(
          args.cwd || (exec.agent && exec.agent.session && exec.agent.session.header.cwd),
        )
        const root = matchAllowlist(cwd, effectiveConfig.get().allowlist)
        if (!root) {
          return { ok: false, error: '项目不在 allowlist 内；请先在 Web 设置或配置里把项目根加入 trellis-workflow.allowlist', project: null, sessionFile: null, skipped: false }
        }
        const sessionId =
          exec.agent && exec.agent.session && typeof exec.agent.session.id === 'string'
            ? exec.agent.session.id
            : void 0
        const policy = ctx.fs.sandboxMode === void 0 ? void 0 : ctx.get('sandboxPolicy')
        if (ctx.fs.sandboxMode !== void 0 && policy === void 0) {
          throw new Error('trellis_task_skip: the mounted filesystem confines but ctx.sandboxPolicy is missing')
        }
        const sandboxPolicy = policy
          ? policy.resolve({ ...(exec.agent === void 0 ? {} : { session: exec.agent.session }) })
          : void 0
        try {
          const result = await skipTaskPointer(ctx.fs, root, sessionId, {
            signal: exec.signal,
            sandboxPolicy,
          })
          if (!result.ok) {
            return { ok: false, error: result.error, project: root, sessionFile: null, skipped: false }
          }
          // Resolve the actual pointer in case a newer bind followed this
          // skip write. The skip flag affects authorization, not display phase.
          if (sessionId) {
            invalidateSummary(sessionId)
            await refreshSessionSummary(root, sessionId, effectiveConfig.get().inline === true)
          }
          return { ok: true, error: null, project: root, sessionFile: result.sessionFile, skipped: true }
        } catch (error) {
          if (error && error.code === 'FS_SANDBOX_DENIED') {
            const mode = sandboxPolicy && sandboxPolicy.mode !== void 0 ? sandboxPolicy.mode : 'unknown'
            throw new Error(`[sandbox: file access denied under ${mode} mode]`)
          }
          throw error
        }
      },
    })
    const disposeSkipTool = ctx.tools.register(skipTool)
    ctx.effect(() => disposeSkipTool)

    // --- task update tool ----------------------------------------------------
    // `trellis_task_update`: update an existing task's status, stage, mode,
    // title, or description, validate against work type tracks, and refresh
    // the Web UI chip cache immediately.
    const updateTool = defineTool({
      name: 'trellis_task_update',
      description:
        'Update an existing Trellis task in the current project (status, stage, mode, title, description) and synchronously refresh the Web chip cache. If slug is omitted, updates the active task bound to this session. Updating a task never changes the session binding; an explicit slug selects only the update target. Stage transitions are validated against the task workType track (feat: prd->design->impl->review->check; issue: report->analyze->fix->fix-note; refactor: scan->design->apply->done).',
      parameters: {
        slug: { type: 'string', description: 'Optional explicit task slug `<work-type>-<mm-dd>-<name>`. Defaults to the active task bound to this session.' },
        status: { type: 'string', description: 'Optional new status: planning | in_progress | completed.' },
        stage: { type: 'string', description: 'Optional new work.stage (validated against the task workType track).' },
        mode: { type: 'string', description: 'Optional execution mode: quick | standard.' },
        title: { type: 'string', description: 'Optional new task title.' },
        parentSlug: { oneOf: [{ type: 'string' }, { type: 'null' }], description: 'Optional parent task slug to set. Pass null to clear (make the task independent). Rejects . / .. / empty / off-charset values.' },
        description: { type: 'string', description: 'Optional new task description (empty string removes it).' },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              spec: { type: 'string' },
              acceptance: { type: 'array', items: { type: 'string' } },
              status: { type: 'string' },
              verification: { type: 'string' },
              verify: { type: 'boolean' },
              verified: { type: 'boolean' },
              verifiedBy: { type: 'string' },
              verificationNotes: { type: 'string' },
              blockedReason: { type: 'string' },
            },
          },
          description: 'Optional full replacement of the execution steps list.',
        },
        step: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', description: 'Step id to update (required).' },
            status: { type: 'string', description: 'pending | in_progress | verifying | blocked | completed.' },
            verification: { type: 'string', description: 'none | ai | human.' },
            verified: { type: 'boolean', description: 'Mark the step verification as passed (true) when verify/verification is required.' },
            verifiedBy: { type: 'string', description: 'ai | human.' },
            verificationNotes: { type: 'string', description: 'Verification evidence (test cases / logs) or human review notes.' },
            blockedReason: { type: 'string', description: 'Reason if step is marked as blocked.' },
          },
          description: 'Optional incremental update to a single step. A step with verification/verify cannot reach completed until verified: true is recorded via a prior call.',
        },
        modified_files: { type: 'array', items: { type: 'string' }, description: 'Optional list of files actually modified/committed for this task. When provided, the Git cleanliness check is scoped to these files: uncommitted changes OUTSIDE the list no longer block completion — they are allowed with a warning. Files listed must themselves be clean and committed. Omit it to keep the global strict check (working tree must be fully clean). It is a one-shot, call-time credential used only for this call\'s Git check — it is NOT persisted into `task.json` and does not alter task metadata; pass it again on each completing/archiving call that needs scoped relaxation.' },
        cwd: { type: 'string', description: 'Optional absolute project dir. Defaults to the calling session cwd.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean' },
            error: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            project: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            slug: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            taskDir: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            title: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            status: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            workType: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            stage: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            phase: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            boundSessionFile: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            gitCheck: {
              oneOf: [
                { type: 'null' },
                {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    scoped: { type: 'boolean' },
                    warning: { oneOf: [{ type: 'string' }, { type: 'null' }] },
                  },
                },
              ],
            },
          },
        },
        render(args, value) {
          return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
        },
      },
      async execute(args, exec) {
        const cwd = normalizePath(
          args.cwd || (exec.agent && exec.agent.session && exec.agent.session.header.cwd),
        )
        const root = matchAllowlist(cwd, effectiveConfig.get().allowlist)
        if (!root) {
          return { ok: false, error: '项目不在 allowlist 内；请先在 Web 设置或配置里把项目根加入 trellis-workflow.allowlist', project: null, slug: null, taskDir: null, title: null, status: null, workType: null, stage: null, phase: null, boundSessionFile: null, gitCheck: null }
        }

        const validated = validateUpdateArgs(args)
        if (!validated.ok) {
          return { ok: false, error: validated.error, project: root, slug: null, taskDir: null, title: null, status: null, workType: null, stage: null, phase: null, boundSessionFile: null }
        }

        const policy = ctx.fs.sandboxMode === void 0 ? void 0 : ctx.get('sandboxPolicy')
        if (ctx.fs.sandboxMode !== void 0 && policy === void 0) {
          throw new Error('trellis_task_update: the mounted filesystem confines but ctx.sandboxPolicy is missing')
        }
        const sandboxPolicy = policy
          ? policy.resolve({ ...(exec.agent === void 0 ? {} : { session: exec.agent.session }) })
          : void 0
        const sessionId =
          exec.agent && exec.agent.session && typeof exec.agent.session.id === 'string'
            ? exec.agent.session.id
            : void 0

        try {
          const result = await updateTaskRecord(ctx.fs, root, validated.args, { signal: exec.signal, sessionId }, sandboxPolicy)
          if (!result.ok) {
            return { ok: false, error: result.error, project: root, slug: validated.args.slug || null, taskDir: null, title: null, status: null, workType: null, stage: null, phase: null, boundSessionFile: null }
          }
          // D5/D6: the only write side-effect allowed for the parent-child
          // feature — cascade the child's new status up to its parent after
          // the child write succeeded. Best-effort: a failed/skipped cascade
          // never rolls back or fails the child update that already landed.
          try {
            await cascadeParentStatus(ctx.fs, root, result.slug, {
              signal: exec.signal,
              sandboxPolicy,
            })
          } catch {
            /* cascade is best-effort; the child task.json is already written */
          }
          // The updated task need not be the active one. Invalidate old reads
          // and refresh from the actual session pointer, never the update target.
          if (sessionId) {
            invalidateSummary(sessionId)
            await refreshSessionSummary(root, sessionId, effectiveConfig.get().inline === true)
          }
          return {
            ok: true,
            error: null,
            project: root,
            slug: result.slug,
            taskDir: result.taskDir,
            title: result.taskJson.title || null,
            status: result.taskJson.status || null,
            workType: (result.taskJson.work && result.taskJson.work.type) || null,
            stage: (result.taskJson.work && result.taskJson.work.stage) || null,
            phase: phaseForTask(result.taskJson, effectiveConfig.get().inline === true),
            boundSessionFile: result.boundSessionFile || null,
            gitCheck: result.gitCheck || null,
          }
        } catch (error) {
          if (error && error.code === 'FS_SANDBOX_DENIED') {
            const mode = sandboxPolicy && sandboxPolicy.mode !== void 0 ? sandboxPolicy.mode : 'unknown'
            throw new Error(`[sandbox: file access denied under ${mode} mode]`)
          }
          throw error
        }
      },
    })
    const disposeUpdateTool = ctx.tools.register(updateTool)
    ctx.effect(() => disposeUpdateTool)

    // --- Web UI task-phase chip: read-only cache route + refresh tool -------
    // Mounted via ctx.inject (sub-fiber) so a profile without webServer /
    // sessions (e.g. headless) leaves the breadcrumb, skills and trellis_state
    // on the main fiber untouched — see design.md risk section.
    const TASK_STATE_PATH = `${API_PREFIX}/task-state`
    const BOARD_PATH = `${API_PREFIX}/board`
    const BIND_PATH = `${API_PREFIX}/bind`
    const DOC_CONFIG_PATH = `${API_PREFIX}/doc-config`

    // In-memory per-session snapshot of the last announced active step
    // (key: `${stepId}:${status}:${verified}`) — powers the breadcrumb
    // step-prompt dedup so an unchanged step degrades to a one-line reminder
    // instead of re-flooding the context. Pure memory, zero disk IO.
    const stepInjectedCache = new Map()

    // In-memory per-session snapshot of the last announced stage practices
    // (key: `${workType}:${stage}:${isBlocked}`) — powers the practices prompt dedup.
    const practicesInjectedCache = new Map()

    // --- task archive tool --------------------------------------------------
    // `trellis_task_archive` is the archive half of `trellis_task_create`:
    // one call moves a completed task dir into `.trellis/tasks/archive/
    // <yyyy-mm>/` (month key = slug month + current year, the SAME helper the
    // board reader uses) and unbinds every session that had it bound. The
    // directory move itself is a documented node:fs exception (dsh-fs has no
    // move/delete primitive — see lib/archive.js); it is fail-closed on the
    // session's sandbox policy and every other write stays on ctx.fs.
    const archiveTool = defineTool({
      name: 'trellis_task_archive',
      description:
        'Archive a completed Trellis task in the current project: moves `.trellis/tasks/<slug>` to `.trellis/tasks/archive/<yyyy-mm>/<slug>` (month key = the slug\'s `mm` + the current year, shared with the kanban board reader so writing and reading always agree; legacy slugs without an `mm-dd` segment go to the `other` bucket), and unbinds every session that had the task bound (archived tasks are read-only). The task must exist and have `status=completed`. Ask for user consent before archiving.',
      parameters: {
        slug: { type: 'string', description: 'Task slug `<work-type>-<mm-dd>-<name>` to archive (must be completed).' },
        modified_files: { type: 'array', items: { type: 'string' }, description: 'Optional list of files actually modified/committed for this task. When provided, the Git cleanliness check is scoped to these files: uncommitted changes OUTSIDE the list no longer block completion — they are allowed with a warning. Files listed must themselves be clean and committed. Omit it to keep the global strict check (working tree must be fully clean). It is a one-shot, call-time credential used only for this call\'s Git check — it is NOT persisted into `task.json` and does not alter task metadata; pass it again on each completing/archiving call that needs scoped relaxation.' },
        cwd: { type: 'string', description: 'Optional absolute project dir. Defaults to the calling session cwd.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean' },
            error: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            project: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            slug: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            taskDir: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            month: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            bucket: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            archivedAt: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            unbound: { oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }] },
            gitCheck: {
              oneOf: [
                { type: 'null' },
                {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    scoped: { type: 'boolean' },
                    warning: { oneOf: [{ type: 'string' }, { type: 'null' }] },
                  },
                },
              ],
            },
          },
        },
        render(args, value) {
          return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
        },
      },
      async execute(args, exec) {
        const cwd = normalizePath(
          args.cwd || (exec.agent && exec.agent.session && exec.agent.session.header.cwd),
        )
        const root = matchAllowlist(cwd, effectiveConfig.get().allowlist)
        if (!root) {
          return { ok: false, error: '项目不在 allowlist 内；请先在 Web 设置或配置里把项目根加入 trellis-workflow.allowlist', project: null, slug: null, taskDir: null, month: null, bucket: null, archivedAt: null, unbound: null, gitCheck: null }
        }

        const validated = validateArchiveArgs(args)
        if (!validated.ok) {
          return { ok: false, error: validated.error, project: root, slug: null, taskDir: null, month: null, bucket: null, archivedAt: null, unbound: null, gitCheck: null }
        }

        // Per-call sandbox policy, identical to the create tool; the archive
        // move is node:fs so the policy fence lives in lib/archive.js.
        const policy = ctx.fs.sandboxMode === void 0 ? void 0 : ctx.get('sandboxPolicy')
        if (ctx.fs.sandboxMode !== void 0 && policy === void 0) {
          throw new Error('trellis_task_archive: the mounted filesystem confines but ctx.sandboxPolicy is missing')
        }
        const sandboxPolicy = policy
          ? policy.resolve({ ...(exec.agent === void 0 ? {} : { session: exec.agent.session }) })
          : void 0
        const sessionId =
          exec.agent && exec.agent.session && typeof exec.agent.session.id === 'string'
            ? exec.agent.session.id
            : void 0

        try {
          const result = await archiveTaskRecord(ctx.fs, root, validated.args, { signal: exec.signal }, sandboxPolicy)
          if (!result.ok) {
            return { ok: false, error: result.error, project: root, slug: validated.args.slug, taskDir: null, month: null, bucket: null, archivedAt: null, unbound: null, gitCheck: null }
          }
          // The archived task is read-only and may no longer be bound — drop
          // the session's cached chip summary and repopulate it from the actual
          // session pointer (archiving unbinds it). This is the same
          // invalidate-then-refresh contract as create/update/skip/bind, so the
          // next browser fetch is a warm cache hit of the post-archive state
          // rather than a cold re-scan. Then drop the bucket's archive cache.
          if (sessionId) {
            invalidateSummary(sessionId)
            await refreshSessionSummary(root, sessionId, effectiveConfig.get().inline === true)
          }
          if (result.bucket) invalidateArchiveBucket(root, result.bucket)
          return {
            ok: true,
            error: null,
            project: root,
            slug: result.slug,
            taskDir: result.taskDir,
            month: result.month,
            bucket: result.bucket,
            archivedAt: result.archivedAt,
            unbound: result.unbound,
            gitCheck: result.gitCheck || null,
          }
        } catch (error) {
          // Map sandbox denials to the model-facing marker (like the harness
          // editor tools) so the escalation flow stays recognizable.
          if (error && error.code === 'FS_SANDBOX_DENIED') {
            const mode = sandboxPolicy && sandboxPolicy.mode !== void 0 ? sandboxPolicy.mode : 'unknown'
            throw new Error(`[sandbox: file access denied under ${mode} mode]`)
          }
          throw error
        }
      },
    })
    const disposeArchiveTool = ctx.tools.register(archiveTool)
    ctx.effect(() => disposeArchiveTool)

    // --- trellis_artifact_update: sandboxed artifact write channel ----------
    const artifactTool = createArtifactUpdateTool({ ctx, effectiveConfig })
    const disposeArtifactTool = ctx.tools.register(artifactTool)
    ctx.effect(() => disposeArtifactTool)

    ctx.inject(['webServer', 'sessions'], (web) => {
      /**
       * Resolve the current project summary for a session. The cwd comes from
       * the session header (trusted source) — never from the request or the
       * model. Writes no files; guarded refresh publishes the current summary.
       * @param {string} sessionId live session id.
       * @param {boolean} [inline] codex-inline dispatch flag.
       * @returns {Promise<object>} path-free summary.
       */
      const refreshSummary = async (sessionId, inline = false) => {
        const session = web.sessions.get(sessionId)
        const cwd = normalizePath(session && session.header ? session.header.cwd : undefined)
        const root = matchAllowlist(cwd, effectiveConfig.get().allowlist)
        if (!root) {
          const value = { kind: 'no-match', phase: 'no_task' }
          cacheSummary(sessionId, value)
          return value
        }
        return refreshSessionSummary(root, sessionId, inline)
      }

      // Same-origin read-only route: cached hits avoid IO; a miss resolves the
      // current session state once (with mutation fencing). Never writes files.
      const disposeRoute = web.webServer.register({
        kind: 'prefix',
        path: API_PREFIX,
        handler: async (req, res) => {
          try {
            // Trust fence first (design contract), then method + shape checks.
            if (!isTrustedApiRequest(req.headers)) {
              respondJson(res, 403, { ok: false, error: 'forbidden' })
              return
            }
            if (req.method !== 'POST') {
              respondJson(res, 405, { ok: false, error: 'method not allowed' })
              return
            }
            let pathname = '/'
            try {
              pathname = new URL(req.url || '/', 'http://localhost').pathname
            } catch {
              /* fall through with '/' */
            }
            if (
              pathname !== TASK_STATE_PATH &&
              pathname !== BOARD_PATH &&
              pathname !== BIND_PATH &&
              pathname !== DOC_CONFIG_PATH
            ) {
              respondJson(res, 404, { ok: false, error: 'not found' })
              return
            }
            let body = null
            try {
              body = await readJsonBody(req)
            } catch {
              respondJson(res, 400, { ok: false, error: 'bad request' })
              return
            }

            if (pathname === TASK_STATE_PATH) {
              const sessionId = body && typeof body.sessionId === 'string' ? body.sessionId : ''
              const live = sessionId ? web.sessions.get(sessionId) : undefined
              let value
              if (live && sessionId) {
                const cached = summaries.get(sessionId)
                // Cache hit serves without touching the filesystem. A miss
                // (fresh process, or a session that has not run a turn yet)
                // resolves once on demand and caches, so the chip never sits
                // in the dead 'no-summary' state after a restart.
                value = cached || await refreshSummary(sessionId, effectiveConfig.get().inline === true)
              } else {
                value = { kind: 'no-summary', phase: 'no_task' }
              }
              respondJson(res, 200, { ok: true, value })
              return
            }

            if (pathname === BOARD_PATH) {
              const sessionId = body && typeof body.sessionId === 'string' ? body.sessionId : ''
              const live = sessionId ? web.sessions.get(sessionId) : undefined
              if (!live) {
                respondJson(res, 200, { ok: true, value: { kind: 'no-summary', phase: 'no_task' } })
                return
              }
              const cwd = normalizePath(live.header ? live.header.cwd : undefined)
              const root = matchAllowlist(cwd, effectiveConfig.get().allowlist)
              if (!root) {
                respondJson(res, 200, { ok: true, value: { kind: 'no-match', phase: 'no_task' } })
                return
              }
              const board = await buildBoard(web.fs, root, sessionId, effectiveConfig.get().inline === true)
              respondJson(res, 200, { ok: true, value: board })
              return
            }

            // DOC_CONFIG_PATH: the project-level `.trellis/doc.json` editor.
            // `read` returns the on-disk snapshot; `preview` validates a draft
            // and plans its injection without writing; `save` validates and
            // then replaces the file. The project root always comes from the
            // live session header cwd (trusted) — never from the request body.
            if (pathname === DOC_CONFIG_PATH) {
              const sessionId = body && typeof body.sessionId === 'string' ? body.sessionId : ''
              const live = sessionId ? web.sessions.get(sessionId) : undefined
              if (!live) {
                respondJson(res, 404, { ok: false, error: 'session not found' })
                return
              }
              const cwd = normalizePath(live.header ? live.header.cwd : undefined)
              const root = matchAllowlist(cwd, effectiveConfig.get().allowlist)
              if (!root) {
                respondJson(res, 403, { ok: false, error: 'forbidden' })
                return
              }
              const action = body && typeof body.action === 'string' ? body.action : 'read'
              // Settings-level budget (KB). `lib/spec.js` layers the project's
              // own `doc.json` override on top and owns clamping.
              const budgetKB = specBudgetOf(effectiveConfig.get())
              if (action === 'read') {
                const snapshot = await readDocConfigSnapshot(web.fs, root, { budget: budgetKB })
                respondJson(res, 200, { ok: true, value: snapshot })
                return
              }
              if (action !== 'preview' && action !== 'save') {
                respondJson(res, 400, { ok: false, error: 'bad request' })
                return
              }
              // Strict shape: a non-string root is a client bug, not "no root".
              if (body && body.root !== undefined && body.root !== null && typeof body.root !== 'string') {
                respondJson(res, 400, { ok: false, error: 'bad request' })
                return
              }
              // Same strictness for the budget draft: an object (string fields,
              // "" = inherit) or absent/null. Anything else is a client bug.
              const rawBudgets = body ? body.budgets : undefined
              if (
                rawBudgets !== undefined &&
                rawBudgets !== null &&
                (typeof rawBudgets !== 'object' || Array.isArray(rawBudgets))
              ) {
                respondJson(res, 400, { ok: false, error: 'bad request' })
                return
              }
              const draft = {
                root: body && typeof body.root === 'string' ? body.root : null,
                files: body && Array.isArray(body.files) ? body.files : null,
                budgets: rawBudgets === undefined ? null : rawBudgets,
              }
              if (action === 'preview') {
                const result = await evaluateDocConfig(web.fs, root, draft, { budget: budgetKB })
                respondJson(res, result.ok ? 200 : 400, result)
                return
              }
              let sandboxPolicy
              try {
                const policy = web.fs.sandboxMode === void 0 ? void 0 : web.get('sandboxPolicy')
                sandboxPolicy = policy ? policy.resolve({ session: live }) : void 0
              } catch {
                sandboxPolicy = void 0
              }
              try {
                const result = await saveProjectDocConfig(web.fs, root, draft, { sandboxPolicy, budget: budgetKB })
                if (!result.ok) {
                  respondJson(res, 400, result)
                  return
                }
                // The rendered spec index is memoized per (project root, budget);
                // drop every variant so the very next assembly reads the config
                // we just wrote.
                invalidateSpecIndex(root)
                respondJson(res, 200, result)
              } catch (error) {
                if (error && error.code === 'FS_SANDBOX_DENIED') {
                  respondJson(res, 403, { ok: false, error: 'sandbox denied' })
                  return
                }
                respondJson(res, 500, { ok: false, error: 'write failed' })
              }
              return
            }

            // BIND_PATH: explicit activate (taskSlug) / deactivate (null) for
            // THIS session only. The project root comes from the live session
            // header cwd (trusted) — never from the request; the task slug is
            // format-checked and existence-checked against that root.
            // Deliberate divergence (design M1): the UI route only checks
            // existence, while trellis_task_bind also refuses completed tasks.
            // Keep the two in sync if this route ever gains status validation.
            const sessionId = body && typeof body.sessionId === 'string' ? body.sessionId : ''
            const live = sessionId ? web.sessions.get(sessionId) : undefined
            if (!live) {
              respondJson(res, 404, { ok: false, error: 'session not found' })
              return
            }
            const cwd = normalizePath(live.header ? live.header.cwd : undefined)
            const root = matchAllowlist(cwd, effectiveConfig.get().allowlist)
            if (!root) {
              respondJson(res, 403, { ok: false, error: 'forbidden' })
              return
            }
            const taskSlug = body && typeof body.taskSlug === 'string' ? body.taskSlug.trim() : null
            if (taskSlug !== null && !/^[A-Za-z0-9._-]{1,120}$/.test(taskSlug)) {
              respondJson(res, 400, { ok: false, error: 'bad task slug' })
              return
            }
            let sandboxPolicy
            try {
              const policy = web.fs.sandboxMode === void 0 ? void 0 : web.get('sandboxPolicy')
              sandboxPolicy = policy ? policy.resolve({ session: live }) : void 0
            } catch {
              sandboxPolicy = void 0
            }
            try {
              if (taskSlug !== null) {
                const taskJsonTarget = await web.fs.resolve(path.join(root, '.trellis', 'tasks', taskSlug, 'task.json'))
                const info = await web.fs.stat(taskJsonTarget)
                if (!info) {
                  respondJson(res, 404, { ok: false, error: 'task not found' })
                  return
                }
                await bindTaskPointer(web.fs, root, sessionId, `.trellis/tasks/${taskSlug}`, { sandboxPolicy })
              } else {
                await unbindTaskPointer(web.fs, root, sessionId, { sandboxPolicy })
              }
            } catch (error) {
              if (error && error.code === 'FS_SANDBOX_DENIED') {
                respondJson(res, 403, { ok: false, error: 'sandbox denied' })
                return
              }
              respondJson(res, 500, { ok: false, error: 'write failed' })
              return
            }
            // Fence any refresh that captured the previous binding.
            invalidateSummary(sessionId)
            const summary = await refreshSummary(sessionId, effectiveConfig.get().inline === true)
            respondJson(res, 200, { ok: true, value: { bound: taskSlug, summary } })
          } catch {
            respondJson(res, 500, { ok: false, error: 'internal error' })
          }
        },
      })
      web.effect(() => disposeRoute)

      web.on('session/disposed', (session) => {
        if (session && typeof session.id === 'string') {
          invalidateSummary(session.id)
          stepInjectedCache.delete(session.id)
          practicesInjectedCache.delete(session.id)
        }
      })

      // Model-facing refresh trigger: empty parameters; the session and cwd
      // come from exec.agent (trusted host context), never from the model.
      const disposeUiTool = web.tools.register(
        defineTool({
          name: 'trellis_ui_update',
          description:
            'Refresh the Web UI Trellis task-phase chip cache for the current session. No parameters. Call after a Trellis stage switch, task creation, or check completion so the session-header chip shows the new phase; returns the refreshed summary.',
          parameters: {},
          output: {
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: {
                kind: { type: 'string' },
                title: { oneOf: [{ type: 'string' }, { type: 'null' }] },
                status: { oneOf: [{ type: 'string' }, { type: 'null' }] },
                stage: { oneOf: [{ type: 'string' }, { type: 'null' }] },
                phase: { type: 'string' },
                workType: { oneOf: [{ type: 'string' }, { type: 'null' }] },
              },
            },
            render(args, value) {
              return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
            },
          },
          async execute(args, exec) {
            const sessionId =
              exec.agent && exec.agent.session && typeof exec.agent.session.id === 'string'
                ? exec.agent.session.id
                : undefined
            if (!sessionId) return { kind: 'no-summary', phase: 'no_task' }
            const summary = await refreshSummary(sessionId, effectiveConfig.get().inline === true)
            return summary
          },
        }),
      )
      web.effect(() => disposeUiTool)
    })

    // --- Read-only planning + project-spec index ---------------------------
    // Two independent concerns share one assembly pass:
    //
    //  A) READ-ONLY ENFORCEMENT (gated by enforceReadonlyPlanning). When the
    //     session cwd matches the allowlist, TRIM the tool surface by
    //     AUTHORIZATION state (lib/readonly.js) using DENYLIST semantics — only
    //     the specified tools are removed:
    //       undecided (no task, not skipped) → trim write/edit + task-write trellis tools
    //       planning (task in planning)       → trim write/edit + create/skip/archive trellis tools
    //       authorized (approved / skipped)   → full tool surface, no trimming
    //     Every other tool — including tools registered by other plugins
    //     (web_search, generate_image, subagent, skill, ...) — is preserved.
    //     For undecided/planning an explicit read-only instruction section is
    //     APPENDED (appendReadonlyInstruction), so the model sees its read-only
    //     state in the prompt text, not just a pruned tool surface.
    //
    //  B) PROJECT-SPEC INJECTION (own switch: injectSpecIndex; NOT gated by the
    //     readonly one — the rules are domain knowledge, not a write guard).
    //     With `.trellis/doc.json`, inject the configured `files` as BODIES,
    //     clamped by the effective budget — plugin settings (docFileBudgetKB /
    //     docTotalBudgetKB) overridable per project by `doc.json` `budgets`,
    //     hard-capped in lib/spec.js — with explicit truncation markers; without
    //     it, preserve the legacy `.trellis/spec` index scan (paths + read-first
    //     constraint only). Invalid explicit config emits a fixed diagnostic and
    //     never falls back. No files/config → no section, so assembly stays
    //     byte-identical.
    ctx.on('system-prompt/assemble', async (assembly, context, next) => {
      const assembled = await next()
      const effective = effectiveConfig.get()

      // AssembleContext carries no `agent` (0.1.7): the assembling agent is the
      // process-local initiator, so resolve the session cwd from it.
      const agent = (ctx.agents && typeof ctx.agents.currentInitiator === 'function' && ctx.agents.currentInitiator()) || undefined
      const cwd = normalizePath(agent && agent.session && agent.session.header ? agent.session.header.cwd : undefined)
      const root = matchAllowlist(cwd, effective.allowlist)
      if (!root) return assembled

      const sessionId = agent && agent.session && typeof agent.session.id === 'string' ? agent.session.id : undefined

      let tools = null
      let sections = null

      if (effective.enforceReadonlyPlanning) {
        const st = await resolveProjectState(ctx.fs, root, effective.inline === true, sessionId)
        tools = applyReadonlyPolicy(assembled.tools, st.phase, st.skipState)
        sections = appendReadonlyInstruction(
          applyReadonlySections(assembled.sections, st.phase, st.skipState) ?? assembled.sections,
          st.phase,
          st.skipState,
        )
      }

      if (effective.injectSpecIndex !== false) {
        sections =
          appendSpecInstruction(
            sections ?? assembled.sections,
            await resolveSpecIndex(ctx.fs, root, context && context.signal, specBudgetOf(effective)),
          ) ?? sections
      }

      if (tools || sections) {
        return {
          ...assembled,
          ...(tools ? { tools } : {}),
          ...(sections ? { sections } : {}),
        }
      }
      return assembled
    })

    // --- per-turn breadcrumb injection -------------------------------------
    ctx.on('agent/pre-step', async ({ agent, messages, step, signal }, next) => {
      const decision = await next()
      if (decision.kind === 'reject') return decision

      const cwd = normalizePath(agent && agent.session && agent.session.header ? agent.session.header.cwd : undefined)
      const root = matchAllowlist(cwd, effectiveConfig.get().allowlist)
      if (!root) return decision

      const effective = effectiveConfig.get()
      if (effective.injectStep !== undefined && step !== effective.injectStep) return decision

      const lastUser = extractMessageText(messages[messages.length - 1])
      if (shouldSkip(lastUser, effective.skipKeywords)) return decision

      signal?.throwIfAborted()

      const inline = effective.inline === true

      // --- legacy project-copy cleanup (once per affected project root) ------
      // Skills are built-in now (registered on ctx.skills in apply()); older
      // plugin versions copied them into .agents/skills/. Remove those stale
      // copies so they cannot shadow the bundled provider. Never throws into
      // the turn: a cleanup blocked by policy only warns and is retried later.
      let migrationNote = ''
      try {
        const policy = ctx.fs.sandboxMode === void 0 ? void 0 : ctx.get('sandboxPolicy')
        const sandboxPolicy = policy
          ? policy.resolve({ ...(agent === void 0 ? {} : { session: agent.session }) })
          : void 0
        const migrated = await migrateProjectSkillCopies(ctx.fs, root, { sandboxPolicy })
        if (migrated && migrated.pruned && migrated.pruned.length > 0) {
          migrationNote =
            `\n\n（已清理旧版本复制到项目 .agents/skills/ 的 trellis 技能副本，改由插件内置提供：` +
            `${migrated.pruned.length} 项）`
        }
      } catch (error) {
        console.warn(`[${NAME}] skill-copy migration failed for ${root}:`, error && error.message)
      }

      const epoch = summaryEpoch
      const st = await resolveProjectState(
        ctx.fs,
        root,
        inline,
        agent && agent.session && typeof agent.session.id === 'string' ? agent.session.id : undefined,
      )
      if (migrationNote) st.text += migrationNote

      // Keep the Web UI chip cache fresh without model discipline: every turn
      // in a matched project already resolves state for the breadcrumb, so
      // mirror it into the session cache. The chip picks it up on its next
      // fetch (mount / session switch / focus return / manual click); the
      // trellis_ui_update tool still covers same-turn immediate refresh.
      if (epoch === summaryEpoch && agent && agent.session && typeof agent.session.id === 'string') {
        cacheSummary(agent.session.id, taskSummaryOf(st.task, { matched: true, phase: st.phase }))
      }

      // --- active step injection (in_progress tasks with steps) --------------
      // Inject the single active step's acceptance criteria into the breadcrumb.
      // Dedup via an in-memory per-session snapshot key: when the same step in
      // the same state was already announced, degrade to a one-line reminder
      // instead of re-flooding the context window. No disk IO here.
      let stepInfo = null
      let stepPromptOverride = undefined

      if (
        st.task &&
        Array.isArray(st.task.steps) &&
        st.task.steps.length > 0 &&
        (st.phase === 'in_progress' || st.phase === 'in_progress-inline')
      ) {
        stepInfo = findActiveStep(st.task.steps)
        if (stepInfo) {
          const sid = agent && agent.session && typeof agent.session.id === 'string' ? agent.session.id : '_anon'
          const snapshotKey = `${stepInfo.step.id}:${stepInfo.step.status}:${stepInfo.step.verified ? 'v' : 'u'}`
          if (stepInjectedCache.get(sid) === snapshotKey) {
            // Same step, same state — already announced; keep it to one line.
            stepPromptOverride = formatStepReminder(stepInfo.step)
          } else {
            stepInjectedCache.set(sid, snapshotKey)
            stepPromptOverride = formatStepPrompt(stepInfo)
          }
        }
      }

      // --- stage engineering practices injection ---------------------------
      let practicesPrompt = undefined
      if (st.task && st.task.work) {
        const workType = typeof st.task.work.type === 'string' ? st.task.work.type : null
        const stage = typeof st.task.work.stage === 'string' ? st.task.work.stage : null
        const isBlocked = Boolean(stepInfo && stepInfo.step && stepInfo.step.status === 'blocked')
        const practices = getStagePractices(workType, stage, { isBlocked })
        if (practices.length > 0) {
          const sid = agent && agent.session && typeof agent.session.id === 'string' ? agent.session.id : '_anon'
          const practicesKey = `${workType}:${stage}:${isBlocked ? 'b' : 'nb'}`
          if (practicesInjectedCache.get(sid) === practicesKey) {
            practicesPrompt = formatPracticesPrompt(practices, true)
          } else {
            practicesInjectedCache.set(sid, practicesKey)
            practicesPrompt = formatPracticesPrompt(practices, false)
          }
        }
      }

      const desired = buildBreadcrumbMessage(
        {
          sourceKind: SOURCE_KIND,
          text: st.text,
          source: st.source,
          projectRoot: root,
          activeTask: st.activeTask,
          phase: st.phase,
          stepInfo,
          stepPromptOverride,
          practicesPrompt,
        },
        createUserMessage,
      )

      // Dedupe: a breadcrumb (or any of this plugin's injected context) already
      // present this turn — skip rather than stack copies.
      if (decision.messages.some((message) => message.source && message.source.kind === SOURCE_KIND)) {
        return decision
      }

      const lastClaimedIndex = decision.messages.findLastIndex((message) => messages.includes(message))
      return {
        kind: 'enter',
        messages: decision.messages.toSpliced(lastClaimedIndex + 1, 0, desired),
      }
    })

    console.log(`[${NAME}] mounted; allowlist=`, JSON.stringify(effectiveConfig.get().allowlist))
  },
}
