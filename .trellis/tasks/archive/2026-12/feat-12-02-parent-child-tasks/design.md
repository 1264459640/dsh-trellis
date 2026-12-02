# Feature Design — 增强父子任务支持

status: approved   # draft | approved
execution_lane: standard   # 跨数据层 + UI 层 + 状态写回 + 多消费端类型

> 需求与全部决策见 `prd.md`（D1–D7 已拍板，阻塞项清零）。本文件只做工程落地拆解。
>
> **决策变更（2026-12-02，用户拍板）**：归档父子场景以 PRD D2「父进归档组时子随之进入」为准；本设计早前「父归档不可见 → 降级为独立任务」的字面规则作废。级联回写仍按 D7 跳过归档父（归档不可逆），两者不冲突。

## 目标与非目标
### 目标（Goals）
- 数据层：`task.json` 增单父字段 `parentSlug`，创建/更新/读取/下发全链路支持，旧任务 null 兜底。
- 解析器：board 产出前规范化非法关系（自引用/环/悬空），统一降级为独立任务；合法的归档父链接保留，子随父分组。
- UI：浮层 + 大看板两视图，子任务跟随父任务缩进成树（竖线连接）、默认折叠、点行选中定位（无专门跳转按钮）。
- 状态级联真写回：子任务状态变化经 `trellis_task_update` 后，把父状态写回 `task.json`（in_progress / completed），按父类型写 steps 过门禁，归档父跳过。

### 非目标（Non-goals）
- 多父/图、祖先链面包屑、专门跳转按钮、看板内直接改父子关系。
- 已归档父任务的级联回写（D7）；父在归档组时的父子链接保留属目标内（D2）。
- 三套 mod 与 MCP 的完整 UI 联动（只同步类型不丢字段）。
- 级联时保留父原有 steps / 人工验收凭证（D6 取舍）；父已处于 completed 时不再重写其 steps。

## 需求拆解与实现方案

### 涉及模块与边界
- **数据层**：`lib/task.js`（parentSlug 写入/校验/更新、级联写回函数）、`lib/board.js`（读取 + 规范化 + 下发）、`lib/state.js`（slug 校验、TRACKS/stagePhase 复用）。
- **写入触发**：`lib/index.js`（`trellis_task_update` handler 成功后调用级联）。
- **类型**：`lib/types/index.d.ts`、`claude-trellis/mod/trellis-board/types/index.d.ts`（同步字段）。
- **UI**：`lib/client.js`（bundle 单文件）：浮层 `KanbanTaskItem`/`KanbanBoard`、大看板 `KanbanExpandedModal`/`row()`、`TW_CSS`/`ensureStyles`、zh/en 字典。
- **测试**：`test/index.test.js`（数据层 + 级联）、`test/client-theme.test.js`（对比度 + 折叠 + 树）、`test/client-polish.test.js`（token）、`test/client.test.js`（嵌套按钮/源码正则）、portal/chip-refresh 回归。

### 核心数据流与逻辑拆解

