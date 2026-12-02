import test from 'node:test'
import assert from 'node:assert/strict'
import { validateArgs } from '@deepseek-ai/dsh-tools'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  validateSlug,
  todayMmDd,
  monthKeyFromSlug,
  ymKeyFromSlug,
  TRACKS,
  activeTaskForSession,
  activeTaskPointer,
  stagePhase,
} from '../lib/state.js'
import { isTrustedApiRequest } from '../lib/trust.js'
import {
  archiveTargetOf,
  validateArchiveArgs,
  isPathUnder,
  assertPolicyAllowsWrite,
  ARCHIVE_OTHER_BUCKET,
} from '../lib/archive.js'
import { archiveTaskRecord } from '../lib/archive.js'
import { checkGitCleanliness } from '../lib/git.js'
import {
  NAME,
  SOURCE_KIND,
  DEFAULT_ALLOWLIST,
  SETTINGS_NAMESPACE,
  API_PREFIX,
} from '../lib/meta.js'
import {
  deriveSlug,
  slugifyName,
  WORK_TYPES,
  TASK_STATUSES,
  artifactTemplateNames,
  validateCreateArgs,
  createTaskRecord,
  validateUpdateArgs,
  updateTaskRecord,
  findActiveTaskSlug,
  CANONICAL_SESSION_FILE,
  checkStepsCompletion,
  validateParentSlug,
  cascadeParentStatus,
} from '../lib/task.js'
import {
  buildBoard,
  readTask,
  normalizeParentLinks,
  invalidateArchiveBucket,
  clearArchiveCache,
} from '../lib/board.js'

test('meta constants', () => {
  assert.equal(NAME, 'trellis-workflow')
  assert.equal(SOURCE_KIND, 'trellis')
  assert.deepEqual(DEFAULT_ALLOWLIST, [])
  assert.equal(SETTINGS_NAMESPACE, 'trellis-workflow')
  assert.equal(API_PREFIX, '/trellis-workflow/api')
})

test('validateSlug - valid patterns', () => {
  assert.equal(validateSlug('feat-08-17-kanban').valid, true)
  assert.equal(validateSlug('issue-01-02-fix-bug').valid, true)
  assert.equal(validateSlug('refactor-12-31-cleanup').valid, true)
})

test('validateSlug - invalid patterns and type mismatches', () => {
  assert.equal(validateSlug('invalid-slug').valid, false)
  assert.equal(validateSlug(null).valid, false)
  assert.equal(validateSlug('').valid, false)
  assert.equal(validateSlug('feat-99-99-invalid-date').valid, false)
  // Type mismatch with work.type
  assert.equal(validateSlug('feat-08-17-kanban', 'issue').valid, false)
  assert.equal(validateSlug('feat-08-17-kanban', 'feat').valid, true)
})

test('todayMmDd returns formatted date', () => {
  const fixedDate = new Date(2026, 7, 18) // Month is 0-indexed (7 = Aug)
  assert.equal(todayMmDd(fixedDate), '08-18')
})

test('deriveSlug and slugifyName generate correct format', () => {
  assert.equal(slugifyName('My Feature Name!'), 'my-feature-name')
  const slug = deriveSlug('feat', 'My Feature', '08-18')
  assert.equal(slug, 'feat-08-18-my-feature')
  assert.deepEqual(WORK_TYPES, ['feat', 'issue', 'refactor'])
  assert.deepEqual(TASK_STATUSES, ['planning', 'in_progress', 'completed'])
  assert.ok(artifactTemplateNames('feat').includes('prd.md'))
})

test('monthKeyFromSlug extracts month correctly', () => {
  assert.equal(monthKeyFromSlug('feat-08-17-kanban'), '08')
  assert.equal(monthKeyFromSlug('issue-12-01-test'), '12')
  assert.equal(monthKeyFromSlug('legacy-task-no-date'), null)
})

test('ymKeyFromSlug builds yyyy-mm from slug month + injected year', () => {
  assert.equal(ymKeyFromSlug('feat-08-17-kanban', 2025), '2025-08')
  assert.equal(ymKeyFromSlug('issue-12-01-test', 2024), '2024-12')
  // No mm-dd segment → null (the `other` archive bucket).
  assert.equal(ymKeyFromSlug('legacy-task-no-date', 2025), null)
  assert.equal(ymKeyFromSlug(null, 2025), null)
})

test('archiveTargetOf resolves active and archive paths', () => {
  const ym = archiveTargetOf('/proj', 'feat-08-17-kanban', '2025-08')
  assert.equal(ym.source.replace(/\\/g, '/'), '/proj/.trellis/tasks/feat-08-17-kanban')
  assert.equal(ym.target.replace(/\\/g, '/'), '/proj/.trellis/tasks/archive/2025-08/feat-08-17-kanban')
  assert.equal(ym.sourceRel.replace(/\\/g, '/'), '.trellis/tasks/feat-08-17-kanban')
  assert.equal(ym.targetRel.replace(/\\/g, '/'), '.trellis/tasks/archive/2025-08/feat-08-17-kanban')
  assert.equal(ym.bucket, '2025-08')
  // Legacy slug without mm-dd → the `other` bucket.
  const other = archiveTargetOf('/proj', 'legacy-x', null)
  assert.equal(other.bucket, ARCHIVE_OTHER_BUCKET)
  assert.equal(other.target.replace(/\\/g, '/'), '/proj/.trellis/tasks/archive/other/legacy-x')
})

test('validateArchiveArgs rejects empty/illegal slugs', () => {
  assert.equal(validateArchiveArgs({ slug: 'feat-08-17-kanban' }).ok, true)
  assert.equal(validateArchiveArgs({}).ok, false)
  assert.equal(validateArchiveArgs({ slug: '' }).ok, false)
  assert.equal(validateArchiveArgs({ slug: '../escape' }).ok, false)
  assert.equal(validateArchiveArgs({ slug: 'a/b' }).ok, false)
})

test('isPathUnder is a whole-segment containment check', () => {
  assert.equal(isPathUnder('/proj', '/proj'), true)
  assert.equal(isPathUnder('/proj', '/proj/.trellis/tasks'), true)
  assert.equal(isPathUnder('/proj', '/proj2/.trellis/tasks'), false)
  assert.equal(isPathUnder('/proj/.trellis', '/proj/.trellis/tasks/x'), true)
  assert.equal(isPathUnder('/proj', 'C:/proj/.trellis'), false)
})

