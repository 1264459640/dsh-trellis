/**
 * Task creation for the trellis workflow trigger (`trellis_task_create`).
 *
 * The model-facing create-task tool's write half: builds the task.json content
 * from the plugin's own conventions (`work-types.md` + `lib/state.js` tracks),
 * seeds the bundled artifact templates into the task dir, initializes the
 * project-level `.trellis/templates/` on first use, and — the piece most
 * hand-rolled task creation forgets — synchronously writes the runtime session
 * pointer(s) with `current_task`, so the per-turn breadcrumb, phase resolution
 * and Web chip see the new task immediately.
 *
 * Pure helpers here are unit-testable; every IO goes through the caller's
 * `ctx.fs` so sandbox / observation policy applies to each write.
 */

import fs from 'node:fs'
import path from 'node:path'
import { skillsRoot } from './skills.js'
import { checkGitCleanliness } from './git.js'
import {
  todayMmDd,
  validateSlug,
  fallbackStage,
  stageOnTrack,
  stagePhase,
  TRACKS,
  SLUG_CHARSET,
  activeTaskFromSession,
  activeTaskForSession,
} from './state.js'

/** The three work types the plugin routes (see skills/_templates/work-types.md). */
export const WORK_TYPES = ['feat', 'issue', 'refactor']

/** Statuses a fresh task may start in (planning is the workflow default). */
export const TASK_STATUSES = ['planning', 'in_progress', 'completed']

/** Valid statuses for granular task steps. */
export const STEP_STATUSES = ['pending', 'in_progress', 'verifying', 'blocked', 'completed']

/** Verification modes for a task step (ai = automated/model-run, human = manual approval gate). */
export const STEP_VERIFICATION_TYPES = ['none', 'ai', 'human']

/**
 * Validate an array of step definitions.
 * @param {unknown} steps
 * @returns {{ ok: true, steps: Array<object> } | { ok: false, error: string }}
 */
export function validateSteps(steps) {
  if (!Array.isArray(steps)) {
    return { ok: false, error: 'steps 必须是数组' }
  }
  const normalized = []
  const ids = new Set()
  for (let i = 0; i < steps.length; i++) {
    const item = steps[i]
    if (!item || typeof item !== 'object') {
      return { ok: false, error: `steps[${i}] 必须是对象` }
    }
    const id = item.id !== undefined && item.id !== null ? String(item.id).trim() : ''
    if (!id) {
      return { ok: false, error: `steps[${i}].id 不能为空` }
    }
    if (ids.has(id)) {
      return { ok: false, error: `steps 存在重复的 id: "${id}"` }
    }
    ids.add(id)

    const title = typeof item.title === 'string' ? item.title.trim() : ''
    if (!title) {
      return { ok: false, error: `steps[${i}].title 不能为空` }
    }
    const status = item.status ? String(item.status).trim() : 'pending'
    if (!STEP_STATUSES.includes(status)) {
      return { ok: false, error: `steps[${i}].status 必须是 ${STEP_STATUSES.join(' | ')} 之一（当前：${status}）` }
    }
    const step = {
      id,
      title,
      status,
    }
    if (item.spec && typeof item.spec === 'string' && item.spec.trim()) {
      step.spec = item.spec.trim()
    }
    if (Array.isArray(item.acceptance)) {
      const acceptance = item.acceptance.filter((a) => typeof a === 'string' && a.trim()).map((a) => a.trim())
      if (acceptance.length > 0) step.acceptance = acceptance
    }
    if (typeof item.verification === 'string') {
      const verification = item.verification.trim()
      if (!STEP_VERIFICATION_TYPES.includes(verification)) {
        return { ok: false, error: `steps[${i}].verification 必须是 ${STEP_VERIFICATION_TYPES.join(' | ')} 之一（当前：${verification}）` }
      }
      step.verification = verification
    }
    if (typeof item.verify === 'boolean') {
      step.verify = item.verify
    }
    if (typeof item.verified === 'boolean') {
      step.verified = item.verified
    }
    if (item.verifiedBy === 'ai' || item.verifiedBy === 'human') {
      step.verifiedBy = item.verifiedBy
    }
    if (item.verificationNotes && typeof item.verificationNotes === 'string' && item.verificationNotes.trim()) {
      step.verificationNotes = item.verificationNotes.trim()
    }
    if (item.blockedReason && typeof item.blockedReason === 'string' && item.blockedReason.trim()) {
      step.blockedReason = item.blockedReason.trim()
    }
    normalized.push(step)
  }
  return { ok: true, steps: normalized }
}

/**
 * Validate a single step update payload.
 * @param {unknown} update
 * @returns {{ ok: true, update: object } | { ok: false, error: string }}
 */
export function validateStepUpdate(update) {
  if (!update || typeof update !== 'object') {
    return { ok: false, error: 'step 更新参数必须是对象' }
  }
  const id = update.id !== undefined && update.id !== null ? String(update.id).trim() : ''
  if (!id) {
    return { ok: false, error: 'step.id 不能为空' }
  }
  const out = { id }
  if (update.status !== undefined) {
    const status = String(update.status).trim()
    if (!STEP_STATUSES.includes(status)) {
      return { ok: false, error: `step.status 必须是 ${STEP_STATUSES.join(' | ')} 之一（当前：${status}）` }
    }
    out.status = status
  }
  if (update.verification !== undefined) {
    const verification = String(update.verification).trim()
    if (!STEP_VERIFICATION_TYPES.includes(verification)) {
      return { ok: false, error: `step.verification 必须是 ${STEP_VERIFICATION_TYPES.join(' | ')} 之一（当前：${verification}）` }
    }
    out.verification = verification
  }
  if (typeof update.verified === 'boolean') {
    out.verified = update.verified
  }
  if (update.verifiedBy === 'ai' || update.verifiedBy === 'human') {
    out.verifiedBy = update.verifiedBy
  }
  if (update.verificationNotes !== undefined && typeof update.verificationNotes === 'string') {
    out.verificationNotes = update.verificationNotes.trim()
  }
  if (update.blockedReason !== undefined && typeof update.blockedReason === 'string') {
    out.blockedReason = update.blockedReason.trim()
  }
  if (
    out.status === undefined &&
    out.verification === undefined &&
    out.verified === undefined &&
    out.verifiedBy === undefined &&
    out.verificationNotes === undefined &&
    out.blockedReason === undefined
  ) {
    return { ok: false, error: 'step 更新必须至少包含 status、verification、verified、verifiedBy、verificationNotes 或 blockedReason 之一' }
  }
  return { ok: true, update: out }
}

