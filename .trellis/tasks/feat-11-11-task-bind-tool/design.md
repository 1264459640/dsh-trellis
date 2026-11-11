# Feature Design

status: approved   # draft | approved
execution_lane: standard   # quick | standard

## 目标与非目标

### 目标（Goals）

1. 模型可通过 `trellis_task_bind` 把**本会话**绑定到项目里**已存在**的任务，绑定后面包屑/阶段/Web 徽标当轮立即生效。
2. 模型可通过 `trellis_task_unbind` 解绑回 `no_task`，从而打通"解绑 → `trellis_task_skip`"路径。
3. 绑定写入与 Web bind 路由共用 `bindTaskPointer` / `unbindTaskPointer`，不复制写指针逻辑。
4. 只读授权策略与新工具一致：`undecided` 可用、`planning` 裁剪。

### 非目标（Non-goals）

- 不做任务列表/搜索工具（模型用 `read`/`glob` 直读 `.trellis/tasks/*/task.json`）。
- 不改 Web 看板/徽标 UI、不改 bind 路由行为、不引入"切换任务即迁移产物"之类的派生语义。
- 不绑定归档任务、不支持跨项目绑定、不修改 `task.json` 内容（绑定只写会话指针）。

## 需求拆解与实现方案

### 涉及模块与边界

| 文件 | 改动 |
|---|---|
| `lib/task.js` | 新增 `bindSessionToExistingTask(dshFs, root, sessionId, slug, opts)`：slug 安全校验 → task.json 读取 → 状态校验 → 复用 `bindTaskPointer` 写本会话指针。纯逻辑 + 既有写路径，可脱离宿主 ctx 单测。 |
| `lib/index.js` | 注册两个 host 工具：`trellis_task_bind`（`slug` + 可选 `cwd`）、`trellis_task_unbind`（可选 `cwd`）；沿用 create/skip 的 cwd→allowlist→sandboxPolicy→sessionId 解析与摘要刷新范式。 |
| `lib/readonly.js` | `PLANNING_TRIM` 增补 bind/unbind；`UNDECIDED_TRIM` 不变；`readonlyInstructionFor('undecided')` 文案补"或绑定一个已有任务"。 |
| `README.md` / `README_EN.md` | 工具清单与只读裁剪表补两个工具。 |
| `.trellis/spec/trellis-workflow/task-engine/index.md` | 约定 4 的工具清单同步。 |
| `test/task-binding.test.js` / `test/readonly.test.js` | 走真实注册工具与 `applyReadonlyPolicy` 的回归。 |

### 核心数据流与逻辑拆解

```text
trellis_task_bind(slug, cwd?)
  → normalizePath(cwd || 会话 header.cwd)
  → matchAllowlist(...) —— 未命中直接返回错误，绝不从参数取 root
  → sessionId = exec.agent.session.id（缺省时回退 canonical 指针，与 create 一致）
  → sandboxPolicy = ctx.sandboxPolicy.resolve({ session })（ctx.fs 不隔离时为 undefined）
  → bindSessionToExistingTask(fs, root, sessionId, slug)
       ├─ slug 字符集 /^[A-Za-z0-9._-]{1,120}$/
       ├─ path.relative(tasksDir, path.join(tasksDir, slug)) === slug   // 拒绝 .. 与分隔符
       ├─ resolve + stat .trellis/tasks/<slug>/task.json → 不存在即报错（不写盘）
       ├─ 解析 task.json；status === 'completed' → 报错（完成/归档任务只读）
       └─ bindTaskPointer(...)  // 只写本会话指针，writePointerFile 自动清 skipped
  → invalidateSummary(sessionId) + refreshSessionSummary(...)   // 以实际指针为准
  → 返回 { ok, project, slug, taskDir, title, status, workType, stage, phase, sessionFile }

trellis_task_unbind(cwd?)
  → 同样的 root / sessionId / sandboxPolicy 解析
  → unbindTaskPointer(...)  // current_task: null，保留 last_seen_at 等平台字段
  → invalidateSummary + refreshSessionSummary
  → 返回 { ok, project, sessionFile, currentTask: null }
```

失败路径的顺序保证：**所有校验先于写盘**，非法 slug / 不存在 / completed 一律零写入。

### 契约变更

新增两个模型侧工具（`output.schema` 均 `additionalProperties: false`，可选字段用 `oneOf:[type,null]`，禁止 `undefined`）：