test('assertPolicyAllowsWrite fail-closes under confined modes', () => {
  // read-only denies
  assert.throws(
    () => assertPolicyAllowsWrite({ mode: 'read-only', workspaceRoot: '/ws' }, '.trellis/tasks/x', '/proj'),
    (error) => error.code === 'FS_SANDBOX_DENIED',
  )
  // workspace-write outside the workspaceRoot denies
  assert.throws(
    () => assertPolicyAllowsWrite({ mode: 'workspace-write', workspaceRoot: '/ws' }, '.trellis/tasks/x', '/proj'),
    (error) => error.code === 'FS_SANDBOX_DENIED',
  )
  // workspace-write inside the workspaceRoot passes
  assert.doesNotThrow(() =>
    assertPolicyAllowsWrite({ mode: 'workspace-write', workspaceRoot: '/proj' }, '.trellis/tasks/x', '/proj'),
  )
  // danger-full-access / undefined pass
  assert.doesNotThrow(() =>
    assertPolicyAllowsWrite({ mode: 'danger-full-access', workspaceRoot: '/ws' }, '.trellis/tasks/x', '/proj'),
  )
  assert.doesNotThrow(() => assertPolicyAllowsWrite(undefined, '.trellis/tasks/x', '/proj'))
})

/**
 * A minimal dsh-fs stand-in over a real temp directory, implementing just the
 * surface lib/task.js + lib/archive.js use (resolve/stat/readText/listDir/
 * writeText) — enough to exercise the archive move + pointer unbind end to end.
 */
function mockFs(root) {
  const target = (p) => ({ targetKey: path.resolve(p), displayPath: p })
  return {
    async resolve(p) {
      return target(p)
    },
    async stat(t) {
      try {
        const s = statSync(t.targetKey)
        return s.isFile() ? { type: 'file' } : s.isDirectory() ? { type: 'dir' } : { type: 'other' }
      } catch {
        return undefined
      }
    },
    async readText(t) {
      return readFileSync(t.targetKey, 'utf8')
    },
    async listDir(t) {
      return readdirSync(t.targetKey, { withFileTypes: true }).map((entry) => ({
        name: entry.name,
        target: target(path.join(t.targetKey, entry.name)),
      }))
    },
    async writeText(t, content) {
      mkdirSync(path.dirname(t.targetKey), { recursive: true })
      writeFileSync(t.targetKey, content)
    },
  }
}

