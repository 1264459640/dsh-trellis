# Feature Code Review

status: passed

## Diff 范围

仅审查未提交的工作区改动（`git status --short` / `git diff`），不涉及历史提交：

- `lib/task.js`（+66：新增 `bindSessionToExistingTask`）
- `lib/index.js`（+191：注册 `trellis_task_bind` / `trellis_task_unbind`）
- `lib/state.js`（+3：`SLUG_CHARSET` 上移）
- `lib/archive.js` / `lib/artifact.js`（改从 `state.js` 导入 `SLUG_CHARSET`）
- `lib/readonly.js`（`PLANNING_TRIM` + undecided 指令文案）
- `test/task-binding.test.js` / `test/readonly.test.js`
- `README.md` / `README_EN.md` / `.trellis/spec/trellis-workflow/task-engine/index.md`

未跟踪的其它任务目录（`feat-10-21-switch-task-type`、`archive/*`、`assets/`）不在本任务改动内，未纳入审查。

## 发现

### Blocking
无。

### Major
无。

### Minor

| 编号 | 问题 | 文件:行号 | 证据与建议 |
|---|---|---|---|
| M1 | **工具与 Web `bind` 路由对 `completed` 任务的校验不一致**：模型工具拒绝绑定已完成任务，但 UI 路由只做存在性校验、仍可激活已完成任务。PRD 把「不改 bind 路由」列为 Out of Scope，属有意取舍，但设计风险 3 声称「工具与路由校验漂移」只在写指针路径收敛；实际校验规则仍分叉。 | `lib/task.js:734-736`（工具拒绝） vs `lib/index.js:1386-1393`（路由仅 `stat` 存在） | 同一「绑定已有任务」动作经两条入口结果不同；建议至少在 README/design 显式记录此差异，或在后续统一路由复用 `bindSessionToExistingTask`。当前不构成回归，故非 blocking。 |
| M2 | **宿主工具上下文解析 + 沙箱拒绝映射整段复制**（cwd→allowlist→sandboxPolicy→sessionId 约 15 行，bind/unbind 各一份，且与 create/skip/update 同形）。设计 KISS 明确选择不抽 helper，但这里是易漂移点（例如 `...(exec.agent === void 0 ? {} : {session})`、sessionId 取值方式必须与 create 保持一致）。 | `lib/index.js:659-737`、`lib/index.js:768-806` | 现状与 create 一致、无功能缺陷。若后续任一工具调整解析方式，极易漏改其它工具；建议后续抽一个小 helper（本轮不强求）。 |
| M3 | **新 bind 工具缺少并发回归**：设计风险 4 要求「与 create/bind 路由共用摘要 mutation epoch，以实际指针为准」，但现有并发用例覆盖 create、路由 bind、skip，未覆盖 `trellis_task_bind` 在写盘期间被更新的显式绑覆盖的场景；AC1 也未断言「不触碰其它会话的 pointer 文件」。属 AC 之外的测试强化项。 | `test/task-binding.test.js:275-311`（新增 AC1 用例） | 建议补一条「bind 写盘被门闩暂停 → 更晚的显式绑定落地 → 旧 bind 完成后摘要/指针以最新为准」用例；AC1 追加对 `other` 会话 pointer 未被改写的断言。 |
| M4 | **委托函数只校验 `status !== 'completed'`，未要求 `status` 合法**：若 `task.json` 缺 `status`（历史/畸形任务），绑定会返回 `ok:true`，但随后摘要为 `no-task`、授权回落 `undecided`，出现「已绑定却无相位」的困惑态。 | `lib/task.js:731-736` | 真实任务恒有 status，触发概率低。建议至少要求 `typeof taskJson.status === 'string'`（或 ∈ {planning,in_progress}）后再绑定。 |

### Nit