/**
 * Apply a validated step update onto an existing step list.
 *
 * Two-phase commit is enforced: a step with a verification requirement can only
 * be marked `completed` when `verified === true` is ALREADY present in the
 * persisted state (recorded by a prior update call), preventing self-
 * certification in a single call.
 *
 * Verification subject (`verification`):
 *  - 'ai'    — model-run automated verification (verify: true is a legacy alias
 *              for this); marking `verified: true` is the model's own record.
 *  - 'human' — manual approval gate: `verified: true` REQUIRES `verifiedBy:
 *              'human'` (the human explicitly confirmed in the conversation),
 *              otherwise the model cannot self-certify the step.
 *  - 'none'  — no verification requirement; may go straight to completed.
 *
 * Blocked linkage: a step moved to `blocked` must carry a `blockedReason`
 * (either in this update or already persisted).
 * @param {Array<object>} existingSteps
 * @param {object} update validated step update
 * @returns {{ ok: true, steps: Array<object>, updated: object } | { ok: false, error: string }}
 */
export function applyStepUpdate(existingSteps, update) {
  if (!Array.isArray(existingSteps)) {
    return { ok: false, error: '当前任务尚未定义任何 steps 步骤列表' }
  }
  const index = existingSteps.findIndex((s) => String(s.id) === String(update.id))
  if (index === -1) {
    return { ok: false, error: `未找到 ID 为 "${update.id}" 的步骤` }
  }

  const current = existingSteps[index]
  const next = { ...current }

  // Verification mode resolution: explicit `verification` wins over the legacy
  // `verify: true` alias (verify: true === verification: 'ai').
  const verification =
    update.verification !== undefined
      ? update.verification
      : current.verification !== undefined
        ? current.verification
        : current.verify === true
          ? 'ai'
          : 'none'

  if (update.verification !== undefined) {
    next.verification = update.verification
  }
  if (update.verified !== undefined) {
    if (update.verified === true && verification === 'human' && update.verifiedBy !== 'human') {
      return {
        ok: false,
        error: `[trellis/human_gate] 步骤 "${current.title}" (${current.id}) 声明了人工验收要求 (verification: human)，标记 verified: true 必须同时提供 verifiedBy: 'human'（用户在对话中的明确确认），禁止模型自证自签`,
      }
    }
    next.verified = update.verified === true
    if (update.verified === true) {
      next.verifiedBy = update.verifiedBy === 'human' ? 'human' : 'ai'
    }
  }
  if (update.verifiedBy !== undefined) {
    next.verifiedBy = update.verifiedBy
  }
  if (update.verificationNotes !== undefined) {
    next.verificationNotes = update.verificationNotes
  }
  if (update.blockedReason !== undefined) {
    next.blockedReason = update.blockedReason
  }

  if (update.status !== undefined) {
    if (update.status === 'completed') {
      if (verification === 'ai' && current.verified !== true) {
        return {
          ok: false,
          error: `[trellis/verification_gate] 步骤 "${current.title}" (${current.id}) 声明了自动化验证要求 (verification: ai)，请先单独调用 trellis_task_update 记录 verified: true 后再标记 completed`,
        }
      }
      if (verification === 'human' && (current.verified !== true || current.verifiedBy !== 'human')) {
        return {
          ok: false,
          error: `[trellis/human_gate] 步骤 "${current.title}" (${current.id}) 声明了人工验收要求 (verification: human)，在用户明确确认并持久化 verified: true + verifiedBy: 'human' 前禁止标记为 completed`,
        }
      }
    }
    if (update.status === 'blocked' && !next.blockedReason) {
      return {
        ok: false,
        error: `[trellis/steps_blocked] 步骤 "${current.title}" (${current.id}) 标记为 blocked 时必须提供 blockedReason 说明阻塞原因`,
      }
    }
    next.status = update.status
  }

  const updatedList = [...existingSteps]
  updatedList[index] = next
  return { ok: true, steps: updatedList, updated: next }
}

/**
 * Check whether all steps are cleanly completed and verified before closing a task.
 * @param {Array<object> | undefined} steps
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
export function checkStepsCompletion(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return { ok: true }
  const incomplete = []
  const unverified = []
  const blocked = []
  for (const st of steps) {
    if (st.status === 'blocked') {
      blocked.push(`${st.title || st.id}${st.blockedReason ? `（${st.blockedReason}）` : ''}`)
      continue
    }
    if (st.status !== 'completed') {
      incomplete.push(`${st.title || st.id} (${st.status || 'pending'})`)
    } else if (st.verify === true || st.verification === 'ai' || st.verification === 'human') {
      if (st.verified !== true) {
        unverified.push(`${st.title || st.id}`)
      } else if (st.verification === 'human' && st.verifiedBy !== 'human') {
        unverified.push(`${st.title || st.id}（人工验收未确认）`)
      }
    }
  }
  if (blocked.length > 0) {
    return { ok: false, error: `[trellis/steps_blocked] 以下步骤处于阻塞状态，禁止提前完结任务：${blocked.join('；')}` }
  }
  if (incomplete.length > 0) {
    return { ok: false, error: `[trellis/steps_incomplete] 仍有未完成的执行步骤：${incomplete.join('；')}，禁止提前完结任务` }
  }
  if (unverified.length > 0) {
    return { ok: false, error: `[trellis/steps_unverified] 以下步骤未通过质量验证：${unverified.join('；')}，禁止提前完结任务` }
  }
  return { ok: true }
}

/** Runtime session pointer file the deterministic picker prefers (lib/state.js activeTaskPointer). */
export const CANONICAL_SESSION_FILE = 'dsh-session.json'

/**
 * Slugify free text into a short-name fragment for slug derivation.
 * @param {string} value raw name / title.
 * @param {number} [max] max fragment length.
 * @returns {string} lowercase, hyphen-joined, filesystem-safe fragment.
 */
export function slugifyName(value, max = 32) {
  const out = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
  return out || 'task'
}

/**
 * Derive today's slug `<work-type>-<mm-dd>-<name>`.
 * @param {string} workType feat | issue | refactor.
 * @param {string} name short name (or title) to slugify.
 * @param {string} [today] today's mm-dd (injected for tests).
 * @returns {string} e.g. "feat-08-15-billing-export".
 */
