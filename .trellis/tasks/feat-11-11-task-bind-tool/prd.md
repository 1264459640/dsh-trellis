# Feature PRD

## 背景

**用户诉求**：插件目前缺少让模型自行绑定任务的工具，只能由人在 Web UI 上手动绑定。

**现状核对**（证据见文末）：

- 任务绑定只有两个入口：`trellis_task_create`（新建任务并顺带绑定）与 Web 路由 `POST /trellis-workflow/api/bind`（用户点徽标）。
- 模型侧工具集只有 `trellis_state` / `trellis_task_create` / `trellis_task_skip` / `trellis_task_update` / `trellis_task_archive` / `trellis_artifact_update` / `trellis_ui_update`，**没有"绑定已有任务"**。

**为什么现在做**：

1. 新会话（或子代理）接手项目里的存量任务时，`trellis_task_create` 会因"任务已存在"被拒（`lib/task.js:577`），模型无法附着到该任务，只能退化为要求用户手点 UI，或在只读状态下干等。
2. 已绑定会话想回到 `no_task`（例如误绑、想改用跳过流程）也只能靠 UI：`trellis_task_skip` 在已绑定时直接拒绝（`lib/task.js:512`），"先解绑再 skip"在模型侧走不通。

**目标**：给模型两个一等工具——按 slug 绑定已有任务、解绑回 `no_task`——与 Web 路由共用同一底层写指针路径，绑定后面包屑/阶段/Web 徽标立即生效。

## 范围

### In Scope

1. **`trellis_task_bind`**（参数 `slug` 必填、`cwd` 可选）
   - slug 校验：字符集 `/^[A-Za-z0-9._-]{1,120}$/` + 必须为 `.trellis/tasks/` 的直接子段（`path.relative` 校验，拒绝 `..`/分隔符）；
   - 存在性校验：`<root>/.trellis/tasks/<slug>/task.json` 必须存在；
   - 状态校验：拒绝 `status=completed` 的任务（完成/归档任务只读，禁止激活）；
   - 写入复用 `bindTaskPointer`（只写本会话指针，清除 `skipped`）；
   - 绑定成功后 `invalidateSummary` + `refreshSessionSummary`，返回解析后的任务摘要（title/status/workType/stage/phase）。
2. **`trellis_task_unbind`**（参数 `cwd` 可选）
   - 复用 `unbindTaskPointer` 写 `current_task: null`，保留平台字段（`last_seen_at` 等）；
   - 返回解绑后的 `no_task` 状态；供"解绑 → 再 skip"路径使用。
3. **只读裁剪策略**（`lib/readonly.js`）
   - `undecided`：保留 bind/unbind（新会话能附着存量任务）；其余任务写工具维持现裁剪。
   - `planning`：裁剪 bind/unbind（与 create/skip 同属生命周期工具，防止规划期靠"切到 in_progress 任务"绕过只读窗口）。
   - `undecided` 的只读指令文案补一句"或绑定已有任务"。
4. **文档**：README / README_EN 的工具清单与只读裁剪表；`.trellis/spec/trellis-workflow/task-engine/index.md` 约定 4 的工具清单。
5. **测试**：`test/task-binding.test.js`（走真实注册工具路径）、`test/readonly.test.js`（裁剪集与 `tool:` 段落裁剪）。

### Out of Scope

- 不改 Web 看板/徽标 UI（bind 路由与按钮已存在）。
- 不新增 `trellis_task_list`：模型可用 `read`/`glob` 读 `.trellis/tasks/*/task.json`，避免工具面膨胀（YAGNI）。
- 不支持绑定归档任务（`tasks/archive/**` 不接受）、不支持跨项目绑定。
- 不改 `trellis_task_update` 的"更新任务数据 ≠ 切换会话绑定"语义。
- 不改 bind 路由本身的行为。

## 验收标准

- [ ] AC1 绑定成功：项目已有 `tasks/foo` 时调用 `trellis_task_bind {slug:'foo'}` → `ok:true`；本会话指针 `current_task=".trellis/tasks/foo"` 且 `skipped` 被清除；返回 `title/status/stage/phase`；`task-state` 路由摘要立即变为该任务。
- [ ] AC2 拒绝非法/不存在 slug：不存在的 slug → `ok:false` + 明确错误，指针不变；含 `..`、分隔符、超长 slug → 拒绝且不产生任何写盘。
- [ ] AC3 拒绝已完成任务：`status=completed` → `ok:false`（完成/归档任务只读），指针不变。
- [ ] AC4 解绑：`trellis_task_unbind` → `ok:true`，指针 `current_task=null` 且保留原有平台字段；随后 `trellis_task_skip` 可成功；摘要变为 `no-task`。
- [ ] AC5 只读策略：`UNDECIDED_TRIM` 不含 bind/unbind、`PLANNING_TRIM` 含 bind/unbind；`applyReadonlyPolicy`/`applyReadonlySections` 在 undecided 保留、planning 剔除这两个工具及对应 `tool:` 段落。
- [ ] AC6 无回归：`node --test` 全绿；create/update/skip/archive/artifact 的绑定语义（含"更新不切换绑定"）不变。

## 约束与风险

- **工具面膨胀**：只加用户明确要求的 bind/unbind 两个工具，不顺手加 list/switch 等派生能力（YAGNI/KISS）。
- **安全边界**：项目根只来自会话 cwd + allowlist，绝不从工具参数取 root；slug 除字符集外必须做 `path.relative` 直接子段校验（字符集放行 `.`，仅靠正则可被 `..` 穿越）。
- **一致性**：绑定写入必须复用 `bindTaskPointer`/`writePointerFile`，禁止在工具里复制写指针逻辑；绑定后必须失效并刷新摘要，否则徽标陈旧。
- **并发**：与 create、bind 路由共用摘要 mutation epoch；发布绑定结果以实际指针为准，不缓存操作目标。
- **无 sessionId 场景**：工具沿用 create 的回退约定（写 canonical 指针）还是直接拒绝，由 design 定稿；本 PRD 不预设。
- **产品取舍**：planning 期裁剪 bind 意味着规划期换任务只能由用户点 UI——这是有意的只读窗口保护，不是缺陷。

## 相关代码/文档

- `lib/index.js:485-617`（工具注册范式）、`lib/index.js:1166-1217`（bind 路由）、`lib/index.js:1235-1269`（`trellis_ui_update`）
- `lib/task.js:651-674`（`bindTaskPointer`/`unbindTaskPointer`）、`lib/task.js:483-495`（`writePointerFile`）、`lib/task.js:507-517`（skip 拒绝已绑定）
- `lib/readonly.js:29-60`（裁剪集）、`lib/readonly.js:151-167`（只读指令文案）
- `test/task-binding.test.js`、`test/readonly.test.js`
- `README.md` / `README_EN.md` 工具清单与只读裁剪表；`.trellis/spec/trellis-workflow/task-engine/index.md` 约定 4