| 编号 | 问题 | 文件:行号 | 证据与建议 |
|---|---|---|---|
| N1 | 注释措辞可能误导：注释写「Publish the ACTUAL pointer … never the request target」，但返回体里的 `slug` / `taskDir` 用的仍是请求目标 `safeSlug`（非重新读指针）；「publish actual」实际只作用于摘要缓存刷新，该逻辑本身正确。 | `lib/index.js:706-718` | 建议把注释收敛为「摘要按实际指针刷新」，避免读者误以为返回体也重读指针。 |
| N2 | README/README_EN 的 `trellis_task_update` 说明仍写「切换任务请使用看板的激活按钮」，但模型侧现已可用 `trellis_task_bind` 切换，该句已不完整。 | `README.md:170`、`README_EN.md:172` | 建议补充「或使用 `trellis_task_bind`」。 |
| N3 | `lib/archive.js` 不再导出 `SLUG_CHARSET`（上移到 `state.js`）。仓库内所有引用已同步（`task.js`、`artifact.js`），`test/` 无引用；`lib` 属内部实现，可接受。 | `lib/archive.js`（删除 `export const SLUG_CHARSET`） | 仅记录为潜在外部引用风险；无需改动。 |
| N4 | `cwd` 参数可为「另一个在白名单内的项目」且仍能通过 `matchAllowlist`，从而把本会话绑定到别的白名单项目的任务。与 create/skip/update/archive 既有一致，root 仍只来自 allowlist，非新增漏洞面。 | `lib/index.js:660-663`、`lib/resolve.js:59-76` | 属既有设计语义（allowlist = 用户已授权项目），无需改动；记录以免误判为越权。 |

## 审查要点核对（正向验证）

- **校验先在写盘前（失败零写盘）**：`bindSessionToExistingTask` 顺序为「空 slug → 字符集 → `path.relative` 直接子段 + 显式拒 `.`/`..` → `stat` 存在性 → 解析 → `status==='completed'`」，全部先于 `bindTaskPointer` 写盘（`lib/task.js:698-739`）；AC2 用例用 `fs.writes` 计数 + 目标 pointer `stat===undefined` 双断言证明零写盘（`test/task-binding.test.js:295-311`），有真实牙口。
- **穿越防护**：字符集含 `.`，故额外用 `path.relative(tasksDir, path.join(tasksDir, slug)) !== slug` + 显式拒 `.`/`..` + `includes(path.sep)`（`lib/task.js:710-718`）；`..` 单靠 relative 会通过，显式拒绝是必要补丁，已覆盖。
- **completed 拒绝**：`lib/task.js:734-736`；归档任务因不在 `tasks/` 直接子段自然不可达（多段 slug 被字符集拒绝）。
- **清 skipped / 保留平台字段**：复用 `writePointerFile`——写非空 `current_task` 时置 `skipped=false`（`lib/task.js:484-495`）；unbind 写 `current_task:null` 时不动 `skipped`/平台字段。AC1/AC4 用例分别断言 `skipped===false` 与 `platform`/`last_seen_at` 保留。
- **复用既有写指针与摘要刷新**：tool 调 `bindSessionToExistingTask→bindTaskPointer`、`unbindTaskPointer`，并 `invalidateSummary+refreshSessionSummary`（`lib/index.js:705-712`、`791-796`），未复制写指针逻辑。
- **root 安全**：cwd 经 `normalizePath→matchAllowlist` 得 root，未直接采用参数作 root；sessionId 只取 `exec.agent.session.id`，不可参数注入，因此只写本会话 pointer。
- **只读策略**：`UNDECIDED_TRIM` 不含 bind/unbind、`PLANNING_TRIM` 含二者（`lib/readonly.js:39-66`）；`applyReadonlyPolicy`/`applyReadonlySections` 走同一 denylist，`readonly.test.js` 同步断言工具面与 `tool:` 段落裁剪。undecided 保留 bind 与既有 create 同级授权，未在本特性中引入比 create 更强的写权限逃逸（create 亦可建 in_progress 任务进入 authorized）。
- **契约/lossless JSON**：两工具 `output.schema.additionalProperties:false`，可选字段一律 `oneOf:[type,null]`，成功/失败分支均填充全部字段、无 `undefined`（`lib/index.js:639-657`、`751-760`）。
- **`SLUG_CHARSET` 单一事实源**：上移至 `lib/state.js:29` 消除 `task.js→archive.js` 的循环依赖，`artifact.js`/`archive.js` 改导入，全仓 grep 无残留旧引用。

