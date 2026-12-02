# Feature Code Review

status: passed   # missing | passed | blocking

## Diff 范围
独立评审由主会话派发的两个全新子代理执行（均未参与实现），分「规范符合性」与「规格/行为正确性」两轴并行审查。审查对象为父子任务增强的全部未提交改动：
- 数据层：`lib/task.js`（parentSlug 校验/写入、cascadeParentStatus）、`lib/board.js`（readTask 下发、normalizeParentLinks）、`lib/index.js`（create/update 工具 schema + 级联触发）、`lib/types/index.d.ts`、`claude-trellis/mod/trellis-board/types/index.d.ts`、`claude-trellis/mod/trellis-board/hooks/store.ts`（shape tag）。
- UI 层：`lib/client.js`（buildTaskTree/collapsed Set/ChildToggle/两视图树折叠）、`test/client-theme.test.js`。
- 测试：`test/index.test.js`（S1–S3 + 工具 schema 边界）、`test/client-theme.test.js`（S4 结构/折叠/三层链去重/默认种子/对比度）。
- 已排除归因的既有无关未提交改动：`lib/board.js` archiveCacheEpoch fencing、`lib/git.js` maxBuffer 64MiB、`lib/client.js` popover loadBoard 刷新块、`test/board.test.js`、两份 spec index.md、`.gitignore`。

## 发现
| 级别 | 问题 | 文件 | 处理 |
|------|------|------|------|
| blocking（已修） | 两个工具参数 schema 把 `parentSlug` 声明为 `{type:'string'}`，但描述承诺传 null 清除；dsh-tools 的 validateArgs 在到达 handler 前拒绝 null，导致模型侧工具**无法清除父子关系**（D1 验收项不可达）。实测 `validateArgs({type:'string'},{parentSlug:null})` → `'"parentSlug" must be a string'`。 | lib/index.js:500 / :898 | 两处改为 `oneOf:[{type:'string'},{type:'null'}]`；新增回归用例直接调用 validateArgs 断言 null/string 通过、number 被拒，并做源码级断言锁定两处 schema，防回退。 |
| major（已修） | payload 契约新增 `parentSlug` 但 board atom 的 shape tag 仍是 `board-1`；按约定 4「契约变更时更换 tag」应升级，否则旧版本缓存的无-parentSlug board 会被新代码接受。 | claude-trellis/mod/trellis-board/hooks/store.ts:14 | 升为 `board-2`，全库 grep 确认无其他 `board-1` 引用。 |
| major（已修） | `initialCollapsed` 仅用 `tree.roots` 播种折叠：三层链 A→B→C 中 B（中间父）不预折叠，展开 A 后孙任务 C 直接可见，违背 D4「默认含所有有子的父=全折叠」；既有测试都传显式 Set，未覆盖默认种子。 | lib/client.js:2089 / :2703 | 种子改为遍历全部「有直接子节点」的任务（popover 用 others，modal 用 seededTasks），duck typing 与 useState init 不变；新增两视图三层链默认种子用例，验证展开 A 后 C 仍隐藏、展开 B 后 C 出现、再折叠 B 后 C 消失。 |
| minor（已确认可接受，不改） | ChildToggle 原生 button 无 tabIndex，成为额外 Tab 位，偏离约定 20d「整张表只占一个 Tab 位」。 | lib/client.js ChildToggle | 属可辩护的无障碍取舍（折叠控件需可键盘触达）；行与行动按钮仍为 -1，方向键导航模型不变，未新增彩色徽章。记录为已知偏差。 |
| nit（已确认可接受，不改） | 两处 d.ts 声明 `parentSlug?: string \| null` 为可选，弱化了「wire 恒 string\|null」保证。 | 两处 d.ts | 保持可选以兼容范围外既有 fixture（改必填会让那些 fixture 的 tsc 失败）；注释已写明「on wire always string \| null, never undefined」，运行时 readTask 恒下发非 undefined。 |
| 文档一致性（已在 check 修） | `prd.md` 第 23 行旧文字仍写「父已归档不可见 → 降级为独立任务」，与用户 m00675 拍板的 D2「归档父链接保留、子随父进归档组」冲突（design.md 早已对齐）。 | prd.md | check 阶段重写 prd.md：修复第 23 行、在 D1–D7 与验收标准中补「归档父链接保留 vs 级联跳过不冲突」「多层链中间父默认折叠」「父已 completed 不重写 steps」「工具 schema 接受 null」「mod shape tag 升级」，与 design/实现/测试一致。 |