```text
trellis_task_bind
  params: { slug: string(required), cwd?: string }
  output: { ok: boolean, error: string|null, project: string|null, slug: string|null,
            taskDir: string|null, title: string|null, status: string|null,
            workType: string|null, stage: string|null, phase: string|null,
            sessionFile: string|null }

trellis_task_unbind
  params: { cwd?: string }
  output: { ok: boolean, error: string|null, project: string|null,
            sessionFile: string|null, currentTask: null }
```

行为契约：

- 绑定成功 = 本会话指针 `current_task=".trellis/tasks/<slug>"` 且 `skipped:false`（由 `writePointerFile` 既有语义保证）。
- 允许绑定 `planning` / `in_progress` 任务；拒绝 `completed`（含"归档任务因不在 `tasks/` 下自然不存在"）。
- 工具描述里写明"切换本会话的活动任务会改变后续 `trellis_artifact_update` 的默认落点，调用前先与用户确认"。
- 无 sessionId 时沿用 create 的 canonical 回退（DSH 宿主恒有 sessionId，回退仅为单测/兼容路径）。

### 关键技术选型与取舍

- **校验 + 写入收敛到 `lib/task.js` 一个函数**：安全关键判断（穿越/存在性/completed）紧邻写指针路径，工具与测试共用同一实现；路由保持原样（PRD 要求不改路由），避免两处规则漂移。
- **不抽公共 host 工具上下文 helper**：现有 create/skip/update/archive 各自内联 cwd/policy/sessionId 解析，本轮只在两个新工具内联同样 8 行，不顺手重构存量代码（KISS，最小 diff）。
- **不做 `trellis_task_list`**：模型已有 `read`/`glob`；加列表工具会引入分页/过滤等假想需求。
- **`planning` 期裁剪 bind**：否则模型可把规划期会话切到 `in_progress` 任务绕过只读窗口；代价是规划期换任务需用户点 UI，属有意取舍。
- **unbind 独立成工具而非 `bind(null)`**：参数 schema 不需要 `oneOf` 复杂联合，工具语义与错误信息更直白。

## 验证计划

1. **定向单测**（`node --test test/task-binding.test.js test/readonly.test.js`）：
   - AC1：先 `createTaskRecord` 种子任务 A/B，`trellis_task_bind` 绑定 A → 返回 slug/title/phase，指针与 `task-state` 摘要均为 A；
   - AC2：不存在 slug、`..`、含 `/`、超长 → 全部 `ok:false`，且 `fs` 无任何 `writeText` 调用（用内存 fs 的写计数断言）；
   - AC3：`status=completed` → `ok:false`，指针不变；
   - AC4：`trellis_task_unbind` → 摘要 `no-task`、平台字段保留、随后 `trellis_task_skip` 成功；
   - AC5：`UNDECIDED_TRIM` 不含 bind/unbind、`PLANNING_TRIM` 含二者，`applyReadonlyPolicy`/`applyReadonlySections` 行为一致。
2. **全量回归**：`node --test`（当前基线 0 fail）。
3. **人工检查（可选）**：重启 DSH 后在 Web 徽标确认绑定切换（静态 Cordis 插件无热重载；离线单测通过不等于用户现有 GUI 已验证，故标注为可选人工项）。
4. 步骤清单在 design 批准后用 `trellis_task_update` 录入：`impl-task-js`、`impl-host-tools`、`readonly-and-docs`、`tests-and-regression`，均 `verification: 'ai'`。

## 风险与回滚

- **风险 1：绑定误改默认产物落点**——绑定改变 `trellis_artifact_update` 默认任务；靠工具描述里的显式提醒 + 成功返回的 slug 可见性缓解。
- **风险 2：只读窗口被绕过**——若 planning 不裁剪 bind，可切到 in_progress 任务逃逸；裁剪集与测试同时落地。
- **风险 3：与路由校验漂移**——工具校验集中在 `lib/task.js`；路由不改，后续若统一也只需改一处。
- **风险 4：并发写**——与 create/bind 路由共用摘要 mutation epoch；绑定结果从实际指针刷新，不缓存操作目标。
- **回滚**：直接 `git revert` 本任务提交；无数据迁移，指针仅 `current_task` 字段变化，旧会话/旧任务不受影响。

## 人审检查点

- [ ] 需求拆解完整，实现方案清晰
- [ ] 设计已获用户确认（status=approved）后再进入实现