test('archiveTaskRecord moves a completed task into the yyyy-mm bucket and unbinds its pointers', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-archive-'))
  const slug = 'feat-08-17-kanban'
  try {
    mkdirSync(path.join(root, '.trellis', 'tasks', slug), { recursive: true })
    writeFileSync(
      path.join(root, '.trellis', 'tasks', slug, 'task.json'),
      JSON.stringify({ title: 'Kanban', status: 'completed', work: { type: 'feat', stage: 'check' } }),
    )
    writeFileSync(path.join(root, '.trellis', 'tasks', slug, 'prd.md'), '# prd')
    const sessionsDir = path.join(root, '.trellis', '.runtime', 'sessions')
    mkdirSync(sessionsDir, { recursive: true })
    writeFileSync(path.join(sessionsDir, 'dsh-session.json'), JSON.stringify({ current_task: `.trellis/tasks/${slug}` }))
    writeFileSync(
      path.join(sessionsDir, 'sess_other.json'),
      JSON.stringify({ current_task: '.trellis/tasks/other-task' }),
    )

    const res = await archiveTaskRecord(mockFs(root), root, { slug }, {}, undefined, { now: new Date(2025, 7, 18) })
    assert.equal(res.ok, true)
    assert.equal(res.taskDir, `.trellis/tasks/archive/2025-08/${slug}`)
    assert.equal(res.month, '2025-08')
    assert.equal(res.bucket, '2025-08')
    // Moved, not copied: the active-tree dir is gone, the archive copy holds
    // the task.json AND the artifact files.
    assert.equal(existsSync(path.join(root, '.trellis', 'tasks', slug)), false)
    assert.equal(existsSync(path.join(root, '.trellis', 'tasks', 'archive', '2025-08', slug, 'task.json')), true)
    assert.equal(existsSync(path.join(root, '.trellis', 'tasks', 'archive', '2025-08', slug, 'prd.md')), true)
    // Only the pointer that referenced the archived task was unbound.
    assert.deepEqual(res.unbound.sort(), ['dsh-session.json'])
    const unbound = JSON.parse(readFileSync(path.join(sessionsDir, 'dsh-session.json'), 'utf8'))
    assert.equal(unbound.current_task, null)
    const untouched = JSON.parse(readFileSync(path.join(sessionsDir, 'sess_other.json'), 'utf8'))
    assert.equal(untouched.current_task, '.trellis/tasks/other-task')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('archiveTaskRecord refuses non-completed tasks without moving', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-archive-'))
  const slug = 'feat-08-17-wip'
  try {
    mkdirSync(path.join(root, '.trellis', 'tasks', slug), { recursive: true })
    writeFileSync(
      path.join(root, '.trellis', 'tasks', slug, 'task.json'),
      JSON.stringify({ title: 'WIP', status: 'in_progress', work: { type: 'feat' } }),
    )
    const res = await archiveTaskRecord(mockFs(root), root, { slug })
    assert.equal(res.ok, false)
    assert.match(res.error, /completed/)
    assert.equal(existsSync(path.join(root, '.trellis', 'tasks', slug, 'task.json')), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('archiveTaskRecord sends legacy slugs without mm-dd to the other bucket', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-archive-'))
  const slug = 'legacy-task-no-date'
  try {
    mkdirSync(path.join(root, '.trellis', 'tasks', slug), { recursive: true })
    writeFileSync(
      path.join(root, '.trellis', 'tasks', slug, 'task.json'),
      JSON.stringify({ title: 'Legacy', status: 'completed' }),
    )
    const res = await archiveTaskRecord(mockFs(root), root, { slug }, {}, undefined, { now: new Date(2025, 7, 18) })
    assert.equal(res.ok, true)
    assert.equal(res.month, null)
    assert.equal(res.bucket, ARCHIVE_OTHER_BUCKET)
    assert.equal(res.taskDir, `.trellis/tasks/archive/${ARCHIVE_OTHER_BUCKET}/${slug}`)
    assert.equal(existsSync(path.join(root, '.trellis', 'tasks', 'archive', ARCHIVE_OTHER_BUCKET, slug, 'task.json')), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('TRACKS contains feat, issue, refactor lanes', () => {
  assert.ok(Array.isArray(TRACKS.feat.stages))
  assert.ok(Array.isArray(TRACKS.issue.stages))
  assert.ok(Array.isArray(TRACKS.refactor.stages))
  assert.ok(TRACKS.feat.stages.includes('prd'))
  assert.ok(TRACKS.feat.stages.includes('design'))
  assert.ok(TRACKS.feat.stages.includes('impl'))
})

test('isTrustedApiRequest - loopback verification', () => {
  // IPv4 loopback
  assert.equal(isTrustedApiRequest({ host: '127.0.0.1:3080' }), true)
  assert.equal(isTrustedApiRequest({ host: 'localhost:3080' }), true)
  assert.equal(isTrustedApiRequest({ host: '127.0.0.2:8080' }), true)
  // IPv6 loopback
  assert.equal(isTrustedApiRequest({ host: '[::1]:3080' }), true)
  // Remote host without trusted entry
  assert.equal(isTrustedApiRequest({ host: 'example.com' }), false)
  assert.equal(isTrustedApiRequest({ host: '192.168.1.100:3080' }), false)
  // Missing or empty host
  assert.equal(isTrustedApiRequest({}), false)
  assert.equal(isTrustedApiRequest(null), false)
})

test('isTrustedApiRequest - trusted hosts allowlist', () => {
  assert.equal(
    isTrustedApiRequest(
      { host: 'dsh.internal.net:3080' },
      ['dsh.internal.net:3080']
    ),
    true
  )
  assert.equal(
    isTrustedApiRequest(
      { host: 'other.net:3080' },
      ['dsh.internal.net:3080']
    ),
    false
  )
})

test('readTask parses task metadata and artifacts correctly', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-readtask-'))
  try {
    const taskDir = path.join(root, '.trellis', 'tasks', 'feat-08-18-test')
    mkdirSync(taskDir, { recursive: true })
    writeFileSync(
      path.join(taskDir, 'task.json'),
      JSON.stringify({
        title: 'Test Feature',
        status: 'in_progress',
        work: { type: 'feat', stage: 'impl' },
      })
    )
    writeFileSync(path.join(taskDir, 'prd.md'), '# PRD')
    writeFileSync(path.join(taskDir, 'design.md'), '# Design')

    const fs = mockFs(root)
    const dirEntry = {
      name: 'feat-08-18-test',
      target: { targetKey: taskDir, displayPath: taskDir },
    }
    const res = await readTask(fs, dirEntry, { month: '2025-08', archived: false })
    assert.ok(res)
    assert.equal(res.slug, 'feat-08-18-test')
    assert.equal(res.title, 'Test Feature')
    assert.equal(res.status, 'in_progress')
    assert.equal(res.workType, 'feat')
    assert.equal(res.stage, 'impl')
    // resolved phase is stage-aware: impl is a writable stage → in_progress
    assert.equal(res.phase, 'in_progress')
    assert.equal(res.month, '2025-08')
    assert.equal(res.archived, false)
    assert.ok(res.artifacts.includes('prd.md'))
    assert.ok(res.artifacts.includes('design.md'))

    // Missing task.json -> null
    const emptyDir = path.join(root, '.trellis', 'tasks', 'empty-dir')
    mkdirSync(emptyDir, { recursive: true })
    const resEmpty = await readTask(fs, { name: 'empty-dir', target: { targetKey: emptyDir } }, { month: null, archived: false })
    assert.equal(resEmpty, null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('buildBoard resolves active tasks, archive buckets, and session pointers with caching', async () => {
  clearArchiveCache()
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-board-'))
  try {
    const activeDir = path.join(root, '.trellis', 'tasks', 'feat-08-18-active')
    mkdirSync(activeDir, { recursive: true })
    writeFileSync(
      path.join(activeDir, 'task.json'),
      JSON.stringify({
        title: 'Active Task',
        status: 'planning',
        work: { type: 'feat', stage: 'prd' },
      })
    )

    const archiveDir = path.join(root, '.trellis', 'tasks', 'archive', '2025-07', 'feat-07-10-archived')
    mkdirSync(archiveDir, { recursive: true })
    writeFileSync(
      path.join(archiveDir, 'task.json'),
      JSON.stringify({
        title: 'Archived Task',
        status: 'completed',
        work: { type: 'feat', stage: 'completed' },
      })
    )

    const sessionsDir = path.join(root, '.trellis', '.runtime', 'sessions')
    mkdirSync(sessionsDir, { recursive: true })
    writeFileSync(
      path.join(sessionsDir, 'session-abc.json'),
      JSON.stringify({ current_task: '.trellis/tasks/feat-08-18-active' })
    )

    const fs = mockFs(root)
    const board = await buildBoard(fs, root, 'session-abc')
    assert.equal(board.kind, 'board')
    assert.equal(board.currentTask, 'feat-08-18-active')
    assert.equal(board.tasks.length, 2)

    const activeItem = board.tasks.find((t) => t.slug === 'feat-08-18-active')
    assert.ok(activeItem)
    assert.equal(activeItem.status, 'planning')
    assert.equal(activeItem.phase, 'planning')
    assert.equal(activeItem.archived, false)

    const archivedItem = board.tasks.find((t) => t.slug === 'feat-07-10-archived')
    assert.ok(archivedItem)
    assert.equal(archivedItem.status, 'completed')
    assert.equal(archivedItem.phase, 'completed')
    assert.equal(archivedItem.archived, true)
    assert.equal(archivedItem.month, '2025-07')

    // Second run should use in-memory archive cache
    const boardCached = await buildBoard(fs, root, 'session-abc')
    assert.equal(boardCached.tasks.length, 2)

    // Invalidation test
    invalidateArchiveBucket(root, '2025-07')
    const boardRevalidated = await buildBoard(fs, root, 'session-abc')
    assert.equal(boardRevalidated.tasks.length, 2)
  } finally {
    clearArchiveCache()
    rmSync(root, { recursive: true, force: true })
  }
})

test('activeTaskForSession enforces strict per-session isolation without cross-session bleeding', () => {
  const sessions = [
    { name: 'dsh-session.json', taskDir: '.trellis/tasks/global-task' },
    { name: 'sess_a.json', taskDir: '.trellis/tasks/task-a' },
    { name: 'sess_b.json', taskDir: '.trellis/tasks/task-b' },
    { name: 'sess_unbound.json', taskDir: null },
  ]

  // Session A resolves task-a
  assert.equal(activeTaskForSession(sessions, 'sess_a.json'), '.trellis/tasks/task-a')
  // Session B resolves task-b
  assert.equal(activeTaskForSession(sessions, 'sess_b.json'), '.trellis/tasks/task-b')
  // Session C (no file) must resolve to null, NOT fallback to global or another session
  assert.equal(activeTaskForSession(sessions, 'sess_c.json'), null)
  // Unbound session resolves to null
  assert.equal(activeTaskForSession(sessions, 'sess_unbound.json'), null)
  // No session specified (fallback/headless) picks global canonical
  assert.equal(activeTaskForSession(sessions, null), '.trellis/tasks/global-task')
})

test('createTaskRecord with sessionId writes ONLY the session file and does not clobber other sessions', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-create-session-'))
  try {
    const fs = mockFs(root)
    const sessionsDir = path.join(root, '.trellis', '.runtime', 'sessions')
    mkdirSync(sessionsDir, { recursive: true })

    // Session A already working on Task A
    writeFileSync(
      path.join(sessionsDir, 'sess_a.json'),
      JSON.stringify({ current_task: '.trellis/tasks/feat-08-18-task-a' }),
    )

    // Session B creates Task B
    const res = await createTaskRecord(
      fs,
      root,
      {
        workType: 'feat',
        title: 'Task B',
        mode: 'standard',
        status: 'planning',
        slug: 'feat-08-18-task-b',
      },
      { sessionId: 'sess_b' },
    )

    assert.equal(res.ok, true)
    // Only sess_b.json should be written
    assert.deepEqual(res.sessionFiles, ['sess_b.json'])
    assert.equal(existsSync(path.join(sessionsDir, 'sess_b.json')), true)
    assert.equal(existsSync(path.join(sessionsDir, 'dsh-session.json')), false)

    // Session A pointer must NOT be affected
    const sessionAContent = JSON.parse(readFileSync(path.join(sessionsDir, 'sess_a.json'), 'utf8'))
    assert.equal(sessionAContent.current_task, '.trellis/tasks/feat-08-18-task-a')

    const sessionBContent = JSON.parse(readFileSync(path.join(sessionsDir, 'sess_b.json'), 'utf8'))
    assert.equal(sessionBContent.current_task, '.trellis/tasks/feat-08-18-task-b')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('validateUpdateArgs validates status, mode, title and rejects empty updates', () => {
  // Empty arguments
  assert.equal(validateUpdateArgs({}).ok, false)
  assert.equal(validateUpdateArgs(null).ok, false)

  // Valid updates
  const valid1 = validateUpdateArgs({ status: 'in_progress', stage: 'impl' })
  assert.equal(valid1.ok, true)
  assert.equal(valid1.args.status, 'in_progress')
  assert.equal(valid1.args.stage, 'impl')

  const valid2 = validateUpdateArgs({ mode: 'quick', title: 'New Title', description: 'Updated desc' })
  assert.equal(valid2.ok, true)
  assert.equal(valid2.args.mode, 'quick')
  assert.equal(valid2.args.title, 'New Title')
  assert.equal(valid2.args.description, 'Updated desc')

  // Invalid status
  const invalidStatus = validateUpdateArgs({ status: 'invalid_status' })
  assert.equal(invalidStatus.ok, false)
  assert.match(invalidStatus.error, /status 必须是/)

  // Invalid mode
  const invalidMode = validateUpdateArgs({ mode: 'ultra' })
  assert.equal(invalidMode.ok, false)
  assert.match(invalidMode.error, /mode 必须是/)

  // Empty title string
  const emptyTitle = validateUpdateArgs({ title: '   ' })
  assert.equal(emptyTitle.ok, false)
  assert.match(emptyTitle.error, /title 不能为空字符串/)
})

test('validateCreateArgs rejects planning-stage + in_progress status (write-path hardening)', () => {
  const base = { workType: 'refactor', title: 'T' }
  // the reported defect combination: scan/design are read-only windows
  const resScan = validateCreateArgs({ ...base, status: 'in_progress', stage: 'scan' })
  assert.equal(resScan.ok, false)
  assert.match(resScan.error, /规划型阶段 "scan" 冲突/)
  const resDesign = validateCreateArgs({ ...base, status: 'in_progress', stage: 'design' })
  assert.equal(resDesign.ok, false)
  assert.match(resDesign.error, /规划型阶段 "design" 冲突/)
  // other work types: issue report, feat prd are planning too
  assert.equal(validateCreateArgs({ workType: 'issue', title: 'T', status: 'in_progress', stage: 'report' }).ok, false)
  assert.equal(validateCreateArgs({ workType: 'feat', title: 'T', status: 'in_progress', stage: 'prd' }).ok, false)
  // writable-stage combos stay valid
  assert.equal(validateCreateArgs({ ...base, status: 'in_progress', stage: 'apply' }).ok, true)
  assert.equal(validateCreateArgs({ ...base, status: 'in_progress' }).ok, true)
  assert.equal(validateCreateArgs({ ...base, status: 'planning', stage: 'scan' }).ok, true)
})

test('updateTaskRecord rejects a merged planning-stage + in_progress status', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-update-readonly-'))
  try {
    const fs = mockFs(root)

    // 1. Flipping ONLY status to in_progress while at scan → rejected
    const scanDir = path.join(root, '.trellis', 'tasks', 'refactor-08-19-scan')
    mkdirSync(scanDir, { recursive: true })
    writeFileSync(
      path.join(scanDir, 'task.json'),
      JSON.stringify({
        title: 'Refactor Scan',
        status: 'planning',
        work: { type: 'refactor', mode: 'standard', stage: 'scan' },
      }),
    )
    const resStatusFlip = await updateTaskRecord(fs, root, { slug: 'refactor-08-19-scan', status: 'in_progress' }, {})
    assert.equal(resStatusFlip.ok, false)
    assert.match(resStatusFlip.error, /规划型阶段 "scan" 冲突/)

    // 2. Flipping ONLY stage back to scan while in_progress → rejected
    const applyDir = path.join(root, '.trellis', 'tasks', 'refactor-08-19-apply')
    mkdirSync(applyDir, { recursive: true })
    writeFileSync(
      path.join(applyDir, 'task.json'),
      JSON.stringify({
        title: 'Refactor Apply',
        status: 'in_progress',
        work: { type: 'refactor', mode: 'standard', stage: 'apply' },
      }),
    )
    const resStageFlip = await updateTaskRecord(fs, root, { slug: 'refactor-08-19-apply', stage: 'scan' }, {})
    assert.equal(resStageFlip.ok, false)
    assert.match(resStageFlip.error, /规划型阶段 "scan" 冲突/)

    // 3. Advancing to apply + in_progress together → accepted
    const resAdvance = await updateTaskRecord(
      fs,
      root,
      { slug: 'refactor-08-19-scan', status: 'in_progress', stage: 'apply' },
      {},
    )
    assert.equal(resAdvance.ok, true)
    assert.equal(resAdvance.taskJson.status, 'in_progress')
    assert.equal(resAdvance.taskJson.work.stage, 'apply')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('updateTaskRecord updates fields, validates stage on track, and handles session active task resolution', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-update-test-'))
  try {
    const fs = mockFs(root)
    const taskDir = path.join(root, '.trellis', 'tasks', 'feat-08-19-demo')
    mkdirSync(taskDir, { recursive: true })
    writeFileSync(
      path.join(taskDir, 'task.json'),
      JSON.stringify({
        title: 'Initial Title',
        status: 'planning',
        work: {
          type: 'feat',
          mode: 'standard',
          stage: 'prd',
          execution_lane: 'standard',
        },
      }),
    )

    const sessionsDir = path.join(root, '.trellis', '.runtime', 'sessions')
    mkdirSync(sessionsDir, { recursive: true })
    writeFileSync(
      path.join(sessionsDir, 'sess_test.json'),
      JSON.stringify({ current_task: '.trellis/tasks/feat-08-19-demo' }),
    )

    // 1. Update with invalid stage for feat track -> fail
    const resInvalidStage = await updateTaskRecord(
      fs,
      root,
      { slug: 'feat-08-19-demo', stage: 'invalid_stage' },
      { sessionId: 'sess_test' },
    )
    assert.equal(resInvalidStage.ok, false)
    assert.match(resInvalidStage.error, /stage 不在 feat 轨道上/)

    // 2. Update status and stage with explicit slug
    const resValid = await updateTaskRecord(
      fs,
      root,
      {
        slug: 'feat-08-19-demo',
        status: 'in_progress',
        stage: 'impl',
        title: 'Updated Title',
        mode: 'quick',
        description: 'New Description',
      },
      { sessionId: 'sess_test' },
    )
    assert.equal(resValid.ok, true)
    assert.equal(resValid.slug, 'feat-08-19-demo')
    assert.equal(resValid.taskJson.title, 'Updated Title')
    assert.equal(resValid.taskJson.status, 'in_progress')
    assert.equal(resValid.taskJson.work.stage, 'impl')
    assert.equal(resValid.taskJson.work.mode, 'quick')
    assert.equal(resValid.taskJson.work.execution_lane, 'quick')
    assert.equal(resValid.taskJson.description, 'New Description')

    // Verify task.json written on disk
    const saved = JSON.parse(readFileSync(path.join(taskDir, 'task.json'), 'utf8'))
    assert.equal(saved.title, 'Updated Title')
    assert.equal(saved.status, 'in_progress')
    assert.equal(saved.work.stage, 'impl')

    // 3. Update with omitted slug (resolves from session pointer)
    const resAutoSlug = await updateTaskRecord(
      fs,
      root,
      { stage: 'review' },
      { sessionId: 'sess_test' },
    )
    assert.equal(resAutoSlug.ok, true)
    assert.equal(resAutoSlug.slug, 'feat-08-19-demo')
    assert.equal(resAutoSlug.taskJson.work.stage, 'review')

    // 4. Update non-existent task
    const resNotFound = await updateTaskRecord(
      fs,
      root,
      { slug: 'feat-08-19-nonexistent', status: 'completed' },
      { sessionId: 'sess_test' },
    )
    assert.equal(resNotFound.ok, false)
    assert.match(resNotFound.error, /任务不存在/)

    // 5. Update with omitted slug when session has no active task
    const resNoActive = await updateTaskRecord(
      fs,
      root,
      { status: 'completed' },
      { sessionId: 'sess_other' },
    )
    assert.equal(resNoActive.ok, false)
    assert.match(resNoActive.error, /未指定 slug 且当前 session 未绑定任何活动任务/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('updateTaskRecord and archiveTaskRecord enforce git cleanliness in git repo', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-guard-test-'))
  const { execFileSync } = await import('node:child_process')
  try {
    try {
      execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' })
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root, stdio: 'ignore' })
      execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: root, stdio: 'ignore' })
    } catch (e) {
      if (e.code === 'EPERM') return // Skip in sandboxed environments where child process spawn is restricted
      throw e
    }

    const fs = mockFs(root)
    const resCreate = await createTaskRecord(fs, root, {
      title: 'Git Guard Test',
      workType: 'feat',
      slug: 'feat-08-20-git-test',
    })
    assert.equal(resCreate.ok, true)

    // Initial commit so repo has a HEAD
    execFileSync('git', ['add', '.'], { cwd: root, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: root, stdio: 'ignore' })

    const probe = await checkGitCleanliness(root)
    if (!probe.isGitRepo) return // Skip in sandboxed environments where child process spawn output cannot be captured

    // 1. Create a dirty file in working tree
    writeFileSync(path.join(root, 'dirty.js'), 'console.log(1)')

    // 2. updateTaskRecord with status=completed should fail (even if force=true is passed)
    const updateFail = await updateTaskRecord(fs, root, {
      slug: 'feat-08-20-git-test',
      status: 'completed',
      force: true,
    })
    assert.equal(updateFail.ok, false)
    assert.match(updateFail.error, /\[trellis\/git_dirty\]/)
    assert.match(updateFail.error, /dirty\.js/)

    // 3. Commit dirty file so task can be legally completed
    execFileSync('git', ['add', '.'], { cwd: root, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'Commit dirty file'], { cwd: root, stdio: 'ignore' })

    const updateValid = await updateTaskRecord(fs, root, {
      slug: 'feat-08-20-git-test',
      status: 'completed',
    })
    assert.equal(updateValid.ok, true)
    assert.equal(updateValid.taskJson.status, 'completed')

    // 4. Create another dirty file; archiveTaskRecord on dirty repo should fail (even if force=true)
    writeFileSync(path.join(root, 'dirty2.js'), 'console.log(2)')
    const archiveFail = await archiveTaskRecord(fs, root, {
      slug: 'feat-08-20-git-test',
      force: true,
    })
    assert.equal(archiveFail.ok, false)
    assert.match(archiveFail.error, /\[trellis\/git_dirty\]/)

    // 5. Commit dirty2 file; archiveTaskRecord succeeds
    execFileSync('git', ['add', '.'], { cwd: root, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'Commit dirty2'], { cwd: root, stdio: 'ignore' })

    const archiveSuccess = await archiveTaskRecord(fs, root, {
      slug: 'feat-08-20-git-test',
    })
    assert.equal(archiveSuccess.ok, true)

    // 6. Test modified_files verification in updateTaskRecord & archiveTaskRecord
    const root2 = mkdtempSync(path.join(tmpdir(), 'trellis-modified-verify-'))
    try {
      try {
        execFileSync('git', ['init'], { cwd: root2, stdio: 'ignore' })
        execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root2, stdio: 'ignore' })
        execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: root2, stdio: 'ignore' })
      } catch (e) {
        if (e.code === 'EPERM') return
        throw e
      }
      const fs2 = mockFs(root2)
      await createTaskRecord(fs2, root2, {
        title: 'Task 2',
        workType: 'feat',
        slug: 'feat-08-20-task2',
      })
      writeFileSync(path.join(root2, 'real-committed.js'), 'hello')
      execFileSync('git', ['add', '.'], { cwd: root2, stdio: 'ignore' })
      execFileSync('git', ['commit', '-m', 'Commit real file'], { cwd: root2, stdio: 'ignore' })

      // Fails when claiming uncommitted file
      const updateUncommitted = await updateTaskRecord(fs2, root2, {
        slug: 'feat-08-20-task2',
        status: 'completed',
        modified_files: ['not-in-git.js'],
      })
      assert.equal(updateUncommitted.ok, false)
      assert.match(updateUncommitted.error, /\[trellis\/git_uncommitted\]/)
      assert.match(updateUncommitted.error, /not-in-git\.js/)

      // Succeeds when claiming real committed file
      const updateCommitted = await updateTaskRecord(fs2, root2, {
        slug: 'feat-08-20-task2',
        status: 'completed',
        modified_files: ['real-committed.js'],
      })
      assert.equal(updateCommitted.ok, true)
      assert.equal(updateCommitted.taskJson.status, 'completed')
      // gitCheck reflects the scoped check
      assert.equal(updateCommitted.gitCheck.scoped, true)

      // 7. Scoped check during archive: other dirty file exists, but modified_files is clean and committed
      writeFileSync(path.join(root2, 'unrelated-dirty.js'), 'console.log("unrelated")')
      // Global archive fails because unrelated-dirty.js is dirty, with archive wording + guidance
      const archiveGlobalFail = await archiveTaskRecord(fs2, root2, {
        slug: 'feat-08-20-task2',
      })
      assert.equal(archiveGlobalFail.ok, false)
      assert.match(archiveGlobalFail.error, /\[trellis\/git_dirty\]/)
      assert.match(archiveGlobalFail.error, /unrelated-dirty\.js/)
      assert.match(archiveGlobalFail.error, /归档任务前/)
      assert.match(archiveGlobalFail.error, /modified_files/)

      // Scoped archive succeeds with modified_files: ['real-committed.js']
      const archiveScopedSuccess = await archiveTaskRecord(fs2, root2, {
        slug: 'feat-08-20-task2',
        modified_files: ['real-committed.js'],
      })
      assert.equal(archiveScopedSuccess.ok, true)
      assert.equal(archiveScopedSuccess.slug, 'feat-08-20-task2')
      assert.equal(archiveScopedSuccess.gitCheck.scoped, true)
      assert.ok(archiveScopedSuccess.gitCheck.warning)
    } finally {
      rmSync(root2, { recursive: true, force: true })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('modified_files tool descriptions clarify call-time credential (NOT persisted)', () => {
  const indexPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'index.js')
  const source = readFileSync(indexPath, 'utf8')
  // Both trellis_task_update and trellis_task_archive must carry the credential
  // semantics so agents do not expect the field to be persisted into task.json.
  const matches = source.match(/NOT persisted into `task\.json`/g) || []
  assert.ok(matches.length >= 2, `expected >=2 occurrences of NOT persisted, got ${matches.length}`)
  // The output schema for both tools must expose gitCheck.
  assert.ok((source.match(/gitCheck:/g) || []).length >= 2, 'expected gitCheck in both tool output schemas')
})

// ---------------------------------------------------------------------------
// Parent-child support (S1 field, S2 normalization, S3 status cascade)
// ---------------------------------------------------------------------------

test('validateParentSlug accepts absent/null and valid slugs, rejects . / .. / empty / off-charset', () => {
  assert.deepEqual(validateParentSlug(undefined), { ok: true, parentSlug: null })
  assert.deepEqual(validateParentSlug(null), { ok: true, parentSlug: null })
  assert.deepEqual(validateParentSlug('  feat-08-18-parent  '), { ok: true, parentSlug: 'feat-08-18-parent' })
  for (const bad of ['', '   ', '.', '..', '../escape', 'a/b', 'a\\b', 123, {}, true]) {
    assert.equal(validateParentSlug(bad).ok, false, `should reject ${String(bad)}`)
  }
})

test('parentSlug writes through create/update, clears with null, and rejects illegal values', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-parentslug-'))
  const childSlug = 'feat-08-18-child'
  const childJsonPath = path.join(root, '.trellis', 'tasks', childSlug, 'task.json')
  try {
    const fs = mockFs(root)

    const vCreate = validateCreateArgs({ workType: 'feat', title: 'Child', parentSlug: 'feat-08-18-parent' })
    assert.equal(vCreate.ok, true)
    assert.equal(vCreate.args.parentSlug, 'feat-08-18-parent')
    assert.equal(validateCreateArgs({ workType: 'feat', title: 'Child', parentSlug: '..' }).ok, false)

    const created = await createTaskRecord(fs, root, { ...vCreate.args, slug: childSlug })
    assert.equal(created.ok, true)
    assert.equal(created.taskJson.parentSlug, 'feat-08-18-parent')
    assert.equal(JSON.parse(readFileSync(childJsonPath, 'utf8')).parentSlug, 'feat-08-18-parent')

    // An unrelated field update must preserve the parent link.
    const kept = await updateTaskRecord(fs, root, { slug: childSlug, title: 'Child v2' })
    assert.equal(kept.ok, true)
    assert.equal(kept.taskJson.parentSlug, 'feat-08-18-parent')

    // Explicit null clears it (key is removed — absence is equivalent to null).
    const vUpdate = validateUpdateArgs({ slug: childSlug, parentSlug: null })
    assert.equal(vUpdate.ok, true)
    assert.equal(vUpdate.args.parentSlug, null)
    const cleared = await updateTaskRecord(fs, root, vUpdate.args)
    assert.equal(cleared.ok, true)
    assert.equal(Object.hasOwn(JSON.parse(readFileSync(childJsonPath, 'utf8')), 'parentSlug'), false)

    for (const bad of ['', '.', '..', '../escape', 'a/b', 42]) {
      assert.equal(validateUpdateArgs({ slug: childSlug, parentSlug: bad }).ok, false, `should reject ${String(bad)}`)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('readTask always emits parentSlug: null for legacy and malformed values', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-readtask-parent-'))
  try {
    const fs = mockFs(root)
    const mk = (slug, extra) => {
      const dir = path.join(root, '.trellis', 'tasks', slug)
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        path.join(dir, 'task.json'),
        JSON.stringify({ title: slug, status: 'planning', work: { type: 'feat', stage: 'prd' }, ...extra }),
      )
      return { name: slug, target: { targetKey: dir } }
    }
    const withParent = await readTask(fs, mk('feat-08-18-with', { parentSlug: 'feat-08-18-root' }), { month: null, archived: false })
    assert.equal(withParent.parentSlug, 'feat-08-18-root')
    const legacy = await readTask(fs, mk('feat-08-18-legacy', {}), { month: null, archived: false })
    assert.equal(legacy.parentSlug, null)
    const malformed = await readTask(fs, mk('feat-08-18-malformed', { parentSlug: 123 }), { month: null, archived: false })
    assert.equal(malformed.parentSlug, null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('normalizeParentLinks downgrades self / dangling / cycle but keeps archived parent links', () => {
  const tasks = [
    { slug: 'root', parentSlug: null, archived: false },
    { slug: 'child-ok', parentSlug: 'root', archived: false },
    { slug: 'self', parentSlug: 'self', archived: false },
    { slug: 'dangling', parentSlug: 'missing-parent', archived: false },
    { slug: 'archived-parent', parentSlug: 'root', archived: true },
    { slug: 'child-of-archived', parentSlug: 'archived-parent', archived: false },
    { slug: 'cycle-a', parentSlug: 'cycle-b', archived: false },
    { slug: 'cycle-b', parentSlug: 'cycle-a', archived: false },
    { slug: 'child-of-cycle', parentSlug: 'cycle-a', archived: false },
  ]
  const by = Object.fromEntries(normalizeParentLinks(tasks).map((t) => [t.slug, t]))
  assert.equal(by['child-ok'].parentSlug, 'root', 'legal relation passes through unchanged')
  assert.equal(by['root'].parentSlug, null)
  assert.equal(by['self'].parentSlug, null)
  assert.equal(by['dangling'].parentSlug, null)
  // PRD D2: archived parent stays linked (parent is still in bySlug), so the
  // child follows the parent into the archive group instead of being cut loose.
  assert.equal(by['child-of-archived'].parentSlug, 'archived-parent')
  assert.equal(by['archived-parent'].parentSlug, 'root')
  assert.equal(by['cycle-a'].parentSlug, null)
  assert.equal(by['cycle-b'].parentSlug, null)
  assert.equal(by['child-of-cycle'].parentSlug, null)
  assert.equal(tasks[5].parentSlug, 'archived-parent', 'input cache records must not be mutated')
})

test('buildBoard keeps an archived parent link so the child follows its parent group', async () => {
  clearArchiveCache()
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-board-archived-parent-'))
  const parentSlug = 'feat-08-18-archived-parent'
  const childSlug = 'feat-08-18-archived-child'
  try {
    const fs = mockFs(root)
    const archivedDir = path.join(root, '.trellis', 'tasks', 'archive', '2025-08', parentSlug)
    mkdirSync(archivedDir, { recursive: true })
    writeFileSync(
      path.join(archivedDir, 'task.json'),
      JSON.stringify({ title: 'Archived parent', status: 'completed', work: { type: 'feat', stage: 'finish' } }),
    )
    const childDir = path.join(root, '.trellis', 'tasks', childSlug)
    mkdirSync(childDir, { recursive: true })
    writeFileSync(
      path.join(childDir, 'task.json'),
      JSON.stringify({ title: 'Child', status: 'in_progress', work: { type: 'feat', stage: 'impl' }, parentSlug }),
    )

    const board = await buildBoard(fs, root, undefined)
    assert.equal(board.tasks.length, 2, 'both parent and child must be present')
    const by = Object.fromEntries(board.tasks.map((t) => [t.slug, t]))
    assert.equal(by[parentSlug].archived, true, 'parent is archived')
    assert.equal(by[parentSlug].parentSlug, null)
    assert.equal(by[childSlug].archived, false, 'child is active')
    assert.equal(by[childSlug].parentSlug, parentSlug, 'child must stay linked to its archived parent (D2)')
  } finally {
    clearArchiveCache()
    rmSync(root, { recursive: true, force: true })
  }
})

test('buildBoard normalizes invalid links, keeps every card, and has no write side effect', async () => {
  clearArchiveCache()
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-board-parent-'))
  const childSlug = 'feat-08-18-board-child'
  try {
    const fs = mockFs(root)
    const mkTask = (slug, parentSlug) => {
      const dir = path.join(root, '.trellis', 'tasks', slug)
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        path.join(dir, 'task.json'),
        JSON.stringify({
          title: slug,
          status: 'planning',
          work: { type: 'feat', stage: 'prd' },
          ...(parentSlug ? { parentSlug } : {}),
        }),
      )
      return dir
    }
    const parentDir = mkTask('feat-08-18-board-parent', null)
    const childDir = mkTask(childSlug, 'feat-08-18-board-parent')
    const selfDir = mkTask('feat-08-18-board-self', 'feat-08-18-board-self')
    const before = [parentDir, childDir, selfDir].map((d) => readFileSync(path.join(d, 'task.json'), 'utf8'))

    const board = await buildBoard(fs, root, undefined)
    assert.equal(board.tasks.length, 3, 'no card may be dropped by normalization')
    const by = Object.fromEntries(board.tasks.map((t) => [t.slug, t]))
    assert.equal(by['feat-08-18-board-parent'].parentSlug, null)
    assert.equal(by[childSlug].parentSlug, 'feat-08-18-board-parent')
    assert.equal(by['feat-08-18-board-self'].parentSlug, null)

    const after = [parentDir, childDir, selfDir].map((d) => readFileSync(path.join(d, 'task.json'), 'utf8'))
    assert.deepEqual(after, before, 'buildBoard must be pure-read')
  } finally {
    clearArchiveCache()
    rmSync(root, { recursive: true, force: true })
  }
})

test('cascadeParentStatus promotes parent to in_progress through the stage gate', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-cascade-ip-'))
  const parentSlug = 'feat-08-18-cascade-parent'
  try {
    const fs = mockFs(root)
    const parentDir = path.join(root, '.trellis', 'tasks', parentSlug)
    mkdirSync(parentDir, { recursive: true })
    writeFileSync(
      path.join(parentDir, 'task.json'),
      JSON.stringify({ title: 'Parent', status: 'planning', work: { type: 'feat', stage: 'prd' } }),
    )
    const childDir = path.join(root, '.trellis', 'tasks', 'feat-08-18-cascade-child')
    mkdirSync(childDir, { recursive: true })
    writeFileSync(
      path.join(childDir, 'task.json'),
      JSON.stringify({
        title: 'Child',
        status: 'in_progress',
        work: { type: 'feat', stage: 'impl' },
        parentSlug,
      }),
    )

    const res = await cascadeParentStatus(fs, root, 'feat-08-18-cascade-child')
    assert.equal(res.ok, true)
    assert.equal(res.changed, true)
    assert.equal(res.parentSlug, parentSlug)
    assert.equal(res.status, 'in_progress')
    const parent = JSON.parse(readFileSync(path.join(parentDir, 'task.json'), 'utf8'))
    assert.equal(parent.status, 'in_progress')
    assert.equal(parent.work.stage, TRACKS.feat.in_progress)
    assert.equal(stagePhase('feat', parent.work.stage), 'in_progress', 'stage gate must pass')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('cascadeParentStatus completes parent with gate-passing steps when all siblings are completed', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-cascade-done-'))
  const parentSlug = 'issue-08-18-cascade-parent'
  try {
    const fs = mockFs(root)
    const parentDir = path.join(root, '.trellis', 'tasks', parentSlug)
    mkdirSync(parentDir, { recursive: true })
    writeFileSync(
      path.join(parentDir, 'task.json'),
      JSON.stringify({
        title: 'Parent',
        status: 'in_progress',
        work: { type: 'issue', stage: 'fix' },
        steps: [{ id: 'old', title: 'old pending step', status: 'pending', verification: 'human' }],
      }),
    )
    for (const slug of ['issue-08-18-child-a', 'issue-08-18-child-b']) {
      const dir = path.join(root, '.trellis', 'tasks', slug)
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        path.join(dir, 'task.json'),
        JSON.stringify({ title: slug, status: 'completed', work: { type: 'issue', stage: 'fix-note' }, parentSlug }),
      )
    }

    const res = await cascadeParentStatus(fs, root, 'issue-08-18-child-a')
    assert.equal(res.ok, true)
    assert.equal(res.changed, true)
    const parent = JSON.parse(readFileSync(path.join(parentDir, 'task.json'), 'utf8'))
    assert.equal(parent.status, 'completed')
    assert.equal(parent.steps.length, TRACKS.issue.stages.length)
    for (const step of parent.steps) {
      assert.equal(step.status, 'completed')
      assert.equal(step.verification, 'none')
      assert.equal(step.verified, true)
    }
    assert.equal(checkStepsCompletion(parent.steps).ok, true, 'steps gate must pass')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('cascadeParentStatus does not rewrite steps of an already completed parent', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-cascade-stable-steps-'))
  const parentSlug = 'issue-08-18-stable-parent'
  try {
    const fs = mockFs(root)
    const parentDir = path.join(root, '.trellis', 'tasks', parentSlug)
    mkdirSync(parentDir, { recursive: true })
    // Hand-written, gate-passing steps that carry manual verification evidence.
    const manualSteps = [
      { id: 'manual-1', title: 'human step', status: 'completed', verification: 'human', verified: true, note: 'signed off' },
      { id: 'manual-2', title: 'another', status: 'completed', verification: 'none', verified: true },
    ]
    writeFileSync(
      path.join(parentDir, 'task.json'),
      JSON.stringify({
        title: 'Parent',
        status: 'completed',
        work: { type: 'issue', stage: 'fix-note' },
        description: 'before',
        steps: manualSteps,
      }),
    )
    const childSlug = 'issue-08-18-stable-child'
    const childDir = path.join(root, '.trellis', 'tasks', childSlug)
    mkdirSync(childDir, { recursive: true })
    writeFileSync(
      path.join(childDir, 'task.json'),
      JSON.stringify({ title: 'Child', status: 'completed', work: { type: 'issue', stage: 'fix-note' }, parentSlug }),
    )

    // Simulate a later, unrelated update of the child, then the cascade hook.
    const childJson = JSON.parse(readFileSync(path.join(childDir, 'task.json'), 'utf8'))
    childJson.description = 'unrelated later edit'
    writeFileSync(path.join(childDir, 'task.json'), JSON.stringify(childJson))
    const res = await cascadeParentStatus(fs, root, childSlug)

    assert.equal(res.ok, true)
    assert.equal(res.changed, false, 'already completed parent must not be written again')
    const parent = JSON.parse(readFileSync(path.join(parentDir, 'task.json'), 'utf8'))
    assert.deepEqual(parent.steps, manualSteps, 'manual verification evidence must be preserved')
    assert.equal(parent.description, 'before')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('cascadeParentStatus skips an archived parent and a self-referencing child', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'trellis-cascade-skip-'))
  try {
    const fs = mockFs(root)
    const archivedParent = path.join(root, '.trellis', 'tasks', 'archive', '2025-08', 'feat-08-18-archived')
    mkdirSync(archivedParent, { recursive: true })
    const archivedJson = JSON.stringify({ title: 'Archived', status: 'in_progress', work: { type: 'feat', stage: 'impl' } })
    writeFileSync(path.join(archivedParent, 'task.json'), archivedJson)

    const childDir = path.join(root, '.trellis', 'tasks', 'feat-08-18-child-of-archived')
    mkdirSync(childDir, { recursive: true })
    writeFileSync(
      path.join(childDir, 'task.json'),
      JSON.stringify({ title: 'Child', status: 'in_progress', work: { type: 'feat', stage: 'impl' }, parentSlug: 'feat-08-18-archived' }),
    )
    const skipped = await cascadeParentStatus(fs, root, 'feat-08-18-child-of-archived')
    assert.equal(skipped.changed, false)
    assert.match(skipped.reason, /archived/)
    assert.equal(readFileSync(path.join(archivedParent, 'task.json'), 'utf8'), archivedJson, 'archived parent untouched')

    const selfDir = path.join(root, '.trellis', 'tasks', 'feat-08-18-self-parent')
    mkdirSync(selfDir, { recursive: true })
    const selfJson = JSON.stringify({ title: 'Self', status: 'planning', work: { type: 'feat', stage: 'prd' }, parentSlug: 'feat-08-18-self-parent' })
    writeFileSync(path.join(selfDir, 'task.json'), selfJson)
    const selfRes = await cascadeParentStatus(fs, root, 'feat-08-18-self-parent')
    assert.equal(selfRes.changed, false)
    assert.equal(readFileSync(path.join(selfDir, 'task.json'), 'utf8'), selfJson, 'self reference must not rewrite')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('trellis_task_update handler mounts cascadeParentStatus before summary refresh', () => {
  const indexPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'index.js')
  const source = readFileSync(indexPath, 'utf8')
  const updateIdx = source.indexOf("name: 'trellis_task_update'")
  const cascadeIdx = source.indexOf('await cascadeParentStatus(')
  assert.ok(updateIdx > 0 && cascadeIdx > 0)
  assert.ok(cascadeIdx > updateIdx, 'cascade must live inside the trellis_task_update handler')
  const afterUpdate = source.slice(updateIdx)
  const invalidateIdx = afterUpdate.indexOf('invalidateSummary(sessionId)')
  assert.ok(invalidateIdx > 0 && afterUpdate.indexOf('await cascadeParentStatus(') < invalidateIdx, 'cascade must run before cache invalidation')
})

test('parentSlug tool schemas accept null/string via oneOf and reject numbers', () => {
  const schema = { parentSlug: { oneOf: [{ type: 'string' }, { type: 'null' }] } }
  assert.deepEqual(validateArgs(schema, { parentSlug: null }), [], 'null must clear the pointer')
  assert.deepEqual(validateArgs(schema, { parentSlug: 'feat-08-18-parent' }), [], 'string must be accepted')
  assert.notDeepEqual(validateArgs(schema, { parentSlug: 123 }), [], 'numbers must be rejected')

  // Tie the test to the real schemas: both create/update declarations must use
  // oneOf so a future revert to `type: 'string'` (which rejects null) is caught.
  const indexPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'index.js')
  const source = readFileSync(indexPath, 'utf8')
  const declarations = [...source.matchAll(/parentSlug:\s*\{([^\n]*)\}/g)].map((m) => m[1])
  assert.equal(declarations.length, 2, 'create + update tool schemas each declare parentSlug')
  for (const decl of declarations) {
    assert.match(decl, /oneOf/, 'parentSlug schema must accept both string and null')
    assert.match(decl, /type:\s*'null'/, 'parentSlug schema must include the null branch')
  }
})
