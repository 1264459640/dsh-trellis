# Feature PRD — 增强父子任务支持

## 背景

`work-types.md` 早已写下「goal/长程用 parent+child task」的概念，但代码里没有任何字段、解析器或 UI 支撑。用户需要把父子关系真正落地：数据层能识别关系，UI 据此展示层级、折叠，并让子任务状态真写回父任务。当前看板把所有任务视为平级。

## 已确认决策（用户拍板，阻塞项已清零）

- **D1 单父指针**：`task.json` 顶层字段 `parentSlug`（字符串或 null），子记父、父的子列表由看板聚合派生。不做多父/图、不做父持 children 列表的双写。
- **D2 打破分组，子任务跟随父任务**：子任务始终显示在父任务下方（无论子自身 phase），父子相邻、树完整；父在哪组子随父进该组，父进归档组时子一并进入（归档组默认折叠）。
- **D3 去掉专门跳转按钮**：树化后子任务就在父下方、可见可点，现有"点任务行 → `onSelect` + `scrollIntoView`"（`client.js` 1936–1965）已提供定位，不再造重复交互，避开嵌套按钮约束。
- **D4 默认折叠（浮层 + 大看板都支持）**：按父 slug 分键记折叠状态，沿用 `doneOpen` 的 aria 契约（phrasing-only 按钮、`role=group`、`aria-controls`、搜索强制展开且点击早退）。默认含所有「有直接子节点」的父（含多层链的中间父），全链默认折叠。
- **D5 状态级联 = 真写回 task.json**：子任务任一进行中 → 父写 `status=in_progress`；全部子任务完成 → 父写 `status=completed`。触发点唯一：`trellis_task_update` 成功后；`buildBoard` 纯读、不放写副作用。
- **D6 按父类型写 steps 过门禁**：级联写回父 completed 时，按父的 `workType` 重写一套完成态 steps（全部 `status=completed`、`verification:'none'`、`verified:true`），使 `checkStepsCompletion` 正经通过，不跳过门禁。写 in_progress 时同步把父 `work.stage` 推进到该类型轨道的第一个 in_progress 阶段（如 feat→impl），过 stage 一致性门禁。父此前已 completed 时不再重写 steps（幂等，保留人工补充的凭证）。
- **D7 归档父不可回写**：父已归档（移入 `archive/` 桶）时级联跳过——归档不可逆，属 Out of Scope。注意：归档父的**链接保留**（D2，子随父进归档组）与归档父**不回写**（D7）不冲突。

> 已知取舍（用户批准设计即确认）：D6 会覆盖父任务原有 steps 记录（含其中的人工验收凭证），以换取"子任务全完成→父自动完成"必达成。

> 决策变更（2026-12-02，用户拍板）：归档父子场景以 D2「父进归档组时子随之进入」为准，早前「父归档不可见 → 降级为独立任务」的字面规则作废；级联仍按 D7 跳过归档父。

## 范围

### In Scope
1. **数据层**：`task.json` 加 `parentSlug`，创建/更新/读取/看板下发全链路；旧任务 null 兜底，向下兼容。
2. **解析器不变量**：自引用、环、悬空引用（父**不存在**）降级为「独立任务」，不进树、不丢卡、不递归；**归档父仍在 board 内（active 与 archive 两棵树合并），链接保留**，子随父进归档组（D2）。
3. **UI 链式样式**：浮层与大看板中，子任务跟随父任务、相对父缩进，竖线连接线表达层级；不新增彩色徽章。
4. **UI 折叠**：子任务默认折叠，点父展开/收起，按父 slug 分键，多父互不干扰。
5. **状态级联真写回**：按 D5/D6/D7 实现。
6. **双语与可测试**：新增 zh/en 文案；数据层与 UI 层补测试。

### Out of Scope
- 多父/图结构、祖先链面包屑、看板内直接增删改父子关系。
- 专门跳转按钮 / 打开 task.json / 注入 @ token（D3 明确去掉）。
- 归档父任务的**级联回写**（D7）；父在归档组时的父子链接保留属 In Scope（D2）。
- 三套 mod 与 MCP 的完整 UI 联动（本期只同步类型不丢字段）。
- 级联写回时对父原有 steps / 人工验收凭证的保留（D6 已知取舍）。

## 验收标准