export function deriveSlug(workType, name, today = todayMmDd()) {
  return `${workType}-${today}-${slugifyName(name)}`
}

/**
 * Build the task.json content following the plugin's extension convention
 * (native `status` + `work` block, see skills/_templates/work-types.md).
 * @param {object} args { title, workType, mode?, status?, stage?, description?, steps?, parentSlug? }.
 * @returns {object} serializable task.json body.
 */
export function buildTaskJson({ title, workType, mode = 'standard', status = 'planning', stage, description, steps, parentSlug }) {
  const task = {
    title: String(title || '').trim(),
    status,
    work: {
      type: workType,
      mode,
      stage: stage || fallbackStage(workType, status) || 'prd',
      execution_lane: mode,
    },
  }
  // Optional single-parent pointer. Absent/null is omitted entirely — absence
  // is equivalent to null on the read side (old tasks keep their original shape).
  if (parentSlug && typeof parentSlug === 'string' && parentSlug.trim()) {
    task.parentSlug = parentSlug.trim()
  }
  if (description && typeof description === 'string' && description.trim()) {
    task.description = description.trim()
  }
  if (Array.isArray(steps) && steps.length > 0) {
    task.steps = steps
  }
  return task
}

/**
 * Validate an optional parent-slug reference (the parent-child feature).
 *
 * This is a plain task-directory basename, NOT the strict
 * `<type>-<mm-dd>-<name>` convention: legacy slugs without a date segment stay
 * referenceable, while SLUG_CHARSET keeps the value filesystem-safe. `.` and
 * `..` are explicitly rejected because both are inside the charset. Absent
 * (`undefined`) and explicit clear (`null`) both normalize to `null`, so every
 * downstream payload stays lossless-JSON safe (no `undefined`).
 *
 * @param {unknown} value raw parentSlug from a tool argument / task.json.
 * @returns {{ ok: true, parentSlug: string | null } | { ok: false, error: string }}
 */
export function validateParentSlug(value) {
  if (value === undefined || value === null) return { ok: true, parentSlug: null }
  if (typeof value !== 'string') {
    return { ok: false, error: 'parentSlug 必须是字符串或 null' }
  }
  const slug = value.trim()
  if (!slug) {
    return { ok: false, error: 'parentSlug 不能为空字符串' }
  }
  if (slug === '.' || slug === '..') {
    return { ok: false, error: `非法 parentSlug：${slug}（不允许 . 或 ..）` }
  }
  if (!SLUG_CHARSET.test(slug)) {
    return { ok: false, error: `非法 parentSlug：${slug}（仅允许字母数字 . _ - 且 ≤120 字符）` }
  }
  return { ok: true, parentSlug: slug }
}

/**
 * List the bundled artifact template file names for a work type.
 * @param {string} workType feat | issue | refactor.
 * @returns {string[]} file names (never directories), empty when unknown type.
 */
export function artifactTemplateNames(workType) {
  const dir = path.join(skillsRoot, '_templates', workType)
  try {
    return fs.readdirSync(dir).filter((name) => {
      const full = path.join(dir, name)
      try {
        return fs.statSync(full).isFile()
      } catch {
        return false
      }
    })
  } catch {
    return []
  }
}

/**
 * Read a bundled artifact template's text.
 * @param {string} workType feat | issue | refactor.
 * @param {string} name template file name.
 * @returns {string} raw template content.
 */
export function readBundledTemplate(workType, name) {
  return fs.readFileSync(path.join(skillsRoot, '_templates', workType, name), 'utf8')
}

/**
 * Validate a task-creation request's shape: work type, status, stage, slug.
 * Pure decision — no IO. Returns either a normalized args object or an error.
 * @param {object} args the tool's raw arguments.
 * @returns {{ ok: true, args: object } | { ok: false, error: string }}
 */
export function validateCreateArgs(args) {
  const workType = typeof args.workType === 'string' ? args.workType.trim() : ''
  if (!WORK_TYPES.includes(workType)) {
    return { ok: false, error: `workType 必须是 ${WORK_TYPES.join(' | ')} 之一（当前：${workType || '（空）'}）` }
  }
  const status = typeof args.status === 'string' && args.status ? args.status : 'planning'
  if (!TASK_STATUSES.includes(status)) {
    return { ok: false, error: `status 必须是 ${TASK_STATUSES.join(' | ')} 之一（当前：${status}）` }
  }
  const mode = typeof args.mode === 'string' && args.mode ? args.mode : 'standard'
  if (!['quick', 'standard'].includes(mode)) {
    return { ok: false, error: `mode 必须是 quick | standard（当前：${mode}）` }
  }
  const title = typeof args.title === 'string' ? args.title.trim() : ''
  if (!title) {
    return { ok: false, error: 'title 不能为空' }
  }
  const stage = typeof args.stage === 'string' && args.stage ? args.stage : undefined
  if (stage && !stageOnTrack(workType, stage)) {
    const track = TRACKS[workType]
    const allowed = track ? track.stages.join(' | ') : ''
    return { ok: false, error: `stage 不在 ${workType} 轨道上（允许：${allowed}；当前：${stage}）` }
  }
  // status↔stage consistency (write-path hardening): a planning-typed stage
  // (feat prd/design; issue report/analyze; refactor scan/design)
  // is a read-only window and may never be created as in_progress — otherwise
  // the read-only guard would treat it as executing. See lib/state.js stagePhase.
  const effectiveStage = stage || fallbackStage(workType, status)
  if (status === 'in_progress' && stagePhase(workType, effectiveStage) === 'planning') {
    const track = TRACKS[workType]
    return {
      ok: false,
      error:
        `status=in_progress 与规划型阶段 "${effectiveStage}" 冲突：${workType} 的 ` +
        `${effectiveStage} 属规划期（只读，禁止写码）。请保持 status=planning 推进到设计批准，` +
        `或直接以写码阶段（如 ${track ? track.in_progress : '?'}）创建。`,
    }
  }
  const today = todayMmDd()
  const slug = typeof args.slug === 'string' && args.slug.trim() ? args.slug.trim() : undefined
  const resolvedSlug = slug || deriveSlug(workType, args.name || title, today)
  const check = validateSlug(resolvedSlug, workType, today)
  if (!check.valid) {
    return { ok: false, error: `slug 不合规：${check.reason}；建议 ${check.expected}` }
  }
  // Optional parent pointer: validate charset / reject empty + '.'/'..' so a
  // model-supplied value can never become a path traversal segment.
  let parentSlug = null
  const parentRes = validateParentSlug(args.parentSlug)
  if (!parentRes.ok) return parentRes
  parentSlug = parentRes.parentSlug
  let steps = undefined
  if (args.steps !== undefined) {
    const stepRes = validateSteps(args.steps)
    if (!stepRes.ok) return stepRes
    steps = stepRes.steps
  }
  return {
    ok: true,
    args: { ...args, workType, status, mode, title, stage, slug: resolvedSlug, parentSlug, steps },
  }
}