```text
【写入 parentSlug】
validateCreateArgs/validateUpdateArgs → 校验 parentSlug（slug 正则 + 拒 . / .. + 拒空）
  → createTaskRecord/updateTaskRecord 经 buildTaskJson 写入 task.json（字符串 | null）

【读取下发】
task.json → readTask 读 parentSlug（缺字段/异常 → null，lossless）
  → buildBoard 规范化 pass：自引用 / 父不存在 / 沿 parent 链成环 → parentSlug=null；
      归档父仍在 board 内（active 与 archive 两棵树合并），链接保留 → 子随父进归档组
  → board.tasks 每条带 { ...原字段, parentSlug }（UI 只消费干净数据）

【状态级联真写回】（唯一触发点：trellis_task_update 成功后）
trellis_task_update 写子任务 status 成功
  → cascadeParentStatus(childSlug)：
       parentSlug 无效/归档父 → 跳过（D7）
       读父 task.json + 聚合同父所有兄弟任务状态
       if 任一兄弟 in_progress → 父 status=in_progress
           且 work.stage 推进到 TRACKS[type].in_progress（首个可写阶段，过 stage 一致性门禁）
       else if 全部兄弟 completed → 父 status=completed
           且仅当父此前非 completed 时按 workType 重写 steps 为完成态
           （全 completed / verification:none / verified:true，过 checkStepsCompletion）
           内部直写，不跑 git 洁净检查；父已 completed 时不再重写，避免抹掉人工凭证
       else → 不改
       → 写父 task.json（内部直写函数，复用 dshFs 写路径）
  → 回到 update handler：invalidateSummary / refreshSessionSummary（刷新 chip）

【UI 呈现】
board.tasks → 按 parentSlug 建 children 索引（每次 loadBoard 重建）
  → 生成有序展示序列：遇到父行后紧跟其子行（子随父，不受自身 phase 分组影响）；
      原 running/planning/archive 分组改为对"顶层任务"分组，子任务嵌入其父所在组
  → 子行 depth 缩进 + 竖线连接线（.tw-chain-link）
  → 折叠：collapsed Set<slug>（默认含所有"有子的父"=全折叠）；搜索强制展开且点击早退
  → 点行：既有 onSelect(slug) + scrollIntoView（无新跳转）
  → 隐藏子任务不进 visibleSlugs / navigable（键盘导航只走可见行）
```

### 契约变更
- **存储结构**：`task.json` 顶层新增 `parentSlug: string | null`（可选，缺省等价 null）。
- **board payload**：`board.tasks[*].parentSlug: string | null`（lossless，禁 undefined）。
- **类型**：两处 d.ts 同步字段，注释保持「可选 null 非 undefined」。
- **新增内部函数**（`lib/task.js`）：`cascadeParentStatus(dshFs, root, childSlug, opts)` —— 读父 + 聚合兄弟 + 写回，返回 `{ changed, parentSlug, ... }`；内部直写 helper 复用现有 `dshFs.writeText`。
- **UI 内部**：两个视图各自维护 `collapsed: Set<string>`、`children` 索引与有序行序列；新增 `.tw-chain`/`.tw-chain-link` 样式类与 zh/en key。

### 关键技术选型与取舍
- **单父指针 vs 父持列表**：单父——写入只动子一处，无双写一致性问题；兄弟列表由 board 索引派生（D1）。
- **规范化放宿主端**：`buildBoard` 里做，UI 只消费干净数据，避免渲染期递归/环检测卡死（沿用既有约定）。
- **归档父链接保留**：归档父仍在 board 的 bySlug 内，是可解析节点而非悬空引用；保留链接使子随父进归档组（PRD D2）。级联 D7 独立判断——归档父不回写，两者不矛盾。
- **状态级联真写回 + 按类型写 steps（D5/D6）**：不用"读时派生"是因为用户要单一数据源与工作流一致。门禁不跳过而是"正经通过"——写 in_progress 时把父 stage 推进到轨道首个可写阶段（过 `stagePhase` 校验，`task.js:923-931`）；写 completed 时按 `workType` 重写完成态 steps（过 `checkStepsCompletion`，`task.js:273-303`）。git 洁净门禁不再跑（内部直写路径不含该检查），否则无关工作区改动会卡住级联。父已 completed 时不再重写 steps，防止重复 update 抹掉人工凭证。
- **折叠用 Set 而非 `doneOpen`**：`doneOpen` 是单 boolean，无法表达多父各自折叠；用按 slug 分键的 Set，默认填充"所有有子的父"实现默认折叠。aria 照搬 doneOpen 契约。
- **子随父分组（D2）**：不改 task 自身 phase 字段，只在展示层把子行嵌入父所在分组；`phase` 仍由 `phaseForTask` 从真实 status/stage 派生——级联真写回后父 phase 变化会带动整组（含子）移动，与 D5 一致。
- **去掉跳转（D3）**：层级标记只做视觉连接，不再做成按钮；点任务行的既有 `onSelect` 已提供选中定位，避开 `client.test.js:343-366` 嵌套按钮守卫。
- **样式**：连接线用 `TB.color.brandHalf`/`borderStrong`（StepList connector 先例），文本用 `textMuted`/`textSecondary`；交互态进 `TW_CSS`。不新增彩色徽章（单 accent 第 25 条）。