### 数据层
- [ ] `trellis_task_create`/`update` 可写入、更新、清除 `parentSlug`（工具 schema 须接受 null）；旧任务读取正常，下发 `null`（非 `undefined`，lossless）。
- [ ] `parentSlug` 校验拒绝 `.`、`..` 与非 slug 字符集（防路径穿越）。
- [ ] 自引用、环、悬空引用（父不存在）在看板中降级为独立任务：不报错、不丢卡、不无限递归；归档父链接保留、子随父。
- [ ] 子任务转 in_progress → 父 `status=in_progress` 且 `work.stage` 推进到该类型首个 in_progress 阶段（过 stage 门禁）。
- [ ] 子任务全部 completed → 父 `status=completed`，父 steps 被重写为完成态且 `checkStepsCompletion` 通过（过 steps 门禁）；父已 completed 时不再重写。
- [ ] 归档父任务的级联被跳过；写回只发生在 `trellis_task_update` 之后，读路径无写副作用。
- [ ] 级联写回后相关缓存（session summary / chip）刷新。

### UI 层
- [ ] 浮层与大看板中，子任务跟随父任务显示、相对父缩进并有竖线连接线（树完整、父子相邻）；多层链中每个有子的父（含中间父）都默认折叠，孙任务不越过未展开的中间父提前显示。
- [ ] 父在"进行中"组时子同组显示；父进"归档"组时子随之进入。
- [ ] 子任务默认折叠；点父展开/收起；按父 slug 分键，多父互不干扰。
- [ ] 折叠按钮仅含 phrasing content、展开体 `role=group` 且按钮 `aria-controls` 指向其 id；搜索强制展开且点击早退；隐藏子任务不进键盘导航。
- [ ] 层级文本/连接线用现有 TB token，light/dark 对比度 ≥4.5:1，不新增彩色徽章；交互态进 `TW_CSS`。
- [ ] zh/en 双字典齐全。

### 工程
- [ ] `lib/types/index.d.ts` 与 claude mod 类型声明同步 `parentSlug`，TS 编译通过；mod board atom shape tag 随契约升级。
- [ ] 数据层与 UI 层测试全绿；既有 theme/polish/portal/chip-refresh 测试不回归。

## 约束与风险
- lossless JSON：可选字段一律 `null` 兜底，禁 `undefined`。
- 安全：`parentSlug` 过 `SLUG_CHARSET` 且拒 `..`。
- 缓存失效：归档 bucket 缓存 + 级联写回后需刷新 session summary / chip 缓存。
- git 洁净门禁：级联 completed 走内部直写时不再跑 git 洁净检查（否则易被无关改动卡住）——这是 D6 覆盖 steps 的配套取舍。
- 多消费端：DSH Web + 三套 mod + MCP 共用 payload，类型声明漏改会丢字段或编译失败。
- bundle 单文件：`lib/client.js` 为打包产物，源码不在仓库内，测试含源码正则断言。
- 只读规划期：方案获批前禁止改业务代码。

## 相关代码/文档
- 规范：`.trellis/spec/trellis-workflow/{task-engine,web-ui}/index.md`、`.trellis/spec/claude-trellis/board-mod/index.md`
- 数据层：`lib/task.js`（buildTaskJson 340-358、validateCreateArgs 397-452、createTaskRecord 566、checkStepsCompletion 273-303、validateUpdateArgs 784-853、updateTaskRecord 866，门禁 923-931/972-983）、`lib/board.js`（readTask 77-186 phase:156、buildBoard 200-330）、`lib/state.js`（SLUG_CHARSET 29、validateSlug 165-217、stagePhase 69-78、phaseForTask 91-102、TRACKS）
- 写入触发：`lib/index.js` trellis_task_update handler 970-1050（写后 invalidateSummary/refreshSessionSummary 1003-1006）
- UI 层（`lib/client.js`）：isRunning/isDone(1125-1127)、KanbanTaskItem(1824-1927)、KanbanBoard(1936-2026)、KanbanExpandedModal(2502-2842)、groups(2550-2554)、row()(2613-2673)、doneOpen 折叠(2507/2793-2825)、TB(1074-1123)、TW_CSS(1192-1242)、zh/en(71-228/229+)
- 测试：`test/index.test.js`、`test/client-theme.test.js`、`test/client-polish.test.js`、`test/client.test.js`、`test/client-portal.test.js`、`test/client-chip-refresh.test.js`