两轴评审对 D1/D2/D3/D5/D6/D7 均给出通过结论（无阻断）：单父指针写入/更新/清除链路、归档父链接保留且子随父进归档组、无嵌套按钮与既有 onSelect 复用、级联在写成功后触发且内部直写 bypass git 门禁、父已 completed 不再重写 steps（幂等保人工凭证）、归档父不级联。三层链 C 在两视图仅渲染一次（group()/renderEntries() 用直接子节点）；折叠 Set 用 duck typing（跨 realm 安全）；隐藏子不进键盘导航；明暗对比度真实计算 ≥4.5:1。一名评审员独立运行 `node --test test/index.test.js test/client-theme.test.js` → 84/84 通过。

## 验证证据
- 独立评审：两个全新子代理并行（standards / spec 两轴），findings-first；blocking/major 项全部修复后复核。
- 项目质量门（最终，修复后）：
  - `node --test`（10 个定向套件：index / board / client-theme / client / client-polish / client-portal / client-chip-refresh / mount / task-binding / native-steps）→ **190/190 pass, 0 fail**（7247ms）。
  - `npx -y -p typescript tsc -p claude-trellis/mod/trellis-board` → 退出码 0。
  - `git diff --check` → 退出码 0（仅既有 LF→CRLF 提示，无空白错误）。
  - 分代理验证：agent-1 → index 39/39、board 7/7、tsc 通过；agent-2 → client-theme 48/48、4 回归套件 43/43。
  - 独立评审员自测：index + client-theme 84/84。

## 检查矩阵（trellis-check）
| 维度 | 结果 |
|------|------|
| 1. 类型检查（tsc -p claude-trellis/mod/trellis-board） | 通过，0 errors |
| 2. 代码风格/规范（spec 约定 + git diff --check） | 通过；2 项 minor/nit 已记录为可接受偏差 |
| 3. 测试有效性审查（防刻舟求剑） | 通过；测试断言业务不变量（级联状态/steps 幂等、树去重、默认折叠种子、折叠 aria、对比度、工具 schema 边界），非仅流程/文本位置；唯一纯文本断言用例（handler 挂载顺序）有直接行为测试覆盖，可接受 |
| 4. 单元/集成测试（10 套件） | 190/190 通过 |
| 5. PRD 验收标准逐条核对 | 全部满足（见下） |
| 6. 规范门禁（task-engine/web-ui/board-mod 三份 index.md） | 通过；lossless null、单强调色、token 阶梯、portal、折叠 aria、shape tag、steps 状态机均已核对 |

### PRD 验收逐条核对
- 数据层：`parentSlug` 写入/更新/清除（工具 schema 已修支持 null）、非法 slug 拒绝、自引用/环/悬空降级且归档父链接保留、子 in_progress→父 in_progress+stage 推进、子全 completed→父 completed+steps 完成态过 checkStepsCompletion、父已 completed 幂等、归档父级联跳过、读路径纯读、缓存刷新——**全部满足**。
- UI 层：两视图子随父缩进+连接线、父进哪组子随哪组、默认折叠（含多层链中间父）、分父 slug 折叠键、aria 契约、搜索早退、隐藏子不进键盘导航、TB token+对比度≥4.5、无彩色徽章、zh/en 齐全——**全部满足**。
- 工程：两处 d.ts 同步 + mod shape tag 升级 + tsc 通过、数据/UI 测试全绿、既有 theme/polish/portal/chip-refresh 不回归——**全部满足**。

## 结论
- [x] 通过（独立评审 blocking/major 项全部修复，两轴评审对 D1–D7 无阻断结论，190/190 测试 + tsc + diff-check 全绿，PRD 验收逐条满足）
- [ ] 需修复后重审

> 剩余人工卡点：S6 GUI 人工验收（verification:'human'）须用户在真实 Web GUI 确认两视图树缩进/默认折叠/点行定位/级联写回父状态一致/明暗对比度；模型不得自签。此项通过后才能推进 status=completed 与归档。