## 验证计划
- 每项验收标准对应的可执行验证命令：
  1. **数据层 parentSlug**：`node --test test/index.test.js` —— 有/无字段两路径、更新/清除、非法 slug（`.`/`..`/非字符集）拒绝、自引用/环/悬空降级 null、旧任务 null 兜底。
  2. **状态级联真写回**：`test/index.test.js` 增用例——子 in_progress→父 status+stage 推进（过 stage 门禁）；子全 completed→父 completed + steps 完成态 + `checkStepsCompletion` 通过；归档父跳过；读路径无写副作用；写回后缓存刷新调用断言；父已 completed 时后续 update 不重写 steps。
  3. **归档父子链接保留**：`test/index.test.js` 断言父 archived 时子 parentSlug 保留、父子同在 board.tasks；`test/client-theme.test.js` 断言归档父携子同组。
  4. **UI 树 + 折叠**：`node --test test/client-theme.test.js` —— 子随父缩进 + 连接线、默认折叠、点展开/再收起（保留 useState init）、搜索强制展开早退、隐藏子不进键盘导航、三层链去重、明暗主题对比度 ≥4.5:1。
  5. **既有契约不回归**：`node --test test/client.test.js test/client-polish.test.js test/client-portal.test.js test/client-chip-refresh.test.js`。
  6. **类型编译**：`npx -y -p typescript tsc -p claude-trellis/mod/trellis-board`（board-mod 约定 9）。
  7. **全量**：`npm test`（注意仓库内无关子项目 qoder-trellis/test/package.test.js 在隔离进程下可能挂起，以定向套件为准）。
  8. **人工验收（GUI）**（`verification: 'human'`）：真实 Web GUI 确认两视图树形缩进、默认折叠、点行定位、级联写回后父状态与看板一致、明暗主题对比度。
- 步骤清单中的 GUI 验收项标注 `verification: 'human'`，其余自动化项标注 `verification: 'ai'`。
- 验证证据在 `trellis-check` 阶段记录；UI 产物改动必须提供测试通过证据 + 人工确认，否则不得进入 code review / archive。

## 风险与回滚
- **lossless JSON**：旧任务与降级结果一律 `null`，禁 `undefined`。
- **安全边界**：`parentSlug` 过 `SLUG_CHARSET` 且拒 `..`；归档父链接保留但级联回写跳过。
- **缓存生命周期**：归档 bucket 缓存 + 级联写回后 session summary / chip 需刷新；用例配 `invalidateArchiveBucket`。
- **写回副作用面**：级联只在 `trellis_task_update` 成功后触发，`buildBoard` 纯读——严防读路径写文件。写回用内部直写，避开 steps/git 门禁（D6 取舍已在 PRD 记录并经用户批准）。
- **bundle 单文件 + 源码正则测试**：改动直接落 `lib/client.js` bundle，新增写法不触发 `client.test.js`/`client-polish.test.js` 源码正则守卫。
- **多消费端同步**：两处 d.ts 同步 + tsc，防 payload 丢字段/编译失败。
- **回滚策略**：改动集中于单任务相关文件，逐文件 `git revert` 即可；`parentSlug` 为可选新增字段，回退后旧代码忽略它、无需数据迁移；但已级联写回的父 status/steps 需人工核对（建议实现前先 `git` 干净基线 + 记录回退点）。

## 人审检查点
- [x] 需求拆解完整，实现方案清晰（D1–D7 全部落到具体函数/数据流）
- [x] 设计已获用户确认（status=approved）后再进入实现
- [x] 归档父子场景按 PRD D2 修正（2026-12-02 用户拍板），父已 completed 时不再重写 steps