/**
 * Read an existing runtime session pointer file (or null) via ctx.fs.
 * @param {import('@deepseek-ai/dsh-fs').FileSystem} dshFs ctx.fs.
 * @param {string} absPath absolute pointer file path.
 * @returns {Promise<object | null>} parsed JSON, or null when absent/unreadable.
 */
export async function readPointerFile(dshFs, absPath) {
  try {
    const target = await dshFs.resolve(absPath)
    const info = await dshFs.stat(target)
    if (!info) return null
    const parsed = JSON.parse((await dshFs.readText(target)).replace(/^\uFEFF/, ''))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/**
 * Write one runtime session pointer file, preserving any existing fields
 * (platform, last_seen_at, current_run, …) and setting `current_task`.
 * `current_task` and `skipped` are mutually exclusive: writing a non-null
 * task clears any skip flag; writing skip (via skipTaskPointer) clears the
 * task pointer.
 * @param {import('@deepseek-ai/dsh-fs').FileSystem} dshFs ctx.fs.
 * @param {string} absPath pointer file path.
 * @param {string | null} currentTask the task dir reference (".trellis/tasks/<slug>") or null.
 * @param {object} [opts] { signal?, sandboxPolicy?, skipped? } — skipped=true also clears current_task.
 * @returns {Promise<void>}
 */
export async function writePointerFile(dshFs, absPath, currentTask, { signal, sandboxPolicy, skipped } = {}) {
  const existing = await readPointerFile(dshFs, absPath)
  let next = existing ? { ...existing } : {}
  if (skipped === true) {
    next.current_task = null
    next.skipped = true
  } else {
    next.current_task = currentTask
    if (currentTask) next.skipped = false
  }
  const target = await dshFs.resolve(absPath)
  await dshFs.writeText(target, JSON.stringify(next, null, 2), undefined, signal, sandboxPolicy)
}

/**
 * Mark a session as "skip the task workflow" (authorized to write without a
 * task). Writes `skipped: true` and clears `current_task` on the session's own
 * pointer file. Refuses when the session is bound to an active task.
 * @param {import('@deepseek-ai/dsh-fs').FileSystem} dshFs ctx.fs.
 * @param {string} root normalized project root.
 * @param {string | undefined} sessionId live session id.
 * @param {object} [opts] { signal?, sandboxPolicy? }.
 * @returns {Promise<{ ok: true, sessionFile: string, skipped: true } | { ok: false, error: string }>}
 */
export async function skipTaskPointer(dshFs, root, sessionId, opts = {}) {
  const runtimeDir = path.join(root, '.trellis', '.runtime', 'sessions')
  const name = `${sessionFileBasename(sessionId)}.json`
  const absPath = path.join(runtimeDir, name)
  const existing = await readPointerFile(dshFs, absPath)
  if (existing && typeof existing.current_task === 'string' && existing.current_task.length > 0) {
    return { ok: false, error: '当前会话已绑定活动任务，不能跳过任务；请先解除绑定或继续该任务' }
  }
  await writePointerFile(dshFs, absPath, null, { ...opts, skipped: true })
  return { ok: true, sessionFile: name, skipped: true }
}

/**
 * Clear a session's skip flag (returning it to the undecided/read-only state
 * without binding a task). Used by the unbind path when a skipped session is
 * re-bound to a task — writePointerFile already clears skipped when a task is
 * written, so this is a no-op safety export for the read path.
 * @param {import('@deepseek-ai/dsh-fs').FileSystem} dshFs ctx.fs.
 * @param {string} root normalized project root.
 * @param {string | undefined} sessionId live session id.
 * @param {object} [opts] { signal?, sandboxPolicy? }.
 * @returns {Promise<{ ok: true, sessionFile: string, skipped: false }>}
 */
export async function clearSkipPointer(dshFs, root, sessionId, opts = {}) {
  const runtimeDir = path.join(root, '.trellis', '.runtime', 'sessions')
  const name = `${sessionFileBasename(sessionId)}.json`
  const absPath = path.join(runtimeDir, name)
  const existing = await readPointerFile(dshFs, absPath)
  const next = existing ? { ...existing, current_task: null, skipped: false } : { current_task: null, skipped: false }
  const target = await dshFs.resolve(absPath)
  await dshFs.writeText(target, JSON.stringify(next, null, 2), undefined, opts.signal, opts.sandboxPolicy)
  return { ok: true, sessionFile: name, skipped: false }
}

/**
 * Sanitize a DSH session id into a filesystem-safe pointer file basename.
 * @param {string | undefined} sessionId live session id.
 * @returns {string} safe basename (without .json).
 */
export function sessionFileBasename(sessionId) {
  if (!sessionId) return 'dsh-session'
  const safe = String(sessionId).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '')
  return safe || 'dsh-session'
}

/**
 * Create a Trellis task end-to-end: task dir + task.json, seeded artifact
 * templates, project-level `.trellis/templates/` init (first use), and the
 * runtime session pointer(s) bound to the new task. All writes go through the
 * caller's `ctx.fs` (sandbox/observation policy applies per write).
 *
 * @param {import('@deepseek-ai/dsh-fs').FileSystem} dshFs ctx.fs.
 * @param {string} root normalized project root (allowlist-matched).
 * @param {object} args normalized create args (see validateCreateArgs).
 * @param {object} [exec] tool execution context { signal?, sessionId? }.
 * @param {object} [sandboxPolicy] per-call policy from ctx.sandboxPolicy.resolve(exec).
 * @returns {Promise<{ ok: true, slug: string, taskDir: string, taskJson: object, sessionFiles: string[], seeded: string[], initialized: string[] } | { ok: false, error: string }>}
 */
export async function createTaskRecord(dshFs, root, args, exec = {}, sandboxPolicy) {
  const { slug, title, workType, status, mode, stage, parentSlug } = args
  const p = { tasksDir: path.join(root, '.trellis', 'tasks') }
  const taskDir = path.join(p.tasksDir, slug)
  const taskDirRel = `.trellis/tasks/${slug}`
  const signal = exec.signal

  // Refuse to clobber an existing task.
  const taskJsonAbs = path.join(taskDir, 'task.json')
  const taskJsonTarget = await dshFs.resolve(taskJsonAbs)
  const existing = await dshFs.stat(taskJsonTarget)
  if (existing) {
    return { ok: false, error: `任务已存在：${taskDirRel}/ — 请用 trellis-continue 恢复，不要重建` }
  }

  const taskJson = buildTaskJson({
    title,
    workType,
    mode,
    status,
    stage,
    description: args.description,
    steps: args.steps,
    parentSlug,
  })

  // 1. task.json (writeText creates parent dirs atomically).
  await dshFs.writeText(taskJsonTarget, JSON.stringify(taskJson, null, 2), undefined, signal, sandboxPolicy)

  // 2. Seed bundled artifact templates into the task dir (skip present files).
  const seeded = []
  for (const name of artifactTemplateNames(workType)) {
    const target = await dshFs.resolve(path.join(taskDir, name))
    const info = await dshFs.stat(target)
    if (info) continue
    await dshFs.writeText(target, readBundledTemplate(workType, name), undefined, signal, sandboxPolicy)
    seeded.push(name)
  }

  // 3. Project-level template init on first use (.trellis/templates/<type>/ + work-types.md).
  const initialized = []
  const tplTypeDir = path.join(root, '.trellis', 'templates', workType)
  for (const name of artifactTemplateNames(workType)) {
    const target = await dshFs.resolve(path.join(tplTypeDir, name))
    const info = await dshFs.stat(target)
    if (info) continue
    await dshFs.writeText(target, readBundledTemplate(workType, name), undefined, signal, sandboxPolicy)
    initialized.push(name)
  }
  const workTypesSrc = path.join(skillsRoot, '_templates', 'work-types.md')
  const workTypesTarget = await dshFs.resolve(path.join(root, '.trellis', 'templates', 'work-types.md'))
  if (fs.existsSync(workTypesSrc) && !(await dshFs.stat(workTypesTarget))) {
    await dshFs.writeText(workTypesTarget, fs.readFileSync(workTypesSrc, 'utf8'), undefined, signal, sandboxPolicy)
    initialized.push('work-types.md')
  }

  // 4. Runtime session pointer: write ONLY the creating session's own pointer file
  //    when a session id is known. Do NOT dual-write to CANONICAL_SESSION_FILE,
  //    so other sessions are never cross-pollinated or hijacked.
  const runtimeDir = path.join(root, '.trellis', '.runtime', 'sessions')
  const sessionFiles = []
  if (exec.sessionId) {
    const perSession = path.join(runtimeDir, `${sessionFileBasename(exec.sessionId)}.json`)
    await writePointerFile(dshFs, perSession, taskDirRel, { signal, sandboxPolicy })
    sessionFiles.push(`${sessionFileBasename(exec.sessionId)}.json`)
  } else {
    const canonical = path.join(runtimeDir, CANONICAL_SESSION_FILE)
    await writePointerFile(dshFs, canonical, taskDirRel, { signal, sandboxPolicy })
    sessionFiles.push(CANONICAL_SESSION_FILE)
  }

  return { ok: true, slug, taskDir: taskDirRel, taskJson, sessionFiles, seeded, initialized }
}

/**
 * Bind a session to a task by writing ONLY that session's own pointer file
 * (`<sessionFileBasename(sessionId)>.json`). Other sessions' pointer files and
 * the canonical `dsh-session.json` are never touched — unless the session has
 * no id, in which case the canonical file IS this session's pointer. The
 * caller must verify the task exists before calling (the route does).
 * @param {import('@deepseek-ai/dsh-fs').FileSystem} dshFs ctx.fs.
 * @param {string} root normalized project root.
 * @param {string | undefined} sessionId live session id.
 * @param {string} taskDirRel the task dir reference (".trellis/tasks/<slug>").
 * @param {object} [opts] { signal?, sandboxPolicy? } forwarded to writeText.
 * @returns {Promise<string>} the pointer file basename written.
 */
export async function bindTaskPointer(dshFs, root, sessionId, taskDirRel, opts = {}) {
  const runtimeDir = path.join(root, '.trellis', '.runtime', 'sessions')
  const name = `${sessionFileBasename(sessionId)}.json`
  await writePointerFile(dshFs, path.join(runtimeDir, name), taskDirRel, opts)
  return name
}

/**
 * Unbind a session from its task by writing `current_task: null` to the
 * session's own pointer file. The file stays (platform fields like
 * last_seen_at are preserved) but no longer carries an active-task pointer,
 * so `activeTaskForSession` treats it as an explicit unbound state.
 * @param {import('@deepseek-ai/dsh-fs').FileSystem} dshFs ctx.fs.
 * @param {string} root normalized project root.
 * @param {string | undefined} sessionId live session id.
 * @param {object} [opts] { signal?, sandboxPolicy? } forwarded to writeText.
 * @returns {Promise<string>} the pointer file basename written.
 */
export async function unbindTaskPointer(dshFs, root, sessionId, opts = {}) {
  const runtimeDir = path.join(root, '.trellis', '.runtime', 'sessions')
  const name = `${sessionFileBasename(sessionId)}.json`
  await writePointerFile(dshFs, path.join(runtimeDir, name), null, opts)
  return name
}

/**
 * Bind a session to an EXISTING task after validating both the slug and the
 * task itself. This is the model-facing bind tool's write half; the Web bind
 * route validates on its own and stays unchanged.
 *
 * All checks run BEFORE any write, so a rejected bind never touches the
 * session pointer:
 *   1. slug charset (SLUG_CHARSET — no separators, 1..120 chars);
 *   2. slug must be a DIRECT child of `.trellis/tasks/` (dots are legal in the
 *      charset, so `..` needs the path.relative guard);
 *   3. `.trellis/tasks/<slug>/task.json` must exist and be parseable;
 *   4. completed tasks are read-only (same rule the kanban uses for activate)
 *      and must not become a session's active task.
 *
 * @param {import('@deepseek-ai/dsh-fs').FileSystem} dshFs ctx.fs.
 * @param {string} root normalized project root.
 * @param {string | undefined} sessionId live session id.
 * @param {string} slug task directory basename.
 * @param {object} [opts] { signal?, sandboxPolicy? } forwarded to bindTaskPointer.
 * @returns {Promise<{ ok: true, taskJson: object, sessionFile: string } | { ok: false, error: string }>}
 */
export async function bindSessionToExistingTask(dshFs, root, sessionId, slug, opts = {}) {
  const safeSlug = typeof slug === 'string' ? slug.trim() : ''
  if (!safeSlug) {
    return { ok: false, error: '任务 slug 不能为空' }
  }
  if (!SLUG_CHARSET.test(safeSlug)) {
    return { ok: false, error: `非法任务 slug：${safeSlug}（仅允许字母数字 . _ - 且 ≤120 字符）` }
  }
  const tasksDir = path.join(root, '.trellis', 'tasks')
  const taskDir = path.join(tasksDir, safeSlug)
  // Dots are legal in SLUG_CHARSET, so `.` / `..` need an explicit rejection;
  // anything else must still resolve to a direct child of tasks/.
  const relativeToTasks = path.relative(tasksDir, taskDir)
  if (
    safeSlug === '.' ||
    safeSlug === '..' ||
    relativeToTasks !== safeSlug ||
    relativeToTasks.includes(path.sep)
  ) {
    return { ok: false, error: `非法任务 slug：${safeSlug}` }
  }

  const taskJsonTarget = await dshFs.resolve(path.join(taskDir, 'task.json'))
  const info = await dshFs.stat(taskJsonTarget)
  if (!info) {
    return { ok: false, error: `任务不存在：.trellis/tasks/${safeSlug}` }
  }
  let taskJson
  try {
    taskJson = JSON.parse((await dshFs.readText(taskJsonTarget)).replace(/^\uFEFF/, ''))
  } catch {
    taskJson = null
  }
  if (!taskJson || typeof taskJson !== 'object') {
    return { ok: false, error: `任务数据无法解析：.trellis/tasks/${safeSlug}/task.json` }
  }
  // A malformed/hand-edited task without a legal status would bind into a
  // `no_task` phase while still being the session's active task — reject it.
  if (typeof taskJson.status !== 'string' || !TASK_STATUSES.includes(taskJson.status)) {
    return { ok: false, error: `任务数据缺少合法 status：.trellis/tasks/${safeSlug}/task.json` }
  }
  if (taskJson.status === 'completed') {
    return { ok: false, error: `任务已完成：.trellis/tasks/${safeSlug} — 完成/归档任务只读，不能绑定` }
  }

  const sessionFile = await bindTaskPointer(dshFs, root, sessionId, `.trellis/tasks/${safeSlug}`, opts)
  return { ok: true, taskJson, sessionFile }
}

/**
 * Find the active task slug for a session (or project-wide deterministic pick when no sessionId).
 * @param {import('@deepseek-ai/dsh-fs').FileSystem} dshFs ctx.fs.
 * @param {string} root normalized project root.
 * @param {string | undefined} sessionId live session id.
 * @returns {Promise<string | null>} active task slug or null.
 */
export async function findActiveTaskSlug(dshFs, root, sessionId) {
  const runtimeDir = path.join(root, '.trellis', '.runtime', 'sessions')
  try {
    const dirTarget = await dshFs.resolve(runtimeDir)
    const entries = await dshFs.listDir(dirTarget)
    const parsed = []
    for (const entry of entries) {
      if (!entry.name || !entry.name.endsWith('.json')) continue
      try {
        const text = await dshFs.readText(entry.target)
        const { taskDir } = activeTaskFromSession(JSON.parse(text.replace(/^\uFEFF/, '')))
        parsed.push({ name: entry.name, taskDir: taskDir || null })
      } catch {
        parsed.push({ name: entry.name, taskDir: null })
      }
    }
    const picked = activeTaskForSession(parsed, sessionId ? `${sessionFileBasename(sessionId)}.json` : undefined)
    if (!picked) return null
    return picked.replace(/\\/g, '/').split('/').filter(Boolean).pop() || null
  } catch {
    return null
  }
}

/**
 * Validate a task-update request's shape: status, stage, mode, title, description, slug.
 * Pure decision — no IO. Returns either a normalized args object or an error.
 * @param {object} args the tool's raw arguments.
 * @returns {{ ok: true, args: object } | { ok: false, error: string }}
 */
export function validateUpdateArgs(args) {
  if (!args || typeof args !== 'object') {
    return { ok: false, error: '参数必须是对象' }
  }
  const slug = typeof args.slug === 'string' && args.slug.trim() ? args.slug.trim() : undefined
  const status = typeof args.status === 'string' && args.status.trim() ? args.status.trim() : undefined
  if (status && !TASK_STATUSES.includes(status)) {
    return { ok: false, error: `status 必须是 ${TASK_STATUSES.join(' | ')} 之一（当前：${status}）` }
  }
  const mode = typeof args.mode === 'string' && args.mode.trim() ? args.mode.trim() : undefined
  if (mode && !['quick', 'standard'].includes(mode)) {
    return { ok: false, error: `mode 必须是 quick | standard（当前：${mode}）` }
  }
  const title = typeof args.title === 'string' ? args.title.trim() : undefined
  if (title !== undefined && !title) {
    return { ok: false, error: 'title 不能为空字符串' }
  }
  const stage = typeof args.stage === 'string' && args.stage.trim() ? args.stage.trim() : undefined
  const description = typeof args.description === 'string' ? args.description : undefined
  const modifiedFiles = Array.isArray(args.modified_files)
    ? args.modified_files.filter((f) => typeof f === 'string' && f.trim()).map((f) => f.trim())
    : undefined

  let steps = undefined
  if (args.steps !== undefined) {
    const stepRes = validateSteps(args.steps)
    if (!stepRes.ok) return stepRes
    steps = stepRes.steps
  }
  let stepUpdate = undefined
  if (args.step !== undefined) {
    const stepUpRes = validateStepUpdate(args.step)
    if (!stepUpRes.ok) return stepUpRes
    stepUpdate = stepUpRes.update
  }
  // Optional parent pointer: `null` explicitly clears it, `undefined` means
  // "leave untouched". Empty string / '.' / '..' / off-charset are rejected.
  let parentSlug = undefined
  if (args.parentSlug !== undefined) {
    const parentRes = validateParentSlug(args.parentSlug)
    if (!parentRes.ok) return parentRes
    parentSlug = parentRes.parentSlug
  }

  if (
    !slug &&
    !status &&
    !mode &&
    !title &&
    !stage &&
    description === undefined &&
    steps === undefined &&
    stepUpdate === undefined &&
    parentSlug === undefined
  ) {
    return {
      ok: false,
      error: '至少需要指定一项要更新的字段（status、stage、mode、title、description、steps、step、parentSlug）',
    }
  }

  const { force: _droppedForce, ...safeArgs } = args

  return {
    ok: true,
    args: {
      ...safeArgs,
      slug,
      status,
      mode,
      title,
      stage,
      description,
      modified_files: modifiedFiles,
      steps,
      step: stepUpdate,
      parentSlug,
    },
  }
}

/**
 * Update an existing Trellis task's task.json, validate stage against workType track,
 * and ensure the current session is bound to it.
 *
 * @param {import('@deepseek-ai/dsh-fs').FileSystem} dshFs ctx.fs.
 * @param {string} root normalized project root (allowlist-matched).
 * @param {object} args normalized update args (see validateUpdateArgs).
 * @param {object} [exec] tool execution context { signal?, sessionId? }.
 * @param {object} [sandboxPolicy] per-call policy from ctx.sandboxPolicy.resolve(exec).
 * @returns {Promise<{ ok: true, slug: string, taskDir: string, taskJson: object, boundSessionFile: null } | { ok: false, error: string }>}
 */
export async function updateTaskRecord(dshFs, root, args, exec = {}, sandboxPolicy) {
  const signal = exec.signal
  let slug = args.slug
  if (!slug) {
    slug = await findActiveTaskSlug(dshFs, root, exec.sessionId)
    if (!slug) {
      return { ok: false, error: '未指定 slug 且当前 session 未绑定任何活动任务' }
    }
  }

  const taskDir = path.join(root, '.trellis', 'tasks', slug)
  const taskDirRel = `.trellis/tasks/${slug}`
  const taskJsonAbs = path.join(taskDir, 'task.json')
  const taskJsonTarget = await dshFs.resolve(taskJsonAbs)
  const stat = await dshFs.stat(taskJsonTarget)
  if (!stat) {
    return { ok: false, error: `任务不存在：${taskDirRel}/task.json` }
  }

  let taskJson
  try {
    const raw = await dshFs.readText(taskJsonTarget)
    taskJson = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch (err) {
    return { ok: false, error: `读取或解析 task.json 失败：${err.message}` }
  }

  if (!taskJson || typeof taskJson !== 'object') {
    taskJson = {}
  }

  // Work type determination
  const workType =
    (taskJson.work && typeof taskJson.work.type === 'string' && taskJson.work.type) ||
    slug.split('-')[0] ||
    'feat'

  // If stage is provided, validate against workType track
  if (args.stage) {
    if (!stageOnTrack(workType, args.stage)) {
      const track = TRACKS[workType]
      const allowed = track ? track.stages.join(' | ') : ''
      return { ok: false, error: `stage 不在 ${workType} 轨道上（允许：${allowed}；当前：${args.stage}）` }
    }
  }

  // status↔stage consistency (write-path hardening), validated against the
  // MERGED state so an update flipping only status or only stage is still
  // caught: a planning-typed stage (read-only window) may never be stored
  // with status=in_progress. See lib/state.js stagePhase.
  const mergedStatus = args.status !== undefined ? args.status : taskJson.status
  const mergedStage =
    args.stage !== undefined
      ? args.stage
      : taskJson.work && typeof taskJson.work.stage === 'string'
        ? taskJson.work.stage
        : fallbackStage(workType, mergedStatus)
  if (mergedStatus === 'in_progress' && stagePhase(workType, mergedStage) === 'planning') {
    const track = TRACKS[workType]
    return {
      ok: false,
      error:
        `status=in_progress 与规划型阶段 "${mergedStage}" 冲突：${workType} 的 ` +
        `${mergedStage} 属规划期（只读）。请先推进到写码阶段（如 ${track ? track.in_progress : '?'}）再写 in_progress。`,
    }
  }

  // Apply updates
  if (args.title !== undefined) {
    taskJson.title = args.title
  }
  if (args.status !== undefined) {
    taskJson.status = args.status
  }
  if (!taskJson.work || typeof taskJson.work !== 'object') {
    taskJson.work = { type: workType }
  }
  if (args.mode !== undefined) {
    taskJson.work.mode = args.mode
    taskJson.work.execution_lane = args.mode
  }
  if (args.stage !== undefined) {
    taskJson.work.stage = args.stage
  }
  if (args.description !== undefined) {
    if (args.description.trim()) {
      taskJson.description = args.description.trim()
    } else {
      delete taskJson.description
    }
  }
  // Optional single-parent pointer: a string sets it, null clears it entirely
  // (absence is equivalent to null on the read side, keeping JSON lossless).
  if (args.parentSlug !== undefined) {
    if (args.parentSlug) {
      taskJson.parentSlug = args.parentSlug
    } else {
      delete taskJson.parentSlug
    }
  }

  // Apply steps replacement if provided (batch init / reset)
  if (args.steps !== undefined) {
    taskJson.steps = args.steps
  }

  // Apply single step update if provided (incremental advance)
  if (args.step !== undefined) {
    const applyRes = applyStepUpdate(taskJson.steps, args.step)
    if (!applyRes.ok) {
      return { ok: false, error: applyRes.error }
    }
    taskJson.steps = applyRes.steps
  }

  // If updating to status='completed', enforce steps completion gate and git cleanliness check
  let gitCheck = null
  if (args.status === 'completed') {
    const gateCheck = checkStepsCompletion(taskJson.steps)
    if (!gateCheck.ok) {
      return { ok: false, error: gateCheck.error }
    }
    gitCheck = await checkGitCleanliness(root, { modifiedFiles: args.modified_files, action: 'complete' })
    if (!gitCheck.clean && gitCheck.error) {
      return { ok: false, error: gitCheck.error }
    }
  }

  // Write updated task.json
  await dshFs.writeText(taskJsonTarget, JSON.stringify(taskJson, null, 2), undefined, signal, sandboxPolicy)

  // Updating task data is not a binding operation. In particular, an old
  // in-flight update must not undo a newer create/bind/unbind in this session.
  // Keep the legacy result field, but only explicit binding paths write pointers.
  const boundSessionFile = null

  return {
    ok: true,
    slug,
    taskDir: taskDirRel,
    taskJson,
    boundSessionFile,
    gitCheck: gitCheck ? { scoped: Array.isArray(args.modified_files) && args.modified_files.length > 0, warning: gitCheck.warning || null } : null,
  }
}

/**
 * Cascade a child task's status change up to its parent, writing the parent's
 * task.json directly. This is the ONLY allowed write path for the parent-child
 * feature besides the update handler itself — `buildBoard` stays pure-read.
 *
 * Rules (design.md D5/D6/D7):
 *   - invalid / self / missing (archived) parent → skip, no write;
 *   - any sibling `in_progress` → parent `status=in_progress`, and advance
 *     `work.stage` to the track's first writable stage so the status↔stage
 *     consistency gate is satisfied;
 *   - all siblings `completed` → parent `status=completed`, with a freshly
 *     rewritten completed step set so `checkStepsCompletion` passes honestly;
 *   - no git-cleanliness gate here (D6): an internal direct write must not be
 *     blocked by unrelated worktree changes.
 *
 * @param {import('@deepseek-ai/dsh-fs').FileSystem} dshFs ctx.fs.
 * @param {string} root normalized project root.
 * @param {string} childSlug slug of the task whose status was just updated.
 * @param {object} [opts] { signal?, sandboxPolicy? } forwarded to writeText.
 * @returns {Promise<{ ok: boolean, changed: boolean, parentSlug: string | null, status?: string | null, reason?: string, error?: string }>}
 */
export async function cascadeParentStatus(dshFs, root, childSlug, opts = {}) {
  const skip = (reason) => ({ ok: true, changed: false, parentSlug: null, reason })
  if (typeof childSlug !== 'string' || !childSlug) return skip('no_child')

  const childTarget = await dshFs.resolve(path.join(root, '.trellis', 'tasks', childSlug, 'task.json'))
  let childJson
  try {
    childJson = JSON.parse((await dshFs.readText(childTarget)).replace(/^\uFEFF/, ''))
  } catch {
    return skip('child_unreadable')
  }
  const parentRes = validateParentSlug(childJson && childJson.parentSlug)
  if (!parentRes.ok) return skip('invalid_parent')
  const parentSlug = parentRes.parentSlug
  if (!parentSlug || parentSlug === childSlug) return skip('no_parent')

  // Archived parents live outside the active tree; a missing active task.json
  // is therefore exactly the "archived / invisible parent" case (D7).
  const parentTarget = await dshFs.resolve(path.join(root, '.trellis', 'tasks', parentSlug, 'task.json'))
  if (!(await dshFs.stat(parentTarget))) return skip('parent_archived_or_missing')
  let parentJson
  try {
    parentJson = JSON.parse((await dshFs.readText(parentTarget)).replace(/^\uFEFF/, ''))
  } catch {
    return skip('parent_unreadable')
  }
  if (!parentJson || typeof parentJson !== 'object') return skip('parent_unreadable')
  if (parentJson.archived === true) return skip('parent_archived')

  const workType =
    (parentJson.work && typeof parentJson.work.type === 'string' && parentJson.work.type) ||
    parentSlug.split('-')[0] ||
    'feat'
  const track = TRACKS[workType] || TRACKS.feat

  // Aggregate all siblings pointing at the same parent from the active tree.
  // The just-written child is part of this scan because the update handler
  // calls us only after updateTaskRecord has persisted it.
  const statuses = []
  try {
    const tasksDirTarget = await dshFs.resolve(path.join(root, '.trellis', 'tasks'))
    const entries = await dshFs.listDir(tasksDirTarget)
    for (const entry of entries) {
      if (!entry || typeof entry.name !== 'string' || entry.name === 'archive' || entry.name.startsWith('.')) continue
      try {
        const target = await dshFs.resolve(path.join(entry.target.targetKey, 'task.json'))
        const json = JSON.parse((await dshFs.readText(target)).replace(/^\uFEFF/, ''))
        if (!json || typeof json !== 'object') continue
        const link = validateParentSlug(json.parentSlug)
        if (!link.ok || link.parentSlug !== parentSlug) continue
        if (typeof json.status === 'string' && TASK_STATUSES.includes(json.status)) statuses.push(json.status)
      } catch {
        /* unreadable sibling: ignore, never fail the whole cascade */
      }
    }
  } catch {
    return skip('siblings_unreadable')
  }
  if (statuses.length === 0) return skip('no_siblings')

  const next = { ...parentJson }
  let changed = false
  let newStatus = null
  if (statuses.some((s) => s === 'in_progress')) {
    newStatus = 'in_progress'
    if (next.status !== 'in_progress') {
      next.status = 'in_progress'
      changed = true
    }
    // Only advance when the persisted stage is still a planning stage — that
    // is precisely what the status↔stage gate rejects. A parent already at
    // impl/review/check keeps its stage (no regression).
    const currentStage = next.work && typeof next.work.stage === 'string' ? next.work.stage : ''
    if (!currentStage || stagePhase(workType, currentStage) === 'planning') {
      if (!next.work || typeof next.work !== 'object') next.work = { type: workType }
      if (next.work.stage !== track.in_progress) {
        next.work.stage = track.in_progress
        changed = true
      }
    }
  } else if (statuses.every((s) => s === 'completed')) {
    newStatus = 'completed'
    const wasCompleted = next.status === 'completed'
    if (!wasCompleted) {
      next.status = 'completed'
      changed = true
      // D6: replace steps with a completed set derived from the parent's track
      // ONLY on the real planning→completed transition. An already-completed
      // parent keeps its steps untouched — a later sibling update must not
      // wipe manually added verification evidence.
      // verification:'none' + verified:true keeps checkStepsCompletion green.
      next.steps = track.stages.map((stage) => ({
        id: `auto-${stage}`,
        title: stage,
        status: 'completed',
        verification: 'none',
        verified: true,
      }))
    }
    // Already-completed parent: no status flip, no step rewrite, no write at
    // all (the early `!changed` return below makes this a pure read).
  } else {
    return skip('no_status_change')
  }

  if (!changed) return { ok: true, changed: false, parentSlug, status: newStatus, reason: 'already_current' }
  if (newStatus === 'completed') {
    const gate = checkStepsCompletion(next.steps)
    if (!gate.ok) return { ok: false, changed: false, parentSlug, error: gate.error }
  }

  // Internal direct write: reuse the existing dshFs path, deliberately without
  // the git-cleanliness gate that updateTaskRecord runs for user-facing calls.
  await dshFs.writeText(parentTarget, JSON.stringify(next, null, 2), undefined, opts.signal, opts.sandboxPolicy)
  return { ok: true, changed: true, parentSlug, status: newStatus }
}