## 验证证据

- **全量测试（亲自运行 `node --test`）**：`tests 321 / pass 321 / fail 0 / cancelled 0 / skipped 0`（两次运行均全绿，~4.7–7.7s）。新增 4 条 bind/unbind 用例全部通过。
- 定向核对：`test/task-binding.test.js` 覆盖 AC1（绑定+清 skip+摘要）、AC2（缺省/`..`/`.`/`a/b`/超长/无参 → 全部拒绝且零写盘）、AC3（completed 拒绝）、AC4（unbind→no-task→保留平台字段→skip 可成功）、以及无 sessionId 回退 canonical；`test/readonly.test.js` 覆盖 AC5。
- 文档同步：README / README_EN 只读裁剪表与工具清单、spec `task-engine/index.md` 约定 4 均与 `readonly.js` 实际裁剪集一致（唯一 N2 stale 句）。

## 审查后修订（M1/M3/M4/N1/N2）

| 编号 | 处理 |
|---|---|
| M1 | `lib/index.js` 的 bind 路由上方补注释：明确 UI 路由仅做存在性校验、模型工具额外拒绝 completed，后续若路由加状态校验需保持同步（PRD 仍要求不改路由行为）。 |
| M3 | 新增并发回归 `a late bind refresh cannot hide a newer bind`（门闩暂停旧 bind 的指针写入 → 更晚 bind 落地 → 旧 bind 完成后摘要/指针以最新为准）；AC1 用例补断言其它会话 pointer 未被改写、canonical 指针未被创建。 |
| M4 | `bindSessionToExistingTask` 现要求 `status` 为 `planning/in_progress/completed` 之一，畸形任务拒绝绑定；新增用例 `rejects a task.json without a legal status`。 |
| N1 | 摘要刷新注释改为「按实际指针刷新摘要，`slug` 仍报本次请求目标」。 |
| N2 | README / README_EN 的 `trellis_task_update` 说明补「或使用 `trellis_task_bind`」。 |
| M2 | 保持设计 KISS（不抽 host 上下文 helper），仅记录为后续漂移风险点，本轮不改。 |
| N3 / N4 | 接受现状：`SLUG_CHARSET` 属内部实现；cwd 允许另一白名单项目与既有工具一致。 |

修复后全量：`node --test` → tests 323 / pass 323 / fail 0（两轮）。

## trellis-check 证据

- 质量门：本项目仅定义 `npm test`（`node --test`），无 lint / type-check 脚本；纯 ESM JavaScript，无 tsc 产物。
- 全量测试：`tests 323 / pass 323 / fail 0 / cancelled 0 / skipped 0`，耗时约 4.6s。
- PRD 验收逐条核对：AC1（绑定+清 skipped+摘要+不触碰其它 pointer）✅；AC2（缺失/`..`/`.`/`a/b`/超长均零写盘）✅；AC3（completed 拒绝）✅；AC4（unbind 保留平台字段、随后 skip 成功、摘要 no-task）✅；AC5（UNDECIDED 保留 / PLANNING 裁剪 bind+unbind，工具面与 `tool:` 段落一致）✅；AC6（全量绿，既有绑定语义不变）✅。
- 规范门：task-engine 约定 4（denylist 三态授权、写路径拒绝漂移）与 web-ui 约定 2/4/8（lossless JSON、trust-fence/根来源、只写本会话指针）已核对，无越界依赖、无新增公开协议。
- 结论：通过。

## 结论

结论：approved

实现正确、安全边界与既有工具族一致、复用写指针与摘要刷新路径、测试有真实回归牙口且全量 321 项全绿。上列 Minor/Nit 均为非阻塞的健壮性与文档完善项，可择机处理（M1 建议至少补文档说明，M3 建议补一条并发用例）。
