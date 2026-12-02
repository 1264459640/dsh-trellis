/**
 * trellis-workflow client half — configuration page on the Plugins list.
 *
 * Contributes the `trellis-workflow` loader entry's configuration to the
 * Plugins page so the injection allowlist, injectStep, skipKeywords, inline,
 * enforceReadonlyPlanning, and injectSpecIndex fields are editable there and
 * take effect on the next turn without a restart.
 *
 * The form takes exactly ONE seat: `plugins.bundle.config`, keyed by the
 * bundle's package name — the OUTER page. The bundle's own page in the Plugins
 * section renders it directly, above the "包含的组件" list, so no component row
 * has to be opened first. The former `plugins.row.config` seat (the component
 * row's own detail page) is intentionally NOT registered: it painted the same
 * settings one level deeper and made the configuration appear to exist twice
 * (feat-10-24-remove-component-settings).
 *
 * This file is a client bundle in the web shell's module format
 * (`window.__ModuleLoader__.load({ id, factory })`); it is served under
 * /plugins by the harness when the package is an enabled Loader entry whose
 * manifest declares `dsh.client` with `platform: web`.
 *
 * DSH 0.1.7 settings are Loader-entry driven: the namespace IS the loader entry
 * id (`trellis-workflow`) and the value is the entry's projected Config. The
 * Web client reads and writes it through the shared `configForms` service, and
 * the card registers into the bundle-page seat above.
 */

window.__ModuleLoader__.load({
  id: '@banana-peeljj12/dsh-trellis',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    let react = require('react');
    let primitives = require('@deepseek-ai/dsh-client-ui-primitives');
    // react-dom is a platform seed in the Web shell (no plugin injection or
    // separate React copy). Older/minimal carriers may omit it.
    let createPortal = null;
    try {
      const dom = require('react-dom');
      if (dom && typeof dom.createPortal === 'function') createPortal = dom.createPortal;
    } catch {
      // Keep the chip and its inline modal usable on carriers without portals.
    }

    /**
     * Module-level client root context, captured in apply(ctx). Components (slot
     * registrations) do not receive ctx directly, but need host services such as
     * `sidebarRight` (native document preview) at click time — this is the
     * bridge. Null until apply runs, which happens before any component mounts.
     */
    let clientCtx = null;

    // #region lib/types/client/trellis-shared.js

    /**
     * The bundle patch row id — also the settings entry id this page edits. A
     * row inserted by a bundle patch is loaded under a namespaced entry id
     * (`include:trellis-workflow`) while a directly-declared row keeps the bare
     * id, so consumers match it as a suffix (see `entryIdOf`).
     */
    const NS = 'trellis-workflow';

    /** Locale dictionary namespace owned by this client half. */
    const LOCALE_NS = 'settings.trellisWorkflow';

    /** Services required by this client half. */
    const inject = ['slots', 'locale', 'configForms', 'uiWorkspace', 'sidebarRight'];

    const zh = {
      unavailable: '该插件当前未加载，暂不可配置（宿主未提供 trellis-workflow 条目）。',
      servedNamespaces: '宿主已服务的命名空间：',
      noneServed: '（无）',
      allowlist: '注入白名单',
      allowlistHint: '命中这些项目根的会话才会收到工作流面包屑。',
      injectStep: '注入步数（injectStep）',
      injectStepHint: '只在该步注入（1 = 每条用户消息的第一步）。',
      skipKeywords: '跳过关键词（逗号分隔）',
      skipKeywordsHint: '出现这些词（独立单词，逗号分隔）时，本轮跳过注入。',
      inline: '按 codex-inline 调度解析阶段',
      enforceReadonlyPlanning: '规划期只读保护（enforceReadonlyPlanning）',
      enforceReadonlyPlanningHint:
        '开启后，命中白名单的项目里：新对话（未建任务）只裁剪 write/edit 与任务写工具（trellis_task_update / trellis_artifact_update / trellis_task_archive / trellis_ui_update），其余工具（含其他插件的工具）保留；规划中的任务只裁剪 write/edit 与创建/跳过/归档类 trellis 工具，其余工具保留；经 trellis_task_skip 跳过任务的会话恢复完整工具。',
      injectSpecIndex: '注入工程规范（injectSpecIndex）',
      injectSpecIndexHint:
        '开启后，命中白名单时按项目 `.trellis/doc.json` 的 files 清单注入文档正文（上限见下方两个注入预算字段，超出部分截断并标注路径；项目可用 doc.json 的 budgets 覆盖）；未配置时兼容扫描 `.trellis/spec/` 只注入索引。关闭后完全不注入。',
      docFileBudget: '单文件注入预算（KB）',
      docFileBudgetHint: '单个文档正文最多注入多少 KB；项目 `.trellis/doc.json` 的 budgets.fileKB 可覆盖。上限 128KB。',
      docTotalBudget: '正文合计注入预算（KB）',
      docTotalBudgetHint: '全部文档正文合计最多注入多少 KB；项目 `.trellis/doc.json` 的 budgets.totalKB 可覆盖。上限 512KB。',
      save: '保存',
      saving: '保存中…',
      saveFailed: '本部署没有接受这些值，已保留供你修改。',
      readOnly: '本部署的设置为只读。',
      overridden: '已覆盖',
      reset: '恢复默认',
      invalidNumber: '请填数字；留空表示使用默认值。',
      desc: 'Trellis 工作流：按会话项目注入阶段面包屑、提供任务阶段工具与看板。',
      browse: '浏览…',
      browseFailed: '调用文件夹选择器失败，请手动输入路径',
      chipTitle: 'Trellis Task',
      chipNoTask: '无活动任务',
      chipNoSummary: '尚无状态，点击刷新',
      chipFailed: '加载失败，点击重试',
      chipRefresh: '刷新',
      phasePlanning: '规划中',
      phaseInProgress: '执行中',
      phaseCompleted: '已完成',
      workTypeFeat: '功能',
      workTypeIssue: '缺陷',
      workTypeRefactor: '重构',
      kanbanTitle: 'Trellis 任务看板',
      colPlanning: '规划中',
      colInProgress: '进行中',
      colArchive: '已完成 · 归档',
      detailsTitle: '激活任务',
      metaArtifacts: '产物',
      noArtifacts: '暂无产物',
      activate: '设为当前会话激活',
      activateCta: '激活任务',
      deactivate: '取消当前激活',
      archivedReadonly: '已归档任务（只读）',
      busy: '处理中…',
      noTasks: '暂无任务',
      expandBoard: '展开大看板',
      filterAll: '全部',
      filterFeat: '功能',
      filterIssue: '缺陷',
      filterRefactor: '重构',
      searchPlaceholder: '搜索标题或 slug…',
      sendToChat: '推进任务',
      sendToChatSuccess: '已填入输入框，回车即可发送',
      sendToChatFailed: '自动填入失败，已复制到剪贴板',
      openFailed: '打开失败，文件引用已复制到剪贴板',
      pendingVerification: '待验证',
      blocked: '阻塞',
      open: '打开',
      pipelineTitle: '阶段流水线',
      stepsUnit: '步骤',
      noSteps: '暂无执行步骤',
      stepCompleted: '已完成',
      stepInProgress: '进行中',
      stepPending: '未开始',
      closeLabel: '关闭',
      currentTag: '当前',
      chipPick: '选择任务',
      chipRetry: '重试',
      noActiveTasks: '暂无其他未完成任务',
      boardFailedText: '看板加载失败',
      currentSessionTask: '当前会话任务',
      currentSession: '当前会话',
      noCurrentTask: '尚未绑定任务，从下面选一个',
      unbind: '解除绑定',
      archivedCount: '已归档 {n}',
      hintSelect: '选择',
      hintBind: '绑定',
      boardTitleShort: '任务',
      stepsTitle: '步骤',
      stepsFolded: '已完成 {n} 个步骤',
      stepsExpandAll: '展开全部 {n} 个步骤',
      stepsCollapse: '收起',
      acceptanceLabel: '验收',
      humanTag: '人工',
      selectTaskHint: '在左侧点击任务以查看产物与操作',
      colHeadTask: '任务',
      colHeadType: '类型',
      colHeadStage: '阶段',
      colHeadProgress: '进度',
      colHeadSteps: '步骤',
      parentTag: '父任务',
      childTag: '子任务',
      childrenCount: '{n} 个子任务',
      expandChildren: '展开子任务',
      collapseChildren: '收起子任务',
      viewDocs: '项目文档',
      docTitle: '项目文档注入',
      docSubtitle: '.trellis/doc.json · 注入到每一轮提示词的文档正文',
      docIntro:
        'files 是唯一的注入范围：按顺序注入正文，超出注入预算的部分只保留路径。root 只是 Skill 查找文档的元数据，不参与注入。',
      docLoading: '正在读取文档配置…',
      docFailed: '读取文档配置失败，请重试。',
      docRetry: '重试',
      docStateAbsent: '未配置',
      docStateConfigured: '已配置',
      docStateInvalid: '配置无效',
      docStateUnmanaged: '未纳管',
      docUnmanagedTitle: '当前项目未纳入注入白名单',
      docUnmanagedBody: '该会话的项目根不在 trellis-workflow 的 allowlist 中，因此不能读取或保存文档配置。',
      docAbsentTitle: '尚未配置 .trellis/doc.json',
      docAbsentBody: '当前使用 .trellis/spec/ 的兼容扫描，只注入索引（{n} 个文件）。载入后即可改为正文注入。',
      docAbsentHint: '也可以直接在下面手动添加项目相对路径。',
      docLoadLegacy: '载入这些文件',
      docInvalidTitle: '现有配置无法解析',
      docInvalidBody: '解析失败时不会回退旧 Spec，也不会注入任何文档。保存一次即可覆盖为下面的清单。',
      docListTitle: '注入清单',
      docEmptyList: '还没有文件。添加一个项目相对路径，或载入现有索引。',
      docAddPlaceholder: '项目相对路径，如 .trellis/spec/guides/index.md',
      docAdd: '添加',
      docRootLabel: 'root（仅 Skill 元数据）',
      docRootPlaceholder: '.trellis/spec',
      docRootHint: '只影响 Skill 的文档查找与沉淀位置，不参与注入。',
      docSave: '保存配置',
      docSaving: '保存中…',
      docSaved: '已保存，下一轮注入立即生效',
      docSaveFailed: '保存失败，请先修正标红的条目',
      docDirty: '有未保存的修改',
      docDiscard: '放弃修改',
      docReload: '重新加载',
      docStatusFull: '完整',
      docStatusTruncated: '将截断至',
      docStatusOver: '仅保留路径',
      docStatusUnreadable: '读取失败',
      docBudgetTitle: '注入预算',
      docBudgetFile: '单文件上限（KB）',
      docBudgetTotal: '合计上限（KB）',
      docBudgetInherit: '默认',
      docBudgetHint: '留空 = 继承设置页的默认预算。单文件最多 128KB、合计最多 512KB；单文件上限不会超过合计上限。',
      docErrBudgetNumber: '请填正整数（KB），留空表示继承默认',
      docErrBudgetTooLargeFile: '不能超过 128KB',
      docErrBudgetTooLargeTotal: '不能超过 512KB',
      docMoveUp: '上移',
      docMoveDown: '下移',
      docRemove: '移除',
      docErrEmpty: '路径不能为空',
      docErrOutside: '必须是项目内的相对路径（不能以 / 或盘符开头，也不能包含 ..）',
      docErrNotMarkdown: '只接受 .md 文件',
      docErrMissing: '文件不存在',
      docErrDuplicate: '重复文件',
      docErrBadRoot: 'root 必须是项目内的相对路径',
      docErrEmptyList: '清单不能为空',
    };

    const en = {
      unavailable:
        'This plugin is not loaded, so it cannot be configured right now (the Host does not serve the trellis-workflow entry).',
      servedNamespaces: 'Namespaces the Host serves:',
      noneServed: '(none)',
      allowlist: 'Injection allowlist',
      allowlistHint: 'Sessions whose cwd matches these project roots receive the workflow breadcrumb.',
      browse: 'Browse…',
      browseFailed: 'Could not open the directory picker — enter the path manually',
      injectStep: 'Inject step (injectStep)',
      injectStepHint: 'Only inject on this step index (1 = the first step of each user message).',
      skipKeywords: 'Skip keywords (comma-separated)',
      skipKeywordsHint: 'Standalone words (comma-separated) that suppress injection for a turn.',
      inline: 'Resolve phases as codex-inline dispatch',
      enforceReadonlyPlanning: 'Read-only planning (enforceReadonlyPlanning)',
      enforceReadonlyPlanningHint:
        'When enabled, in allowlisted projects: a fresh conversation (no task yet) trims only write/edit and task-write trellis tools (trellis_task_update / trellis_artifact_update / trellis_task_archive / trellis_ui_update), keeping all other tools (including other plugins\'); a task in the planning phase trims only write/edit and create/skip/archive trellis tools, keeping all other tools; a session that skipped the task via trellis_task_skip regains the full tool surface.',
      injectSpecIndex: 'Inject project docs (injectSpecIndex)',
      injectSpecIndexHint:
        'When enabled, an allowlisted project gets the document BODIES listed in `.trellis/doc.json` `files` (caps come from the two injection-budget fields below; anything cut is marked with its path; a project can override them via doc.json `budgets`); without that config the legacy `.trellis/spec/` index scan is used. Disabled: nothing is injected.',
      docFileBudget: 'Per-file injection budget (KB)',
      docFileBudgetHint:
        'How many KB of one document body may be injected; a project can override it via `.trellis/doc.json` budgets.fileKB. Cap: 128KB.',
      docTotalBudget: 'Total body injection budget (KB)',
      docTotalBudgetHint:
        'How many KB of document bodies may be injected in total; a project can override it via `.trellis/doc.json` budgets.totalKB. Cap: 512KB.',
      save: 'Save',
      saving: 'Saving…',
      saveFailed: 'The deployment did not accept these values; they were left for you to correct.',
      readOnly: 'This deployment stores settings read-only.',
      overridden: 'Overridden',
      reset: 'Reset to default',
      invalidNumber: 'Enter a number, or leave blank to use the default.',
      desc: 'Trellis workflow: injects a per-project phase breadcrumb and provides the task/phase tools and board.',
      chipTitle: 'Trellis Task',
      chipNoTask: 'No active task',
      chipNoSummary: 'No state yet — click to refresh',
      chipFailed: 'Load failed — click to retry',
      chipRefresh: 'Refresh',
      phasePlanning: 'Planning',
      phaseInProgress: 'In progress',
      phaseCompleted: 'Completed',
      workTypeFeat: 'Feature',
      workTypeIssue: 'Issue',
      workTypeRefactor: 'Refactor',
      kanbanTitle: 'Trellis Task Board',
      colPlanning: 'Planning',
      colInProgress: 'In Progress',
      colArchive: 'Completed · Archive',
      detailsTitle: 'Activate Task',
      metaArtifacts: 'Artifacts',
      noArtifacts: 'No artifacts',
      activate: 'Set active for this session',
      activateCta: 'Activate task',
      deactivate: 'Clear active for this session',
      archivedReadonly: 'Archived task (read-only)',
      busy: 'Working…',
      noTasks: 'No tasks',
      expandBoard: 'Expand board',
      filterAll: 'All',
      filterFeat: 'Feature',
      filterIssue: 'Issue',
      filterRefactor: 'Refactor',
      searchPlaceholder: 'Search title or slug…',
      sendToChat: 'Push to chat',
      sendToChatSuccess: 'Filled into the input — press Enter to send',
      sendToChatFailed: 'Auto-fill failed, copied to clipboard',
      openFailed: 'Failed to open — file reference copied to clipboard',
      pendingVerification: 'Verifying',
      blocked: 'Blocked',
      open: 'Open',
      pipelineTitle: 'Stage pipeline',
      stepsUnit: 'steps',
      noSteps: 'No execution steps',
      stepCompleted: 'Completed',
      stepInProgress: 'In Progress',
      stepPending: 'Pending',
      closeLabel: 'Close',
      currentTag: 'Current',
      chipPick: 'Pick a task',
      chipRetry: 'Retry',
      noActiveTasks: 'No other open tasks',
      boardFailedText: 'Could not load the board',
      currentSessionTask: 'This session’s task',
      currentSession: 'This session',
      noCurrentTask: 'No task bound — pick one below',
      unbind: 'Unbind',
      archivedCount: 'Archived {n}',
      hintSelect: 'Select',
      hintBind: 'Bind',
      boardTitleShort: 'Tasks',
      stepsTitle: 'Steps',
      stepsFolded: '{n} steps completed',
      stepsExpandAll: 'Show all {n} steps',
      stepsCollapse: 'Collapse',
      acceptanceLabel: 'Acceptance',
      humanTag: 'Human',
      selectTaskHint: 'Click a task on the left to view details',
      colHeadTask: 'Task',
      colHeadType: 'Type',
      colHeadStage: 'Stage',
      colHeadProgress: 'Progress',
      colHeadSteps: 'Steps',
      parentTag: 'Parent',
      childTag: 'Child',
      childrenCount: '{n} subtasks',
      expandChildren: 'Expand subtasks',
      collapseChildren: 'Collapse subtasks',
      viewDocs: 'Project docs',
      docTitle: 'Project doc injection',
      docSubtitle: '.trellis/doc.json · document bodies injected into every prompt',
      docIntro:
        'The `files` list is the only injection scope: bodies are injected in order and anything beyond the injection budget keeps only its path. `root` is Skill metadata and never affects injection.',
      docLoading: 'Reading the document config…',
      docFailed: 'Could not read the document config. Try again.',
      docRetry: 'Retry',
      docStateAbsent: 'Not configured',
      docStateConfigured: 'Configured',
      docStateInvalid: 'Invalid config',
      docStateUnmanaged: 'Not managed',
      docUnmanagedTitle: 'This project is not in the injection allowlist',
      docUnmanagedBody: 'The session project root is outside the trellis-workflow allowlist, so its document config cannot be read or saved.',
      docAbsentTitle: 'No .trellis/doc.json yet',
      docAbsentBody:
        'The legacy .trellis/spec/ scan is active and injects an index only ({n} files). Load them to switch to body injection.',
      docAbsentHint: 'You can also add project-relative paths manually below.',
      docLoadLegacy: 'Load these files',
      docInvalidTitle: 'The current config cannot be parsed',
      docInvalidBody:
        'An invalid config never falls back to the legacy spec tree and injects nothing. Saving once overwrites it with the list below.',
      docListTitle: 'Injection list',
      docEmptyList: 'No files yet. Add a project-relative path or load the current index.',
      docAddPlaceholder: 'Project-relative path, e.g. .trellis/spec/guides/index.md',
      docAdd: 'Add',
      docRootLabel: 'root (Skill metadata only)',
      docRootPlaceholder: '.trellis/spec',
      docRootHint: 'Only affects where Skills discover and write documents; never affects injection.',
      docSave: 'Save config',
      docSaving: 'Saving…',
      docSaved: 'Saved — the next injection uses it immediately',
      docSaveFailed: 'Save failed. Fix the highlighted entries first.',
      docDirty: 'Unsaved changes',
      docDiscard: 'Discard changes',
      docReload: 'Reload',
      docStatusFull: 'Full body',
      docStatusTruncated: 'Truncated to',
      docStatusOver: 'Path only',
      docStatusUnreadable: 'Unreadable',
      docBudgetTitle: 'Injection budget',
      docBudgetFile: 'Per-file cap (KB)',
      docBudgetTotal: 'Total cap (KB)',
      docBudgetInherit: 'default',
      docBudgetHint: 'Leave blank to inherit the plugin default. At most 128KB per file and 512KB in total; the per-file cap never exceeds the total.',
      docErrBudgetNumber: 'Enter a whole number of KB, or leave blank to inherit',
      docErrBudgetTooLargeFile: 'Cannot exceed 128KB',
      docErrBudgetTooLargeTotal: 'Cannot exceed 512KB',
      docMoveUp: 'Move up',
      docMoveDown: 'Move down',
      docRemove: 'Remove',
      docErrEmpty: 'The path cannot be empty',
      docErrOutside: 'Must be a project-relative path (no leading / or drive letter, no ..)',
      docErrNotMarkdown: 'Only .md files are accepted',
      docErrMissing: 'File not found',
      docErrDuplicate: 'Duplicate file',
      docErrBadRoot: 'root must be a project-relative path',
      docErrEmptyList: 'The list cannot be empty',
    };

    // #region lib/types/client/trellis-settings-card.js

    /**
     * DSH 0.1.7 settings surface for the `trellis-workflow` loader entry.
     *
     * The old per-plugin settings-scope model is gone: namespaces are loader
     * entry ids, and the Web client reads/writes them through the shared
     * `configForms` service (the same path the official settings cards use).
     *
     * The card takes ONE seat, keyed off one controller:
     *
     *  - `plugins.bundle.config`, keyed by the bundle's package name — rendered
     *    on the bundle's own page in the Plugins section, i.e. the OUTER page:
     *    the form is there as soon as the bundle is opened, with no row to
     *    expand first.
     *
     * The per-component seat (`plugins.row.config`) is deliberately not
     * registered: it repeated the same settings one level deeper, so users saw
     * two configuration pages for one component. The outer page is the single
     * entry (feat-10-24-remove-component-settings).
     */

    /**
     * The bundle's package name — the source for the seat key. The plugin
     * manager matches a bundle seat by package name and never fails loudly on
     * a miss (the whole configuration area just does not render), so the name
     * must not be spelled out twice.
     */
    const PKG = '@banana-peeljj12/dsh-trellis';

    /** The `plugins.bundle.config` key: the bundle's own page (outer page). */
    const BUNDLE_CONFIG_KEY = PKG;

    /** Minimal button style for the browse control (the form frame owns the rest). */
    const btnStyle = {
      height: 30,
      padding: '0 12px',
      fontSize: 13,
      font: 'inherit',
      color: 'var(--dsw-alias-label-primary)',
      background: 'transparent',
      border: '1px solid var(--dsw-alias-border-l2)',
      borderRadius: 8,
      cursor: 'pointer',
    };

    /** The label frame the shared settings form renders. */
    function formLabels(t) {
      return {
        unavailable: t('unavailable'),
        readOnly: t('readOnly'),
        saveFailed: t('saveFailed'),
        save: t('save'),
        saving: t('saving'),
      };
    }

    /**
     * A comma-separated list field. The shared form model is text based, so a
     * list stages as one line; an empty draft clears the override.
     * @param {string} field field name inside the entry's config section.
     * @returns {{ field: string, format: (v: unknown) => string, parse: (t: string) => unknown }}
     */
    function settingsListField(field) {
      return {
        field,
        format: (value) => (Array.isArray(value) ? value.join(', ') : ''),
        parse: (text) => {
          const items = String(text)
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          return items.length === 0 ? { kind: 'clear' } : { kind: 'set', value: items };
        },
      };
    }

    /**
     * A boolean field staged as the text `true`/`false`, so a checkbox can ride
     * the same staged-draft and save semantics as every other control.
     * @param {string} field field name inside the entry's config section.
     * @returns {{ field: string, format: (v: unknown) => string, parse: (t: string) => unknown }}
     */
    function settingsBoolField(field) {
      return {
        field,
        format: (value) => (value === true ? 'true' : 'false'),
        parse: (text) => ({ kind: 'set', value: String(text).trim() === 'true' }),
      };
    }

    /** Parse a staged comma-separated draft back into a list. */
    function listFromText(text) {
      return String(text || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }

    /**
     * A minimal snapshot store for the card's injected hook. The shared form
     * model owns its own store, but the card must also render before the entry
     * is resolved, so the controller publishes through this one.
     * @param {object} initial the first snapshot.
     * @returns {{ getSnapshot: () => object, subscribe: (fn: () => void) => (() => void), set: (next: object) => void }}
     */
    function createStore(initial) {
      let snapshot = initial;
      const listeners = new Set();
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        set(next) {
          snapshot = next;
          for (const listener of listeners) {
            try {
              listener();
            } catch {
              /* one listener must not break the others */
            }
          }
        },
      };
    }

    /** The form state before the entry is resolved: nothing to edit yet. */
    function emptyFormState() {
      const empty = { text: '', overridden: false, invalid: false };
      return {
        available: false,
        writable: false,
        dirty: false,
        invalid: false,
        saving: false,
        failed: false,
        served: [],
        allowlist: empty,
        injectStep: empty,
        skipKeywords: empty,
        inline: empty,
        enforceReadonlyPlanning: empty,
        docFileBudgetKB: empty,
        docTotalBudgetKB: empty,
      };
    }

    /**
     * Resolve this bundle's loader entry id from the served namespaces.
     *
     * A row inserted by a bundle patch is loaded under a namespaced entry id
     * (`include:trellis-workflow`), while the same row declared directly in a
     * profile patch keeps the bare id — so match the row id as a suffix rather
     * than assuming one form.
     * @param {Iterable<string>} served namespaces the Host currently serves.
     * @returns {string | undefined} the entry id, when served.
     */
    function entryIdOf(served) {
      for (const ns of served) {
        if (ns === NS || ns.endsWith(':' + NS)) return ns;
      }
      return undefined;
    }

    /**
     * Stage this entry's config edits over the shared `configForms` form and
     * write them on save (the same controller shape the official cards use).
     *
     * The entry id is resolved lazily from the describe mirror: the Web client
     * can mount before the Host serves the entry, and the id a bundle patch
     * produces is namespaced.
     */
    class TrellisConfigController {
      /**
       * @param {object} configForms the shared `configForms` service.
       */
      constructor(configForms) {
        this.configForms = configForms;
        this.mirror = configForms.describe();
        this.model = null;
        this.entryId = undefined;
        this.store = createStore(emptyFormState());
        this.modelStore = null;
        this.modelOff = null;
        this.mirrorOff = this.mirror.subscribe(() => this.settle());
        this.mirror.ensure();
        this.settle();
      }

      /**
       * The namespaces the Host currently serves, read from the shared mirror.
       * @returns {string[]} served namespace ids.
       */
      servedNamespaces() {
        try {
          const view = this.mirror.getSnapshot().view;
          const rows = view && view.namespaces ? view.namespaces : [];
          return rows.map((row) => row && row.ns).filter(Boolean);
        } catch {
          return [];
        }
      }

      /** Build the shared form model once the Host serves this entry. */
      settle() {
        if (this.model) return;
        const entryId = entryIdOf(this.servedNamespaces());
        if (entryId === undefined) return;
        this.entryId = entryId;
        this.model = new primitives.SettingsFormModel(this.configForms.get(entryId), [
          settingsListField('allowlist'),
          primitives.settingsNumberField('injectStep'),
          settingsListField('skipKeywords'),
          settingsBoolField('inline'),
          settingsBoolField('enforceReadonlyPlanning'),
          settingsBoolField('injectSpecIndex'),
          primitives.settingsNumberField('docFileBudgetKB'),
          primitives.settingsNumberField('docTotalBudgetKB'),
        ]);
        this.modelStore = this.model.bind(() => this.projection());
        this.modelOff = this.modelStore.subscribe(() => this.store.set(this.projection()));
        this.store.set(this.projection());
      }

      /** Build the snapshot the card renders from. */
      projection() {
        const served = this.servedNamespaces();
        if (!this.model) return { ...emptyFormState(), served };
        return {
          ...this.model.shell(),
          served,
          allowlist: this.model.field('allowlist'),
          injectStep: this.model.field('injectStep'),
          skipKeywords: this.model.field('skipKeywords'),
          inline: this.model.field('inline'),
          enforceReadonlyPlanning: this.model.field('enforceReadonlyPlanning'),
          injectSpecIndex: this.model.field('injectSpecIndex'),
          docFileBudgetKB: this.model.field('docFileBudgetKB'),
          docTotalBudgetKB: this.model.field('docTotalBudgetKB'),
        };
      }

      /**
       * Build the face the slot registration injects.
       * @returns the form snapshot hook and the staged-form actions.
       */
      inject() {
        const call = (name) => (...args) => {
          if (!this.model) return undefined;
          return this.model.actions()[name](...args);
        };
        return {
          hooks: { trellisConfig: this.store },
          edit: call('edit'),
          resetField: call('resetField'),
          save: call('save'),
          discard: call('discard'),
        };
      }

      /** Release every subscription. */
      dispose() {
        if (this.mirrorOff) this.mirrorOff();
        if (this.modelOff) this.modelOff();
        if (this.model) this.model.dispose();
        this.mirrorOff = null;
        this.modelOff = null;
        this.model = null;
      }
    }

    /** One labelled checkbox row for a boolean config field. */
    function BooleanRow(props) {
      const { id, label, hint, checked, disabled, onToggle } = props;
      return react.createElement(
        'div',
        { style: { margin: '12px 0 2px' } },
        react.createElement(
          'label',
          { htmlFor: id, style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 } },
          react.createElement('input', {
            id,
            type: 'checkbox',
            checked,
            disabled,
            onChange: (e) => onToggle(e.target.checked),
          }),
          label,
        ),
        hint
          ? react.createElement(
              'p',
              { style: { margin: '4px 0 0', color: 'var(--dsw-alias-label-secondary)', fontSize: 12 } },
              hint,
            )
          : null,
      );
    }

    /**
     * Render this entry's configuration: the one-liner when the page asks for a
     * summary, otherwise the shared form with its staged fields and one save.
     * @param {object} props the view asked for, locale copy, the form snapshot,
     *   its actions, and the injected slot face.
     * @returns {unknown} the summary line, or the form.
     */
    function TrellisConfigCard(props) {
      const { t } = props;
      if (props.view === 'summary') return t('desc');
      const state = props.useTrellisConfig((snapshot) => snapshot);
      const disabled = !state.writable;
      const field = (name) => state[name] || { text: '', overridden: false, invalid: false };

      const onBrowse = () => {
        const ws = clientCtx && clientCtx.uiWorkspace;
        if (!ws || typeof ws.pickDirectory !== 'function') {
          setBrowseError(true);
          return;
        }
        ws.pickDirectory()
          .then((picked) => {
            if (picked === null || picked === undefined) return;
            const normalized = String(picked).trim().replace(/\\/g, '/');
            if (!normalized) return;
            const current = listFromText(field('allowlist').text);
            if (current.includes(normalized)) return;
            props.edit('allowlist', current.concat(normalized).join(', '));
          })
          .catch(() => setBrowseError(true));
      };

      const [browseError, setBrowseError] = react.useState(false);
      react.useEffect(() => {
        if (!browseError) return undefined;
        const timer = setTimeout(() => setBrowseError(false), 2600);
        return () => clearTimeout(timer);
      }, [browseError]);

      if (!state.available) {
        // The Host does not (yet) serve this entry. Say so, and name what it
        // does serve, so a mis-resolved entry id is diagnosable from the page
        // itself instead of showing up as an unexplained blank.
        const served = Array.isArray(state.served) ? state.served : [];
        return react.createElement(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          react.createElement(
            'p',
            { role: 'status', style: { margin: 0, color: 'var(--dsw-alias-label-tertiary)', fontSize: 13 } },
            t('unavailable'),
          ),
          react.createElement(
            'p',
            {
              style: {
                margin: 0,
                color: 'var(--dsw-alias-label-tertiary)',
                fontSize: 12,
                fontFamily: 'var(--ds-font-family-code)',
                overflowWrap: 'anywhere',
              },
            },
            `${t('servedNamespaces')} ${served.length ? served.join(', ') : t('noneServed')}`,
          ),
        );
      }

      return react.createElement(
        primitives.SettingsForm,
        { labels: formLabels(t), state, onSave: props.save, onDiscard: props.discard },
        react.createElement(primitives.SettingsValueField, {
          id: 'trellis-config-allowlist',
          label: t('allowlist'),
          hint: t('allowlistHint'),
          overriddenLabel: t('overridden'),
          resetLabel: t('reset'),
          invalidLabel: t('invalidNumber'),
          disabled,
          ...field('allowlist'),
          onEdit: (text) => props.edit('allowlist', text),
          onReset: () => props.resetField('allowlist'),
        }),
        react.createElement(
          'div',
          { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          react.createElement(
            'button',
            { type: 'button', style: btnStyle, disabled, onClick: onBrowse },
            t('browse'),
          ),
          browseError
            ? react.createElement(
                'p',
                { style: { margin: 0, color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 }, role: 'alert' },
                t('browseFailed'),
              )
            : null,
        ),
        react.createElement(primitives.SettingsValueField, {
          id: 'trellis-config-inject-step',
          label: t('injectStep'),
          hint: t('injectStepHint'),
          overriddenLabel: t('overridden'),
          resetLabel: t('reset'),
          invalidLabel: t('invalidNumber'),
          numeric: true,
          disabled,
          ...field('injectStep'),
          onEdit: (text) => props.edit('injectStep', text),
          onReset: () => props.resetField('injectStep'),
        }),
        react.createElement(primitives.SettingsValueField, {
          id: 'trellis-config-skip-keywords',
          label: t('skipKeywords'),
          hint: t('skipKeywordsHint'),
          overriddenLabel: t('overridden'),
          resetLabel: t('reset'),
          invalidLabel: t('invalidNumber'),
          disabled,
          ...field('skipKeywords'),
          onEdit: (text) => props.edit('skipKeywords', text),
          onReset: () => props.resetField('skipKeywords'),
        }),
        react.createElement(BooleanRow, {
          id: 'trellis-config-inline',
          label: t('inline'),
          checked: field('inline').text === 'true',
          disabled,
          onToggle: (next) => props.edit('inline', next ? 'true' : 'false'),
        }),
        react.createElement(BooleanRow, {
          id: 'trellis-config-readonly',
          label: t('enforceReadonlyPlanning'),
          hint: t('enforceReadonlyPlanningHint'),
          checked: field('enforceReadonlyPlanning').text === 'true',
          disabled,
          onToggle: (next) => props.edit('enforceReadonlyPlanning', next ? 'true' : 'false'),
        }),
        react.createElement(BooleanRow, {
          id: 'trellis-config-spec-index',
          label: t('injectSpecIndex'),
          hint: t('injectSpecIndexHint'),
          checked: field('injectSpecIndex').text === 'true',
          disabled,
          onToggle: (next) => props.edit('injectSpecIndex', next ? 'true' : 'false'),
        }),
        react.createElement(primitives.SettingsValueField, {
          id: 'trellis-config-doc-file-budget',
          label: t('docFileBudget'),
          hint: t('docFileBudgetHint'),
          overriddenLabel: t('overridden'),
          resetLabel: t('reset'),
          invalidLabel: t('invalidNumber'),
          numeric: true,
          disabled,
          ...field('docFileBudgetKB'),
          onEdit: (text) => props.edit('docFileBudgetKB', text),
          onReset: () => props.resetField('docFileBudgetKB'),
        }),
        react.createElement(primitives.SettingsValueField, {
          id: 'trellis-config-doc-total-budget',
          label: t('docTotalBudget'),
          hint: t('docTotalBudgetHint'),
          overriddenLabel: t('overridden'),
          resetLabel: t('reset'),
          invalidLabel: t('invalidNumber'),
          numeric: true,
          disabled,
          ...field('docTotalBudgetKB'),
          onEdit: (text) => props.edit('docTotalBudgetKB', text),
          onReset: () => props.resetField('docTotalBudgetKB'),
        }),
      );
    }

    // #endregion

    // #region lib/types/client/trellis-task-chip.js

    // NOTE: stage lanes are NOT maintained here anymore — the board payload
    // ships `tracks` (single source of truth: lib/state.js TRACKS), so the
    // client never holds its own track copy (design review P1 convergence).

    function chipTypeLabel(summary, t) {
      const key = summary.workType && summary.workType[0].toUpperCase() + summary.workType.slice(1);
      const localized = key && t('workType' + key);
      const type = localized && localized !== 'workType' + key ? localized : summary.workType || '';
      return [type, summary.stage].filter(Boolean).join(' · ');
    }

    function stageDisplayName(stg) {
      if (!stg) return '';
      const map = {
        prd: '需求',
        design: '方案',
        'design-review': '评审',
        impl: '实现',
        review: '审查',
        check: '验收',
        finish: '交付',
        report: '报告',
        analyze: '分析',
        fix: '修复',
        'fix-note': '备忘',
        scan: '扫描',
        apply: '实施',
        done: '完成',
      };
      return map[stg] || stg;
    }

    function renderIcon(name, props) {
      const p = props || {};
      const size = p.size || 14;
      const s = {
        width: size,
        height: size,
        flex: 'none',
        verticalAlign: 'middle',
        stroke: p.color || 'currentColor',
        display: 'inline-block',
        ...(p.style || {}),
      };
      const baseProps = {
        xmlns: 'http://www.w3.org/2000/svg',
        viewBox: '0 0 24 24',
        fill: 'none',
        strokeWidth: p.strokeWidth || 1.75, // 默认 1.75px，比生硬的 2px 更加纤细高级
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        style: s,
        'aria-hidden': 'true',
      };
      switch (name) {
        case 'sparkles':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('path', { d: 'm12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z' }),
            react.createElement('path', { d: 'M5 3v4' }),
            react.createElement('path', { d: 'M19 17v4' }),
            react.createElement('path', { d: 'M3 5h4' }),
            react.createElement('path', { d: 'M17 19h4' }),
          );
        case 'maximize':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('polyline', { points: '15 3 21 3 21 9' }),
            react.createElement('polyline', { points: '9 21 3 21 3 15' }),
            react.createElement('line', { x1: '21', y1: '3', x2: '14', y2: '10' }),
            react.createElement('line', { x1: '3', y1: '21', x2: '10', y2: '14' }),
          );
        case 'close':
        case 'x':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('line', { x1: '18', y1: '6', x2: '6', y2: '18' }),
            react.createElement('line', { x1: '6', y1: '6', x2: '18', y2: '18' }),
          );
        case 'search':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('circle', { cx: '11', cy: '11', r: '8' }),
            react.createElement('line', { x1: '21', y1: '21', x2: '16.65', y2: '16.65' }),
          );
        case 'fileText':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' }),
            react.createElement('polyline', { points: '14 2 14 8 20 8' }),
            react.createElement('line', { x1: '16', y1: '13', x2: '8', y2: '13' }),
            react.createElement('line', { x1: '16', y1: '17', x2: '8', y2: '17' }),
          );
        case 'externalLink':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }),
            react.createElement('polyline', { points: '15 3 21 3 21 9' }),
            react.createElement('line', { x1: '10', y1: '14', x2: '21', y2: '3' }),
          );
        case 'folder':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('path', { d: 'M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z' }),
          );
        case 'chevronRight':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('polyline', { points: '9 18 15 12 9 6' }),
          );
        case 'chevronDown':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('polyline', { points: '6 9 12 15 18 9' }),
          );
        case 'arrowRight':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('path', { d: 'M5 12h14' }),
            react.createElement('path', { d: 'm13 6 6 6-6 6' }),
          );
        case 'check':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('polyline', { points: '20 6 9 17 4 12' }),
          );
        // Stroke-only triangle: renderIcon hardcodes fill:'none' on baseProps,
        // so a filled polygon would render invisible here.
        case 'play':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('path', { d: 'M7 4.5v15l13-7.5-13-7.5Z' }),
          );
        // Stop glyph for "clear this session's active task" (stroke square, so
        // it inherits the same fill:'none' treatment as every other icon).
        case 'stop':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('rect', { x: 6, y: 6, width: 12, height: 12, rx: 2.5 }),
          );
        case 'alertTriangle':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('path', { d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z' }),
            react.createElement('line', { x1: '12', y1: '9', x2: '12', y2: '13' }),
            react.createElement('line', { x1: '12', y1: '17', x2: '12.01', y2: '17' }),
          );
        case 'clock':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('circle', { cx: '12', cy: '12', r: '10' }),
            react.createElement('polyline', { points: '12 6 12 12 16 14' }),
          );
        // Work-type glyphs for the expanded-board type badge (feat uses 'sparkles').
        case 'bug':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('path', { d: 'm8 2 1.88 1.88' }),
            react.createElement('path', { d: 'M14.12 3.88 16 2' }),
            react.createElement('path', { d: 'M9 7.13v-1a3 3 0 1 1 6 0v1' }),
            react.createElement('path', { d: 'M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6' }),
            react.createElement('path', { d: 'M12 20v-9' }),
            react.createElement('path', { d: 'M6 13H2' }),
            react.createElement('path', { d: 'M22 13h-4' }),
          );
        case 'refresh':
          return react.createElement(
            'svg',
            baseProps,
            react.createElement('path', { d: 'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8' }),
            react.createElement('path', { d: 'M21 3v5h-5' }),
            react.createElement('path', { d: 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16' }),
            react.createElement('path', { d: 'M8 16H3v5' }),
          );
        default:
          return null;
      }
    }

    // #region lib/types/client/trellis-kanban.js
    //
    // Design v2 (feat-10-21, prototype variant A "quiet list · current task on
    // top"): one accent color, type as plain text, two-line rows, actions on
    // hover, steps kept visible. See the task's design.md for the full spec.

    var TB = {
      color: {
        // Real host tokens only (no bg-layer-0); fallbacks are the standalone light palette.
        surface: 'var(--dsw-alias-bg-base, #FFFFFF)',
        surfaceRaised: 'var(--dsw-alias-bg-layer-1, #FFFFFF)',
        text: 'var(--dsw-alias-label-primary, #0F172A)',
        textSecondary: 'var(--dsw-alias-label-secondary, #475569)',
        textMuted: 'color-mix(in srgb, var(--dsw-alias-label-tertiary, #64748B) 70%, var(--dsw-alias-label-primary, #0F172A))',
        border: 'var(--dsw-alias-border-l1, #E2E8F0)',
        borderStrong: 'var(--dsw-alias-border-l2, #CBD5E1)',
        brand: 'var(--dsw-alias-state-business-primary, #185DDD)',
        success: 'var(--dsw-alias-state-success-primary, #3BAF62)',
        warn: 'var(--dsw-alias-state-warn-primary, #F59E0B)',
        danger: 'var(--dsw-alias-state-error-primary, #EF4444)',
        // Desaturated state fills for dots / icons / step rings (never text).
        successSoft: 'color-mix(in srgb, var(--dsw-alias-state-success-primary, #3BAF62) 80%, var(--dsw-alias-label-secondary, #475569))',
        warnSoft: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary, #F59E0B) 80%, var(--dsw-alias-label-secondary, #475569))',
        dangerSoft: 'color-mix(in srgb, var(--dsw-alias-state-error-primary, #EF4444) 80%, var(--dsw-alias-label-secondary, #475569))',
        // Neutral fill for completed progress (green stays on dots / ticks only).
        doneFill: 'color-mix(in srgb, var(--dsw-alias-label-tertiary, #64748B) 45%, transparent)',
        // Accent fills are not text colors: labels mix toward the foreground.
        brandText: 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #185DDD) 55%, var(--dsw-alias-label-primary, #0F172A))',
        warnText: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary, #F59E0B) 50%, var(--dsw-alias-label-primary, #0F172A))',
        dangerText: 'color-mix(in srgb, var(--dsw-alias-state-error-primary, #EF4444) 55%, var(--dsw-alias-label-primary, #0F172A))',
        // Fixed deep blue paired with white glyphs (spec 23: explicit pair).
        brandSolid: '#185DDD',
        // Quiet surfaces.
        well: 'color-mix(in srgb, var(--dsw-alias-label-primary, #0F172A) 4%, var(--dsw-alias-bg-base, #FFFFFF))',
        hover: 'color-mix(in srgb, var(--dsw-alias-label-primary, #0F172A) 5%, transparent)',
        // Selected table row in the expanded board (the one tinted selection).
        brandTint: 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #185DDD) 9%, transparent)',
        track: 'color-mix(in srgb, var(--dsw-alias-label-primary, #0F172A) 9%, transparent)',
        brandHalf: 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #185DDD) 45%, transparent)',
      },
      // Type scale (feat-10-24): four steps only, no half pixels.
      T: { xs: 11, sm: 12, md: 13, lg: 15 },
      // Radius scale (feat-10-24): surfaces 10, cards 8, rows/controls 6, chips 4.
      R: { lg: '10px', md: '8px', sm: '6px', xs: '4px', pill: '9999px' },
      S: {
        popover:
          '0 0 0 1px var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.1)), 0 4px 12px -2px rgba(0, 0, 0, 0.08), 0 12px 32px -8px rgba(0, 0, 0, 0.16)',
        modal:
          '0 0 0 1px var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.1)), 0 4px 12px -2px rgba(0, 0, 0, 0.08), 0 24px 64px -16px rgba(0, 0, 0, 0.24)',
        // Selected segment in the segmented filter control.
        segment: '0 0 0 1px var(--dsw-alias-border-l1, rgba(15, 23, 42, 0.06)), 0 1px 2px rgba(0, 0, 0, 0.08)',
      },
      font: {
        mono: 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace',
      },
    };

    const isRunning = (task) => task.phase === 'in_progress' || task.phase === 'in_progress-inline';
    const isPlanning = (task) => task.phase === 'planning' || task.phase === 'planning-inline';
    const isDone = (task) => task.phase === 'completed' || task.archived === true || task.status === 'completed';

    /** Phase color for status dots: blue running, green done, hollow gray planning. */
    function phaseDotColor(phase) {
      if (phase === 'in_progress' || phase === 'in_progress-inline') return TB.color.brand;
      if (phase === 'completed') return TB.color.successSoft;
      return TB.color.textMuted;
    }
    function taskPct(task) {
      if (isDone(task)) return 100;
      const total = task.totalSteps || 0;
      return total > 0 ? Math.min(100, Math.round(((task.completedSteps || 0) / total) * 100)) : 0;
    }

    function taskTypeLabel(workType, t) {
      const key = workType && workType[0].toUpperCase() + workType.slice(1);
      const localized = key && t('workType' + key);
      return localized && localized !== 'workType' + key ? localized : workType || '';
    }

    const TYPE_ICON = { feat: 'sparkles', issue: 'bug', refactor: 'refresh' };

    /**
     * Neutral outlined work-type badge (feat-10-22): a distinct glyph per type
     * makes 功能/缺陷/重构 scannable without adding hues (single-accent v2).
     */
    function TypeBadge(props) {
      const { workType, t } = props;
      const icon = TYPE_ICON[workType];
      // Unknown/missing type: fall back to plain text rather than an empty pill.
      if (!icon) return react.createElement('span', { style: { fontSize: TB.T.sm, color: TB.color.textSecondary } }, taskTypeLabel(workType, t));
      return react.createElement(
        'span',
        {
          'data-work-type': workType || '',
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            maxWidth: '100%',
            height: 20,
            padding: '0 7px',
            boxSizing: 'border-box',
            border: '1px solid ' + TB.color.borderStrong,
            borderRadius: TB.R.pill,
            fontSize: TB.T.xs,
            fontWeight: 500,
            color: TB.color.textSecondary,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
          },
        },
        renderIcon(icon, { size: 12, color: TB.color.textSecondary }),
        react.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, taskTypeLabel(workType, t)),
      );
    }

    /**
     * Scoped interaction sheet. Inline styles keep structure and theme colors
     * (the contrast tests read them); this sheet only layers pseudo-classes,
     * reveal-on-hover, transitions and keyframes on `.tw-*` classes. Hover
     * fills use !important so they win over inline `transparent`. Idempotent;
     * a no-op without a DOM (tests).
     */
    const TW_STYLE_ID = 'trellis-kanban-styles';
    const TW_CSS = `
      .tw-focus:focus { outline: none; }
      .tw-focus:focus-visible { outline: 2px solid ${TB.color.brand}; outline-offset: 2px; }
      .tw-list:focus, .tw-list:focus-visible { outline: none; }
      .tw-row, .tw-tr, .tw-icon-btn, .tw-chip, .tw-ghost, .tw-art, .tw-tab { transition: background-color .12s ease, color .12s ease, opacity .12s ease, box-shadow .12s ease; }
      .tw-row:hover, .tw-row[data-selected="true"], .tw-list:focus-visible .tw-row[data-selected="true"] { background: ${TB.color.hover} !important; }
      .tw-row .tw-go { opacity: 0; }
      .tw-row:hover .tw-go, .tw-row[data-selected="true"] .tw-go, .tw-go:focus-visible { opacity: 1; }
      .tw-go:not(:disabled):hover { background: color-mix(in srgb, ${TB.color.brand} 12%, transparent) !important; }
      /* Parent-child rows: the connector and tag are inline (contrast tests read
         inline styles); only their interaction states live here. */
      .tw-chain-link, .tw-chain-toggle, .tw-chain-pill { transition: color .12s ease, background-color .12s ease; }
      .tw-chain-toggle:hover { background: ${TB.color.hover} !important; color: ${TB.color.text} !important; }
      .tw-tr:not([data-selected="true"]):hover { background: ${TB.color.hover} !important; }
      .tw-icon-btn:hover, .tw-ghost:not(:disabled):hover, .tw-tab:not([aria-pressed="true"]):hover { background: ${TB.color.hover} !important; color: ${TB.color.text} !important; }
      .tw-chip:hover, .tw-chip[data-open="true"] { background: ${TB.color.hover} !important; color: ${TB.color.text} !important; box-shadow: inset 0 0 0 1px ${TB.color.borderStrong} !important; }
      .tw-tab[aria-pressed="true"] { box-shadow: ${TB.S.segment}; }
      .tw-list:focus-visible { box-shadow: inset 0 0 0 2px ${TB.color.brand}; border-radius: ${TB.R.md}; }
      .tw-chip .tw-chevron { transition: transform .2s ease; }
      .tw-chip[data-open="true"] .tw-chevron { transform: rotate(180deg); }
      .tw-art:hover { background: ${TB.color.hover} !important; color: ${TB.color.text} !important; }
      .tw-art .tw-ext { opacity: 0; } .tw-art:hover .tw-ext, .tw-art:focus-visible .tw-ext { opacity: 1; }
      .tw-primary:not(:disabled):hover { filter: brightness(1.06); }
      .tw-input:focus { box-shadow: inset 0 0 0 1px ${TB.color.brand}, 0 0 0 3px color-mix(in srgb, ${TB.color.brand} 18%, transparent) !important; }
      .tw-pop { animation: tw-pop .12s ease-out; }
      .tw-overlay { animation: tw-fade .12s ease-out; }
      .tw-modal { animation: tw-modal .16s ease-out; }
      /* Bound task: static halo (inline boxShadow) plus ONE entry pulse, never a loop. */
      .tw-live { animation: tw-live .6s ease-out 1; }
      .tw-skeleton { background: linear-gradient(90deg, ${TB.color.well} 0%, ${TB.color.hover} 50%, ${TB.color.well} 100%) !important;
        background-size: 200% 100% !important; animation: tw-shimmer 1.3s linear infinite; }
      @keyframes tw-pop { from { opacity: 0; transform: translateY(-2px); } to { opacity: 1; transform: none; } }
      @keyframes tw-fade { from { opacity: 0; } to { opacity: 1; } }
      @keyframes tw-modal { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
      @keyframes tw-live {
        0% { box-shadow: 0 0 0 0 color-mix(in srgb, ${TB.color.brand} 45%, transparent); }
        100% { box-shadow: 0 0 0 2px color-mix(in srgb, ${TB.color.brand} 20%, transparent); }
      }
      @keyframes tw-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
      .tw-scroll::-webkit-scrollbar { width: 6px; height: 6px; }
      .tw-scroll::-webkit-scrollbar-track { background: transparent; }
      .tw-scroll::-webkit-scrollbar-thumb { background: ${TB.color.borderStrong}; border-radius: 999px; }
      @media (prefers-reduced-motion: reduce) {
        .tw-pop, .tw-overlay, .tw-modal, .tw-live, .tw-skeleton { animation: none !important; }
        .tw-row, .tw-tr, .tw-icon-btn, .tw-chip, .tw-ghost, .tw-art, .tw-tab, .tw-chip .tw-chevron, .tw-go, .tw-chain-link, .tw-chain-toggle, .tw-chain-pill { transition: none !important; }
      }
    `;
    function ensureStyles() {
      if (typeof document === 'undefined' || !document.head) return;
      if (document.getElementById(TW_STYLE_ID)) return;
      const el = document.createElement('style');
      el.id = TW_STYLE_ID;
      el.textContent = TW_CSS;
      document.head.appendChild(el);
    }

    // ---- primitives -------------------------------------------------------

    /**
     * Status dot; `live` marks the session-bound task with a static 2px brand
     * halo (plus one entry pulse from `.tw-live`), never an endless loop.
     */
    function Dot(props) {
      const { color, live, hollow, size } = props;
      const s = size || 6;
      const halo = live ? '0 0 0 2px color-mix(in srgb, ' + TB.color.brand + ' 20%, transparent)' : null;
      const ring = hollow ? 'inset 0 0 0 1.5px ' + color : null;
      return react.createElement('span', {
        className: live ? 'tw-live' : undefined,
        'aria-hidden': 'true',
        'data-live': live ? 'true' : undefined,
        style: {
          width: s,
          height: s,
          borderRadius: '50%',
          flex: 'none',
          boxSizing: 'border-box',
          background: hollow ? 'transparent' : color,
          boxShadow: [ring, halo].filter(Boolean).join(', ') || undefined,
        },
      });
    }

    /** Thin progress bar (track + fill). */
    function ProgressBar(props) {
      const { pct, done, height, style } = props;
      return react.createElement(
        'span',
        {
          'aria-hidden': 'true',
          style: {
            display: 'block',
            height: height || 3,
            borderRadius: TB.R.pill,
            background: TB.color.track,
            overflow: 'hidden',
            ...(style || {}),
          },
        },
        react.createElement('span', {
          style: {
            display: 'block',
            height: '100%',
            width: (pct || 0) + '%',
            borderRadius: TB.R.pill,
            // Completed progress is neutral; green is reserved for dots and ticks.
            background: done ? TB.color.doneFill : TB.color.brand,
            transition: 'width .25s ease',
          },
        }),
      );
    }

    /** Inline anomaly flag: blocked > pending verification; null otherwise. */
    function AnomalyFlag(props) {
      const { task, t } = props;
      const blocked = task.hasBlocked === true;
      const verifying = !blocked && task.hasPendingVerification === true;
      if (!blocked && !verifying) return null;
      return react.createElement(
        'span',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 3,
            fontSize: TB.T.xs,
            fontWeight: 600,
            whiteSpace: 'nowrap',
            color: blocked ? TB.color.dangerText : TB.color.warnText,
          },
        },
        renderIcon(blocked ? 'alertTriangle' : 'clock', { size: 11, color: blocked ? TB.color.dangerSoft : TB.color.warnSoft, strokeWidth: 2 }),
        blocked ? t('blocked') : t('pendingVerification'),
      );
    }

    /** Square ghost icon button (28px) for headers. */
    function IconButton(props) {
      const { icon, label, onClick, size } = props;
      const box = size || 28;
      return react.createElement(
        'button',
        {
          type: 'button',
          title: label,
          'aria-label': label,
          onClick,
          className: 'tw-icon-btn tw-focus',
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: box,
            height: box,
            padding: 0,
            margin: 0,
            cursor: 'pointer',
            color: TB.color.textMuted,
            background: 'transparent',
            border: 'none',
            borderRadius: TB.R.sm,
            flex: 'none',
          },
        },
        renderIcon(icon, { size: box > 30 ? 16 : 14 }),
      );
    }

    /** Text button: 'primary' (brand fill), 'ghost' (hairline), 'quiet' (text only). */
    function TextButton(props) {
      const { kind, icon, iconAfter, label, onClick, disabled, ariaLabel, title } = props;
      const primary = kind === 'primary';
      return react.createElement(
        'button',
        {
          type: 'button',
          disabled: !!disabled,
          onClick,
          title,
          'aria-label': ariaLabel,
          className: (primary ? 'tw-primary' : 'tw-ghost') + ' tw-focus',
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            height: 28,
            padding: '0 12px',
            margin: 0,
            font: 'inherit',
            fontSize: TB.T.sm,
            lineHeight: '18px',
            fontWeight: primary ? 600 : 500,
            whiteSpace: 'nowrap',
            borderRadius: TB.R.sm,
            border: 'none',
            cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.5 : 1,
            // Primary: fixed deep blue + white label (explicit pair, readable in both themes).
            background: primary ? TB.color.brandSolid : 'transparent',
            color: primary ? '#FFFFFF' : kind === 'ghost' ? TB.color.textSecondary : TB.color.textMuted,
            boxShadow: kind === 'ghost' ? 'inset 0 0 0 1px ' + TB.color.borderStrong : 'none',
          },
        },
        icon ? renderIcon(icon, { size: 13, color: primary ? '#FFFFFF' : 'currentColor' }) : null,
        label,
        iconAfter ? renderIcon(iconAfter, { size: 13, color: primary ? '#FFFFFF' : 'currentColor' }) : null,
      );
    }

    /** Keyboard hint chip (e.g. ↑↓, ↵, ⌘K). */
    function Kbd(props) {
      return react.createElement(
        'span',
        {
          'aria-hidden': 'true',
          style: {
            font: '600 ' + TB.T.xs + 'px/16px ' + TB.font.mono,
            padding: '0 5px',
            borderRadius: TB.R.xs,
            color: TB.color.textMuted,
            boxShadow: 'inset 0 0 0 1px ' + TB.color.borderStrong,
            whiteSpace: 'nowrap',
          },
        },
        props.children,
      );
    }

    /** Centered empty / failed state with an icon, message and optional action. */
    function EmptyState(props) {
      const { icon, text, actionLabel, onAction, tone } = props;
      return react.createElement(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            padding: '32px 16px',
            textAlign: 'center',
          },
        },
        react.createElement(
          'span',
          {
            style: {
              width: 40,
              height: 40,
              borderRadius: TB.R.md,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: TB.color.well,
            },
          },
          renderIcon(icon, { size: 18, color: tone === 'danger' ? TB.color.dangerSoft : TB.color.textMuted }),
        ),
        react.createElement('span', { style: { fontSize: TB.T.sm, color: TB.color.textSecondary } }, text),
        actionLabel ? react.createElement(TextButton, { kind: 'ghost', label: actionLabel, onClick: onAction }) : null,
      );
    }

    /** Shimmering placeholder rows while the board loads. */
    function SkeletonRows() {
      const bar = (w, h) =>
        react.createElement('span', { className: 'tw-skeleton', style: { display: 'block', width: w, height: h, borderRadius: TB.R.xs, background: TB.color.well } });
      return react.createElement(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 14, padding: '12px 18px 20px' } },
        react.createElement('span', { className: 'tw-skeleton', style: { display: 'block', height: 120, borderRadius: TB.R.md, background: TB.color.well } }),
        [220, 170, 200].map((w, i) =>
          react.createElement(
            'div',
            { key: i, style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            bar(w, 10),
            bar(110, 8),
          ),
        ),
      );
    }

    /** Small "section" label used for groups (进行中 3, 产物, 步骤 …). */
    function SectionLabel(props) {
      const { label, count, style } = props;
      // `as` lets phrasing-content callers (e.g. inside a <button>) avoid a div.
      return react.createElement(
        props.as || 'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: TB.T.xs,
            lineHeight: '16px',
            fontWeight: 600,
            letterSpacing: '0.02em',
            color: TB.color.textMuted,
            ...(style || {}),
          },
        },
        react.createElement('span', null, label),
        typeof count === 'number'
          ? react.createElement('span', { style: { fontWeight: 500, fontVariantNumeric: 'tabular-nums' } }, String(count))
          : null,
        props.children,
      );
    }

    // ---- step list ---------------------------------------------------------

    /**
     * Index of the step to emphasise: the first non-completed step. Display
     * only — the push prompt still uses the host-computed `task.activeStep`.
     */
    function currentStepIndex(steps) {
      return steps.findIndex((st) => st && st.status !== 'completed');
    }

    function stepStatusLabel(status, t) {
      if (status === 'completed') return t('stepCompleted');
      if (status === 'in_progress') return t('stepInProgress');
      if (status === 'verifying') return t('pendingVerification');
      if (status === 'blocked') return t('blocked');
      return t('stepPending');
    }

    function StepIcon(props) {
      const { status, current } = props;
      const base = {
        width: 16,
        height: 16,
        borderRadius: '50%',
        flex: 'none',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        boxSizing: 'border-box',
        position: 'relative',
        zIndex: 1,
        marginTop: 1,
        background: TB.color.surfaceRaised,
      };
      if (status === 'completed') {
        return react.createElement('span', { style: { ...base, background: TB.color.brandSolid } }, renderIcon('check', { size: 10, color: '#FFFFFF', strokeWidth: 3 }));
      }
      if (status === 'blocked') {
        return react.createElement('span', { style: { ...base, boxShadow: 'inset 0 0 0 1.5px ' + TB.color.dangerSoft } }, renderIcon('alertTriangle', { size: 9, color: TB.color.dangerSoft, strokeWidth: 2.2 }));
      }
      if (status === 'verifying') {
        return react.createElement('span', { style: { ...base, boxShadow: 'inset 0 0 0 1.5px ' + TB.color.warnSoft } }, renderIcon('clock', { size: 9, color: TB.color.warnSoft, strokeWidth: 2.2 }));
      }
      if (current || status === 'in_progress') {
        return react.createElement(
          'span',
          { style: { ...base, boxShadow: 'inset 0 0 0 1.5px ' + TB.color.brand } },
          react.createElement('span', { style: { width: 6, height: 6, borderRadius: '50%', background: TB.color.brand } }),
        );
      }
      return react.createElement('span', { style: { ...base, boxShadow: 'inset 0 0 0 1.5px ' + TB.color.borderStrong } });
    }

    /**
     * Ordered step checklist. The current step is bold, shows its status, and
     * inlines its acceptance criteria (or blocked reason). Human-gated steps
     * carry a tag. `compact` folds earlier completed steps into one summary line
     * (keeping the last completed one for context).
     */
    function StepList(props) {
      const { steps: raw, t, compact } = props;
      const steps = Array.isArray(raw) ? raw.filter((st) => st && typeof st === 'object') : [];
      if (steps.length === 0) {
        return react.createElement('div', { style: { fontSize: TB.T.sm, color: TB.color.textMuted } }, t('noSteps'));
      }
      const cur = currentStepIndex(steps);
      const keepFrom = compact ? Math.max(0, (cur < 0 ? steps.length : cur) - 1) : 0;
      const folded = compact ? keepFrom : 0;
      const visible = steps.map((st, i) => ({ st, i })).filter(({ i }) => i >= keepFrom);
      const rows = [];
      if (folded > 0) {
        rows.push({ fold: true, key: 'fold' });
      }
      visible.forEach((v) => rows.push(v));

      return react.createElement(
        'ol',
        { style: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' } },
        rows.map((row, ri) => {
          const last = ri === rows.length - 1;
          const connectorDone = row.fold || (row.st && row.st.status === 'completed');
          const connector = last
            ? null
            : react.createElement('span', {
                'aria-hidden': 'true',
                style: {
                  position: 'absolute',
                  left: 7.5,
                  top: 22,
                  bottom: -4,
                  width: 1,
                  background: connectorDone ? TB.color.brandHalf : TB.color.borderStrong,
                },
              });
          if (row.fold) {
            return react.createElement(
              'li',
              { key: 'fold', style: { position: 'relative', display: 'flex', gap: 10, alignItems: 'flex-start', padding: '5px 0' } },
              connector,
              react.createElement(StepIcon, { status: 'completed' }),
              react.createElement('span', { style: { fontSize: TB.T.sm, lineHeight: '18px', color: TB.color.textMuted } }, t('stepsFolded').replace('{n}', String(folded))),
            );
          }
          const { st, i } = row;
          const isCur = i === cur;
          const status = st.status || 'pending';
          const human = st.verification === 'human';
          const showStatus = isCur || status === 'blocked' || status === 'verifying';
          const acceptance = Array.isArray(st.acceptance) ? st.acceptance.filter(Boolean) : [];
          const sub = isCur && st.blockedReason
            ? { text: t('blocked') + '：' + st.blockedReason, color: TB.color.dangerText }
            : isCur && acceptance.length > 0
              ? { text: t('acceptanceLabel') + '：' + acceptance.join('；'), color: TB.color.textMuted }
              : null;
          return react.createElement(
            'li',
            {
              key: st.id || i,
              'data-step-current': isCur ? 'true' : undefined,
              style: { position: 'relative', display: 'flex', gap: 10, alignItems: 'flex-start', padding: '5px 0' },
            },
            connector,
            react.createElement(StepIcon, { status, current: isCur }),
            react.createElement(
              'div',
              { style: { flex: 1, minWidth: 0 } },
              react.createElement(
                'div',
                { style: { display: 'flex', alignItems: 'baseline', gap: 6, fontSize: TB.T.sm, lineHeight: '18px' } },
                react.createElement('span', { style: { flex: 'none', width: 12, fontSize: TB.T.xs, color: TB.color.textMuted, fontVariantNumeric: 'tabular-nums' } }, String(i + 1)),
                react.createElement(
                  'span',
                  {
                    title: st.title || '',
                    style: {
                      flex: '0 1 auto',
                      minWidth: 0,
                      color: isCur ? TB.color.text : status === 'completed' ? TB.color.textMuted : TB.color.textSecondary,
                      fontWeight: isCur ? 600 : 400,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: isCur ? 'normal' : 'nowrap',
                    },
                  },
                  st.title || '—',
                ),
                human
                  ? react.createElement(
                      'span',
                      {
                        style: {
                          flex: 'none',
                          fontSize: TB.T.xs,
                          lineHeight: '16px',
                          padding: '0 5px',
                          borderRadius: TB.R.xs,
                          color: TB.color.textMuted,
                          boxShadow: 'inset 0 0 0 1px ' + TB.color.borderStrong,
                        },
                      },
                      t('humanTag'),
                    )
                  : null,
                showStatus
                  ? react.createElement(
                      'span',
                      {
                        style: {
                          marginLeft: 'auto',
                          flex: 'none',
                          fontSize: TB.T.xs,
                          fontWeight: 600,
                          color: status === 'blocked' ? TB.color.dangerText : status === 'verifying' ? TB.color.warnText : TB.color.brandText,
                        },
                      },
                      stepStatusLabel(status, t),
                    )
                  : null,
              ),
              sub
                ? react.createElement('div', { style: { margin: '3px 0 2px 18px', fontSize: TB.T.xs, lineHeight: 1.5, color: sub.color } }, sub.text)
                : null,
            ),
          );
        }),
      );
    }

    // ---- popover: current-task card + grouped rows -------------------------

    /**
     * Current-session task card (popover top). Shows type · stage, title,
     * progress, the step checklist (compact by default) and the two actions:
     * push to chat (primary) and clear binding.
     */
    function CurrentTaskCard(props) {
      const { task, t, busy, onDeactivate, stepsOpen, onToggleSteps } = props;
      const [notice, setNotice] = react.useState(null);
      react.useEffect(() => {
        if (!notice) return undefined;
        const timer = setTimeout(() => setNotice(null), 2600);
        return () => clearTimeout(timer);
      }, [notice]);
      const steps = Array.isArray(task.steps) ? task.steps : [];
      const total = task.totalSteps || 0;
      const running = isRunning(task);
      // One card, no card-in-card: sections are separated by hairlines.
      const divider = (key) =>
        react.createElement('span', { key, 'aria-hidden': 'true', 'data-divider': 'true', style: { display: 'block', height: 1, margin: '2px -14px', background: TB.color.border } });
      return react.createElement(
        'div',
        {
          'data-current-card': 'true',
          style: {
            margin: '4px 10px 0',
            padding: '12px 14px',
            borderRadius: TB.R.md,
            background: TB.color.surfaceRaised,
            border: '1px solid ' + TB.color.border,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          },
        },
        react.createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: TB.T.xs, color: TB.color.textMuted } },
          react.createElement(
            'span',
            { style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, color: running ? TB.color.brandText : TB.color.textSecondary } },
            react.createElement(Dot, { color: phaseDotColor(task.phase), live: running, hollow: isPlanning(task) }),
            running ? t('phaseInProgress') : isPlanning(task) ? t('phasePlanning') : t('phaseCompleted'),
          ),
          react.createElement('span', null, [taskTypeLabel(task.workType, t), task.stage ? stageDisplayName(task.stage) : ''].filter(Boolean).join(' · ')),
          react.createElement('span', { style: { flex: 1 } }),
          react.createElement(AnomalyFlag, { task, t }),
        ),
        react.createElement(
          'div',
          { title: task.slug, style: { fontSize: TB.T.lg, fontWeight: 600, lineHeight: '22px', letterSpacing: '-0.01em', color: TB.color.text } },
          task.title,
        ),
        total > 0
          ? react.createElement(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 10, fontSize: TB.T.xs, color: TB.color.textSecondary } },
              react.createElement(ProgressBar, { pct: taskPct(task), done: isDone(task), style: { flex: 1 } }),
              react.createElement('span', { style: { fontVariantNumeric: 'tabular-nums' } }, (task.completedSteps || 0) + '/' + total + ' ' + t('stepsUnit')),
            )
          : null,
        steps.length > 0 ? divider('d1') : null,
        steps.length > 0
          ? react.createElement(
              'div',
              {
                className: 'tw-scroll',
                'data-step-section': 'true',
                style: { maxHeight: 260, overflowY: 'auto' },
              },
              react.createElement(StepList, { steps, t, compact: !stepsOpen }),
              steps.length > 3
                ? react.createElement(
                    'button',
                    {
                      type: 'button',
                      onClick: onToggleSteps,
                      'aria-expanded': !!stepsOpen,
                      className: 'tw-ghost tw-focus',
                      style: {
                        margin: '2px 0 0 20px',
                        padding: '2px 6px',
                        lineHeight: '16px',
                        border: 'none',
                        borderRadius: TB.R.sm,
                        background: 'transparent',
                        font: 'inherit',
                        fontSize: TB.T.xs,
                        color: TB.color.textMuted,
                        cursor: 'pointer',
                      },
                    },
                    stepsOpen ? t('stepsCollapse') : t('stepsExpandAll').replace('{n}', String(steps.length)),
                  )
                : null,
            )
          : null,
        divider('d2'),
        react.createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6 } },
          react.createElement(TextButton, {
            kind: 'primary',
            iconAfter: 'arrowRight',
            label: t('sendToChat'),
            disabled: busy,
            onClick: () => setNotice(injectToComposer(pushPromptFor(task)) ? 'ok' : 'fail'),
          }),
          react.createElement(TextButton, {
            kind: 'quiet',
            icon: 'stop',
            label: t('unbind'),
            title: t('deactivate'),
            ariaLabel: t('deactivate') + ': ' + task.title,
            disabled: busy,
            onClick: (event) => {
              if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
              onDeactivate();
            },
          }),
          notice
            ? react.createElement(
                'span',
                { role: 'status', style: { marginLeft: 'auto', fontSize: TB.T.xs, color: notice === 'ok' ? TB.color.textSecondary : TB.color.warnText } },
                notice === 'ok' ? t('sendToChatSuccess') : t('sendToChatFailed'),
              )
            : null,
        ),
      );
    }

    /**
     * Parent-child projection of a board payload. The host already normalises
     * `parentSlug` (self / dangling / archived / cyclic parents become null), but
     * the walk stays defensive: a dangling link makes a child a root and cycles
     * never loop forever. Pure read: no task is mutated, nothing persisted.
     */
    function buildTaskTree(tasks) {
      const bySlug = new Map();
      for (const task of tasks) bySlug.set(task.slug, task);
      const children = new Map();
      for (const task of tasks) {
        const parent = task.parentSlug;
        if (typeof parent !== 'string' || !parent || parent === task.slug || !bySlug.has(parent)) continue;
        const kids = children.get(parent) || [];
        kids.push(task);
        children.set(parent, kids);
      }
      const rootFor = (task) => {
        let cur = task;
        const seen = new Set();
        while (true) {
          const parent = cur.parentSlug;
          if (typeof parent !== 'string' || !parent || parent === cur.slug || !bySlug.has(parent) || seen.has(cur.slug)) return cur;
          seen.add(cur.slug);
          cur = bySlug.get(parent);
        }
      };
      const roots = tasks.filter((task) => rootFor(task) === task);
      // Pre-order: a parent is immediately followed by its descendants,
      // regardless of the phases the children themselves report.
      const subtree = (root) => {
        const out = [];
        const seen = new Set();
        const walk = (task, depth) => {
          if (seen.has(task.slug)) return;
          seen.add(task.slug);
          out.push({ task, depth });
          for (const kid of children.get(task.slug) || []) walk(kid, depth + 1);
        };
        walk(root, 0);
        return out;
      };
      return { bySlug, children, roots, subtree };
    }

    /** A row is visible only when every ancestor is expanded. */
    function isEntryVisible(entry, bySlug, expanded) {
      let task = entry.task;
      const seen = new Set();
      while (task && typeof task.parentSlug === 'string' && task.parentSlug && bySlug.has(task.parentSlug) && !seen.has(task.slug)) {
        seen.add(task.slug);
        const parent = bySlug.get(task.parentSlug);
        if (!expanded(parent.slug)) return false;
        task = parent;
      }
      return true;
    }

    const childGroupId = (slug) => 'trellis-kanban-children-' + String(slug).replace(/[^A-Za-z0-9_-]/g, '_');

    /** Neutral pill for the relation labels (parent / child). Text stays readable. */
    function RelationTag(props) {
      return react.createElement(
        'span',
        {
          style: {
            flex: 'none',
            display: 'inline-flex',
            alignItems: 'center',
            padding: '0 5px',
            border: '1px solid ' + TB.color.border,
            borderRadius: TB.R.pill,
            background: TB.color.well,
            fontSize: TB.T.xs,
            lineHeight: '15px',
            color: TB.color.textSecondary,
            whiteSpace: 'nowrap',
          },
        },
        props.label,
      );
    }

    /** Fold toggle: a real button with phrasing-only content, never nested. */
    function ChildToggle(props) {
      const { task, count, expanded, t, onClick } = props;
      return react.createElement(
        'button',
        {
          type: 'button',
          className: 'tw-chain-toggle tw-focus tw-chain-pill',
          'data-child-toggle': task.slug,
          'aria-expanded': expanded,
          'aria-controls': expanded ? childGroupId(task.slug) : undefined,
          'aria-label': (expanded ? t('collapseChildren') : t('expandChildren')) + ': ' + task.title,
          onClick,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 3,
            flex: 'none',
            margin: 0,
            padding: '0 6px',
            border: '1px solid ' + TB.color.border,
            borderRadius: TB.R.pill,
            background: TB.color.well,
            color: TB.color.textSecondary,
            font: 'inherit',
            cursor: 'pointer',
            height: 18,
          },
        },
        renderIcon(expanded ? 'chevronDown' : 'chevronRight', { size: 11, color: TB.color.textSecondary, strokeWidth: 2 }),
        react.createElement('span', {
          style: { fontSize: TB.T.xs, lineHeight: '15px', color: TB.color.textSecondary, whiteSpace: 'nowrap' },
        }, t('childrenCount').replace('{n}', String(count))),
      );
    }

    /**
     * Two-line popover row: title; then `type · stage · x/y · anomaly`. The
     * row is an outer layout box + a select button + one ▶ action (revealed on
     * hover / selection / focus), so the action never nests inside a button.
     */
    function KanbanTaskItem(props) {
      const { task, t, selected, busy, onSelect, onActivate } = props;
      const { depth = 0, childCount = 0, expanded = true, onToggleChildren } = props;
      const total = task.totalSteps || 0;
      const meta = [taskTypeLabel(task.workType, t), task.stage ? stageDisplayName(task.stage) : '']
        .concat(total > 0 ? [(task.completedSteps || 0) + '/' + total] : [])
        .filter(Boolean)
        .join(' · ');
      return react.createElement(
        'div',
        {
          className: 'tw-row',
          role: 'listitem',
          'data-selected': selected ? 'true' : 'false',
          'data-slug': task.slug,
          style: {
            position: 'relative',
            display: 'flex',
            alignItems: 'center',
            width: '100%',
            boxSizing: 'border-box',
            borderRadius: TB.R.sm,
            background: 'transparent',
          },
        },
        depth > 0
          ? react.createElement(
              'span',
              {
                key: 'chain',
                className: 'tw-chain-link',
                'aria-hidden': 'true',
                style: {
                  flex: 'none',
                  alignSelf: 'stretch',
                  width: 12,
                  marginLeft: 6 + (depth - 1) * 12,
                  marginRight: 2,
                  borderLeft: '1px solid ' + TB.color.borderStrong,
                },
              },
            )
          : null,
        react.createElement(
          'button',
          {
            type: 'button',
            tabIndex: -1,
            onClick: () => onSelect(task.slug),
            title: task.title + ' (' + task.slug + ')',
            'aria-current': selected ? 'true' : undefined,
            style: {
              flex: 1,
              minWidth: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'stretch',
              gap: 2,
              padding: '4px 4px 4px 10px',
              margin: 0,
              textAlign: 'left',
              font: 'inherit',
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
            },
          },
          react.createElement(
            'span',
            {
              style: {
                fontSize: TB.T.md,
                fontWeight: 500,
                lineHeight: '18px',
                color: TB.color.text,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              },
            },
            task.title,
          ),
          react.createElement(
            'span',
            { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: TB.T.xs, lineHeight: '16px', color: TB.color.textMuted, fontVariantNumeric: 'tabular-nums' } },
            childCount > 0
              ? react.createElement(RelationTag, { label: t('parentTag') })
              : null,
            depth > 0
              ? react.createElement(RelationTag, { label: t('childTag') })
              : null,
            react.createElement('span', { style: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, meta),
            react.createElement(AnomalyFlag, { task, t }),
          ),
        ),
        react.createElement(
          'button',
          {
            type: 'button',
            disabled: busy,
            title: t('activate'),
            'aria-label': t('activate') + ': ' + task.title,
            className: 'tw-go tw-focus',
            onClick: (event) => {
              if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
              onSelect(task.slug);
              onActivate(task.slug);
            },
            style: {
              flex: 'none',
              width: 28,
              height: 28,
              marginRight: 6,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 0,
              borderRadius: TB.R.sm,
              background: 'transparent',
              border: 'none',
              color: TB.color.brand,
              cursor: busy ? 'not-allowed' : 'pointer',
              opacity: busy ? 0.5 : 1,
            },
          },
          renderIcon('play', { size: 12, color: TB.color.brand, strokeWidth: 2 }),
        ),
        childCount > 0 && onToggleChildren
          ? react.createElement(ChildToggle, {
              key: 'children',
              task,
              count: childCount,
              expanded,
              t,
              onClick: (event) => {
                if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
                onToggleChildren(task.slug);
              },
            })
          : null,
      );
    }

    /**
     * Popover body: current-task card (or a pick-one prompt), then the other
     * open tasks grouped running / planning. Archived tasks are only counted
     * here (the footer opens the full board). ↑/↓ moves the selection across
     * the grouped rows; Enter binds the selected row (only when the list well
     * itself has focus, so Enter on a focused button keeps its own meaning).
     */
    function KanbanBoard(props) {
      const { board, t, selected, onSelect, busy, onActivate, onDeactivate, filter, stepsOpen, onToggleSteps } = props;
      const tasksAll = Array.isArray(board.tasks) ? board.tasks : [];
      const tasks = !filter || filter === 'all' ? tasksAll : tasksAll.filter((task) => task.workType === filter);
      const activeSlug = board.currentTask || null;
      const current = tasksAll.find((task) => task.slug === activeSlug && !isDone(task)) || null;
      const others = tasks.filter((task) => !isDone(task) && task.slug !== activeSlug);
      const tree = buildTaskTree(others);
      // Seed EVERY parent that has direct children, not just roots: a 3-level
      // chain must keep intermediate parents folded until explicitly expanded.
      const initialCollapsed = new Set(
        others.filter((task) => (tree.children.get(task.slug) || []).length > 0).map((task) => task.slug),
      );
      const [collapsed, setCollapsed] = react.useState(initialCollapsed);
      // Scripted shims may hand back their init verbatim; always keep a Set.
      // Duck-type the fold set: test harnesses and portals may create it in a
      // different realm, where `instanceof Set` is false across contexts.
      const folded = collapsed && typeof collapsed.has === 'function' ? collapsed : initialCollapsed;
      const expanded = (slug) => !folded.has(slug);
      const visible = (entry) => isEntryVisible(entry, tree.bySlug, expanded);
      const running = tree.roots.filter(isRunning);
      const planning = tree.roots.filter((root) => !isRunning(root));
      const visibleEntries = (roots) => roots.reduce((acc, root) => acc.concat(tree.subtree(root).filter(visible)), []);
      // Hidden children never take part in ↑/↓ navigation.
      const navigable = visibleEntries([...running, ...planning]).map((entry) => entry.task.slug);
      const toggleFor = (slug) => () => {
        const next = new Set(folded);
        if (next.has(slug)) next.delete(slug);
        else next.add(slug);
        setCollapsed(next);
      };

      const onKeyDown = (e) => {
        if (!e || navigable.length === 0) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const i = navigable.indexOf(selected);
          const next = i < 0 ? 0 : e.key === 'ArrowDown' ? Math.min(navigable.length - 1, i + 1) : Math.max(0, i - 1);
          const slug = navigable[next];
          onSelect(slug);
          const host = e.currentTarget;
          const el = host && host.querySelector ? host.querySelector('[data-slug="' + slug + '"]') : null;
          if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter') {
          if (e.target !== e.currentTarget) return;
          if (!busy && selected && navigable.includes(selected)) {
            e.preventDefault();
            onActivate(selected);
          }
        }
      };

      const group = (label, roots) => {
        const entries = visibleEntries(roots);
        if (entries.length === 0) return null;
        const nodeFor = (entry) => {
          const kids = tree.children.get(entry.task.slug) || [];
          // Only direct children belong in this fold: subtree() is a full
          // pre-order walk, so using it here would duplicate grandchildren.
          const childEntries = (tree.children.get(entry.task.slug) || [])
            .map((kid) => ({ task: kid, depth: entry.depth + 1 }))
            .filter((childEntry) => visible(childEntry));
          return [
            react.createElement(KanbanTaskItem, {
              key: entry.task.slug,
              task: entry.task,
              t,
              depth: entry.depth,
              childCount: kids.length,
              expanded: expanded(entry.task.slug),
              onToggleChildren: kids.length > 0 ? toggleFor(entry.task.slug) : undefined,
              selected: selected === entry.task.slug,
              busy,
              onSelect,
              onActivate,
            }),
            kids.length > 0 && expanded(entry.task.slug)
              ? react.createElement(
                  'div',
                  {
                    key: 'children-' + entry.task.slug,
                    id: childGroupId(entry.task.slug),
                    role: 'group',
                    'aria-label': t('childrenCount').replace('{n}', String(childEntries.length)),
                    style: { display: 'flex', flexDirection: 'column' },
                  },
                  childEntries.map(nodeFor),
                )
              : null,
          ];
        };
        return react.createElement(
          'div',
          { key: label, style: { display: 'flex', flexDirection: 'column' } },
          react.createElement(SectionLabel, { label, count: entries.length, style: { padding: '10px 10px 4px' } }),
          roots.map((root) => nodeFor(tree.subtree(root)[0])),
        );
      };

      return react.createElement(
        'div',
        { className: 'tw-scroll', style: KANBAN_BODY_STYLE },
        current
          ? react.createElement(CurrentTaskCard, { task: current, t, busy, onDeactivate, stepsOpen, onToggleSteps })
          : react.createElement(
              'div',
              {
                style: {
                  margin: '0 10px',
                  padding: '16px 14px',
                  borderRadius: TB.R.md,
                  background: TB.color.well,
                  fontSize: TB.T.sm,
                  color: TB.color.textSecondary,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                },
              },
              react.createElement(Dot, { color: TB.color.textMuted, hollow: true }),
              t('noCurrentTask'),
            ),
        navigable.length === 0
          ? react.createElement('div', { style: { padding: '18px 20px 8px', fontSize: TB.T.sm, color: TB.color.textMuted } }, t('noActiveTasks'))
          : react.createElement(
              'div',
              {
                className: 'tw-list',
                tabIndex: 0,
                role: 'list',
                'aria-label': t('kanbanTitle'),
                onKeyDown,
                style: { display: 'flex', flexDirection: 'column', padding: '2px 6px 6px' },
              },
              group(t('colInProgress'), running),
              group(t('colPlanning'), planning),
            ),
      );
    }

    const KANBAN_POPOVER_STYLE = {
      position: 'absolute',
      top: 'calc(100% + 6px)',
      right: 0,
      zIndex: 1000,
      width: 384,
      maxWidth: 'calc(100vw - 32px)',
      maxHeight: 'min(640px, calc(100vh - 60px))',
      display: 'flex',
      flexDirection: 'column',
      background: TB.color.surfaceRaised,
      color: TB.color.text,
      borderRadius: TB.R.lg,
      boxShadow: TB.S.popover,
      textAlign: 'left',
      overflow: 'hidden',
    };

    const KANBAN_HEADER_STYLE = {
      display: 'flex',
      alignItems: 'center',
      gap: 6,
      height: 44,
      boxSizing: 'border-box',
      padding: '0 8px 0 16px',
      borderBottom: '1px solid ' + TB.color.border,
      flex: 'none',
    };

    const KANBAN_BODY_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      overflowY: 'auto',
      flex: 1,
      minHeight: 0,
      padding: '6px 0 4px',
    };

    const KANBAN_FOOTER_STYLE = {
      display: 'flex',
      alignItems: 'center',
      gap: 8,
      height: 40,
      boxSizing: 'border-box',
      padding: '0 12px 0 10px',
      borderTop: '1px solid ' + TB.color.border,
      background: TB.color.well,
      fontSize: TB.T.xs,
      color: TB.color.textMuted,
      flex: 'none',
    };

    // Escape transformed/clipped slot ancestors (e.g. Claude's header actions).
    // Keep the popover in its anchor; only the viewport-level modal is portaled.
    function renderExpandedModal(node) {
      if (node && createPortal && typeof document !== 'undefined' && document.body) {
        return createPortal(node, document.body);
      }
      return node;
    }

    const KANBAN_MODAL_OVERLAY_STYLE = {
      position: 'fixed',
      inset: 0,
      zIndex: 2000,
      isolation: 'isolate',
      pointerEvents: 'auto',
      boxSizing: 'border-box',
      background: 'rgba(8, 10, 14, 0.42)',
      backdropFilter: 'blur(6px)',
      WebkitBackdropFilter: 'blur(6px)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: 24,
    };

    const KANBAN_MODAL_STYLE = {
      width: 'min(1280px, calc(100vw - 48px))',
      height: 'min(820px, calc(100vh - 48px))',
      display: 'flex',
      flexDirection: 'column',
      background: TB.color.surfaceRaised,
      color: TB.color.text,
      borderRadius: TB.R.lg,
      boxShadow: TB.S.modal,
      overflow: 'hidden',
    };

    /**
     * Element visibility guard for composer targeting (skip hidden inputs).
     */
    function isVisibleEl(el) {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }

    /**
     * Inject a text fragment into the DSH composer (Subtask 4). Strategy:
     *   1. visible React-controlled textarea — native value setter + input event
     *      (plain `.value =` does not update React's controlled state);
     *   2. visible contenteditable — execCommand('insertText');
     *   3. fallback: copy to clipboard (caller surfaces the notice).
     * Never touches task state — this is purely an input affordance.
     * @param {string} text text to append into the composer.
     * @returns {boolean} true when injected into the input, false when only
     *   clipboard-copied or failed (caller decides the notice text).
     */
    function injectToComposer(text) {
      const textareaSelectors = [
        'textarea[data-testid="composer-input"]',
        'textarea[data-testid="prompt-input"]',
        'textarea[placeholder]',
      ];
      for (const sel of textareaSelectors) {
        const nodes = Array.from(document.querySelectorAll(sel));
        for (const el of nodes) {
          if (!isVisibleEl(el)) continue;
          try {
            const proto = Object.getPrototypeOf(el);
            const desc = Object.getOwnPropertyDescriptor(proto, 'value');
            const next = el.value ? el.value.replace(/\s+$/, '') + ' ' + text : text;
            if (desc && desc.set) desc.set.call(el, next);
            else el.value = next;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.focus();
            return true;
          } catch {
            /* try the next candidate */
          }
        }
      }
      const editable = Array.from(document.querySelectorAll('[contenteditable="true"]')).find(isVisibleEl);
      if (editable) {
        try {
          editable.focus();
          document.execCommand('insertText', false, text);
          return true;
        } catch {
          /* fall through to clipboard */
        }
      }
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
        }
      } catch {
        /* last resort: nothing more we can do */
      }
      return false;
    }

    /**
     * Build the push-to-chat prompt for a task. The client does NOT re-derive
     * step semantics: it formats the host-computed `activeStep` verbatim, so
     * verification gates and attention priority (blocked > in_progress >
     * verifying > pending) stay aligned with the state machine.
     * @param {object} task board task record.
     * @returns {string} prompt text to inject.
     */
    function pushPromptFor(task) {
      const header = '请继续推进 Trellis 任务 ' + task.slug;
      const a = task.activeStep;
      if (a) {
        const stateTag =
          a.status === 'blocked'
            ? '（⚠️ 步骤已阻塞）'
            : a.status === 'verifying'
              ? '（待验证）'
              : a.status === 'in_progress'
                ? '（实施中）'
                : '';
        let msg =
          header +
          '，当前执行步骤 [' +
          a.id +
          '] ' +
          a.title +
          stateTag +
          '（步骤进度 ' +
          (a.index + 1) +
          '/' +
          a.total +
          '）。';
        if (a.status === 'blocked' && a.blockedReason) msg += '阻塞原因：' + a.blockedReason + '。';
        msg += '请按 Trellis 工作流继续推进。';
        return msg;
      }
      return header + '，当前处于 ' + (task.stage || '?') + ' 阶段。请按 Trellis 工作流继续推进。';
    }

    /**
     * Native file token for an artifact, with the archive-path branch so
     * archived tasks never produce dead references (design review P1):
     *   active:  @.trellis/tasks/<slug>/<name>
     *   archive: @.trellis/tasks/archive/<month>/<slug>/<name>
     * @param {object} task board task record.
     * @param {string} name artifact file name.
     * @returns {string} `@`-prefixed token the DSH composer resolves natively.
     */
    function artifactToken(task, name) {
      if (task.archived && task.month) {
        return '@.trellis/tasks/archive/' + task.month + '/' + task.slug + '/' + name;
      }
      return '@.trellis/tasks/' + task.slug + '/' + name;
    }

    /**
     * DSH-native file address for an artifact token. Mirrors the official
     * `fileAddressFor` / `sessionFileAddress` contract
     * (@deepseek-ai/dsh-client-ui-sidebar-files): the token's path (minus the
     * leading `@`) is a workspace-relative path, so it maps to a session-scoped
     * `dsh-resource://file/session/<sessionId>/<path>` address the right-sidebar
     * document preview resolves against the session's workspace. Path segments
     * are component-encoded, keeping `:` literal for drive letters.
     * @param {string} sessionId the session whose workspace resolves the path.
     * @param {string} token artifact token from {@link artifactToken}.
     * @returns {string} `dsh-resource://file/session/...` address.
     */
    function artifactResourceUrl(sessionId, token) {
      const path = (token || '').replace(/^@/, '');
      const encodeSegment = (segment) => encodeURIComponent(segment).replace(/%3A/gi, ':');
      const encodedPath = path
        .replace(/\\/g, '/')
        .split('/')
        .map(encodeSegment)
        .join('/');
      return 'dsh-resource://file/session/' + encodeSegment(sessionId) + '/' + encodedPath;
    }

    /**
     * Open an artifact file in the DSH-native document preview (right sidebar),
     * mirroring how the official chat client opens `@file` references
     * (`ctx.sidebarRight.openResource(...)`). Never touches the composer input.
     * Falls back to copying the token to the clipboard when the right-sidebar
     * service is unavailable or the open fails, so the click still yields
     * something useful without polluting the input box.
     * @param {object} ctx client root context (with `sidebarRight` injected).
     * @param {string} sessionId the session owning the artifact's workspace.
     * @param {string} token artifact token from {@link artifactToken}.
     * @returns {boolean} true when opened natively; false when only copied.
     */
    function openArtifactFile(ctx, sessionId, token) {
      try {
        const sidebar = ctx && ctx.sidebarRight;
        if (sidebar && typeof sidebar.openResource === 'function') {
          sidebar.openResource(artifactResourceUrl(sessionId, token));
          return true;
        }
      } catch {
        /* fall through to clipboard copy */
      }
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(token);
        } else {
          const ta = document.createElement('textarea');
          ta.value = token;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
        }
      } catch {
        /* nothing more we can do */
      }
      return false;
    }

    /**
     * Expanded-board details pane: meta line, title, slug, primary action by
     * state, stage segments (from board.tracks), full step checklist and
     * artifacts (opened as native file tokens).
     */
    function KanbanDetails(props) {
      const { task, t, active, busy, onActivate, onDeactivate, tracks, onOpenArtifact } = props;
      // One-shot notice: 'ok' | 'fail' | 'open-fail' | null, auto-clears.
      const [notice, setNotice] = react.useState(null);
      react.useEffect(() => {
        if (!notice) return undefined;
        const timer = setTimeout(() => setNotice(null), 2600);
        return () => clearTimeout(timer);
      }, [notice]);
      const push = (text) => setNotice(injectToComposer(text) ? 'ok' : 'fail');

      const pane = {
        flex: 'none',
        width: 360,
        minWidth: 300,
        borderLeft: '1px solid ' + TB.color.border,
        padding: '20px 20px 24px',
        display: 'flex',
        flexDirection: 'column',
        gap: 24,
        overflowY: 'auto',
        background: TB.color.surfaceRaised,
      };
      if (!task) {
        return react.createElement(
          'aside',
          { style: { ...pane, alignItems: 'center', justifyContent: 'center' } },
          react.createElement(EmptyState, { icon: 'fileText', text: t('selectTaskHint') }),
        );
      }
      const track = (task.workType && tracks && tracks[task.workType] && tracks[task.workType].stages) || null;
      const currentIndex = track ? track.indexOf(task.stage) : -1;
      const archived = isDone(task);
      const total = task.totalSteps || 0;
      const artifacts = Array.isArray(task.artifacts)
        ? task.artifacts.filter((n) => /\.(md|ya?ml|json)$/.test(n || '')).slice(0, 8)
        : [];
      const phaseLabel = archived ? t('phaseCompleted') : isPlanning(task) ? t('phasePlanning') : t('phaseInProgress');

      const actions = archived
        ? react.createElement('span', { style: { fontSize: TB.T.sm, color: TB.color.textMuted } }, t('archivedReadonly'))
        : active
          ? react.createElement(
              react.Fragment,
              null,
              react.createElement(TextButton, { kind: 'primary', iconAfter: 'arrowRight', label: busy ? t('busy') : t('sendToChat'), disabled: busy, onClick: () => push(pushPromptFor(task)) }),
              react.createElement(TextButton, { kind: 'quiet', label: t('unbind'), title: t('deactivate'), disabled: busy, onClick: onDeactivate }),
            )
          : react.createElement(TextButton, { kind: 'primary', icon: 'play', label: busy ? t('busy') : t('activateCta'), disabled: busy, onClick: onActivate });

      return react.createElement(
        'aside',
        { className: 'tw-scroll', style: pane, 'aria-label': t('detailsTitle') },
        react.createElement(
          'div',
          null,
          react.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: TB.T.xs, color: TB.color.textMuted, marginBottom: 8 } },
            react.createElement('span', null, taskTypeLabel(task.workType, t) + ' · ' + phaseLabel),
            active ? react.createElement('span', { style: { color: TB.color.brandText, fontWeight: 600 } }, '· ' + t('currentSession')) : null,
          ),
          react.createElement('div', { style: { fontSize: TB.T.lg, fontWeight: 600, lineHeight: '22px', letterSpacing: '-0.01em', color: TB.color.text } }, task.title),
          react.createElement('div', { style: { marginTop: 4, font: TB.T.xs + 'px ' + TB.font.mono, color: TB.color.textMuted, wordBreak: 'break-all' } }, task.slug),
        ),
        react.createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
          actions,
          notice
            ? react.createElement(
                'span',
                { role: 'status', style: { fontSize: TB.T.xs, color: notice === 'ok' ? TB.color.textSecondary : TB.color.warnText } },
                notice === 'ok' ? t('sendToChatSuccess') : notice === 'open-fail' ? t('openFailed') : t('sendToChatFailed'),
              )
            : null,
        ),
        track && track.length > 0
          ? react.createElement(
              'div',
              null,
              react.createElement(SectionLabel, { label: t('pipelineTitle'), style: { marginBottom: 8 } }),
              react.createElement(
                'div',
                { style: { display: 'flex', gap: 3 } },
                track.map((stg, i) =>
                  react.createElement('span', {
                    key: stg,
                    'aria-hidden': 'true',
                    style: {
                      flex: 1,
                      height: 3,
                      borderRadius: TB.R.pill,
                      background: archived || (currentIndex >= 0 && i < currentIndex) ? TB.color.brand : i === currentIndex ? TB.color.brandHalf : TB.color.track,
                    },
                  }),
                ),
              ),
              react.createElement(
                'div',
                { style: { display: 'flex', marginTop: 6 } },
                track.map((stg, i) =>
                  react.createElement(
                    'span',
                    {
                      key: stg,
                      title: stageDisplayName(stg) + ' (' + stg + ')',
                      style: {
                        flex: 1,
                        textAlign: i === 0 ? 'left' : i === track.length - 1 ? 'right' : 'center',
                        fontSize: TB.T.xs,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        fontWeight: i === currentIndex && !archived ? 600 : 400,
                        color: i === currentIndex && !archived ? TB.color.text : TB.color.textMuted,
                      },
                    },
                    stageDisplayName(stg),
                  ),
                ),
              ),
            )
          : null,
        react.createElement(
          'div',
          null,
          react.createElement(
            SectionLabel,
            { label: t('stepsTitle'), style: { marginBottom: 8 } },
            total > 0
              ? react.createElement('span', { style: { fontWeight: 500, fontVariantNumeric: 'tabular-nums' } }, (task.completedSteps || 0) + '/' + total)
              : null,
            total > 0 ? react.createElement(ProgressBar, { pct: taskPct(task), done: archived, style: { flex: 1, marginLeft: 4 } }) : null,
          ),
          react.createElement(StepList, { steps: task.steps, t }),
        ),
        react.createElement(
          'div',
          null,
          react.createElement(SectionLabel, { label: t('metaArtifacts'), style: { marginBottom: 4 } }),
          artifacts.length === 0
            ? react.createElement('div', { style: { fontSize: TB.T.sm, color: TB.color.textMuted, padding: '4px 0' } }, t('noArtifacts'))
            : artifacts.map((name) =>
                react.createElement(
                  'button',
                  {
                    key: name,
                    type: 'button',
                    className: 'tw-art tw-focus',
                    title: t('open') + ' ' + artifactToken(task, name),
                    onClick: () => {
                      const token = artifactToken(task, name);
                      const opened = onOpenArtifact ? onOpenArtifact(token) : false;
                      // Notice only on failure: a successful native open is visible already.
                      setNotice(opened ? null : 'open-fail');
                    },
                    style: {
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      width: 'calc(100% + 16px)',
                      margin: '0 -8px',
                      padding: '7px 8px',
                      border: 'none',
                      borderRadius: TB.R.sm,
                      background: 'transparent',
                      cursor: 'pointer',
                      textAlign: 'left',
                      font: TB.T.sm + 'px ' + TB.font.mono,
                      color: TB.color.textSecondary,
                    },
                  },
                  renderIcon('fileText', { size: 14, color: TB.color.textMuted }),
                  react.createElement('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, name),
                  react.createElement('span', { className: 'tw-ext', style: { display: 'inline-flex' } }, renderIcon('externalLink', { size: 12, color: TB.color.textMuted })),
                ),
              ),
        ),
      );
    }

    /**
     * Expanded board: type tabs (with counts), live title/slug search, grouped
     * table (running / planning / completed) and the details pane. Rows select
     * only; binding happens from the details pane.
     */
    function KanbanExpandedModal(props) {
      const { board, t, sessionId, selected, onSelect, busy, onActivate, onDeactivate, filter, onFilterChange, onClose } = props;
      const [query, setQuery] = react.useState('');
      // Completed group folds by default (in-memory only); a search query
      // always reveals it so matching completed tasks are never hidden.
      const [doneOpen, setDoneOpen] = react.useState(false);
      // Parent-child folds are in-memory only, keyed by parent slug so several
      // parents can be opened independently. Parents with children start folded.
      const seededTasks = board && Array.isArray(board.tasks) ? board.tasks : [];
      const seededTree = buildTaskTree(seededTasks);
      // Seed EVERY parent with direct children (including intermediate nodes
      // in a deep chain), not just roots — D4 default-fold contract.
      const initialCollapsed = new Set(
        seededTasks.filter((task) => (seededTree.children.get(task.slug) || []).length > 0).map((task) => task.slug),
      );
      const [collapsed, setCollapsed] = react.useState(initialCollapsed);
      // Duck-type the fold set: test harnesses and portals may create it in a
      // different realm, where `instanceof Set` is false across contexts.
      const folded = collapsed && typeof collapsed.has === 'function' ? collapsed : initialCollapsed;

      react.useEffect(() => {
        const onKey = (e) => {
          if (e.key === 'Escape') onClose();
          if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
            e.preventDefault();
            const input = document.getElementById('trellis-kanban-search-input');
            if (input) input.focus();
          }
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
      }, [onClose]);

      const frame = (children) =>
        react.createElement(
          'div',
          {
            style: KANBAN_MODAL_OVERLAY_STYLE,
            className: 'tw-overlay',
            onMouseDown: (e) => {
              if (e.target === e.currentTarget) onClose();
            },
          },
          react.createElement(
            'div',
            { className: 'tw-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('kanbanTitle'), style: KANBAN_MODAL_STYLE },
            children,
          ),
        );

      if (!board) return frame(react.createElement(SkeletonRows, null));

      const tasksAll = Array.isArray(board.tasks) ? board.tasks : [];
      const tracks = board.tracks || null;
      const activeSlug = board.currentTask || null;
      const q = query.trim().toLowerCase();
      const matchesQuery = (task) => !q || (task.title || '').toLowerCase().includes(q) || String(task.slug).toLowerCase().includes(q);
      const searched = tasksAll.filter(matchesQuery);
      const tasks = searched.filter((task) => !filter || filter === 'all' || task.workType === filter);
      const selectedTask = tasksAll.find((task) => task.slug === selected) || null;
      const tree = buildTaskTree(tasks);
      // Search force-expands every parent, but never flips the folded memory.
      const expanded = (slug) => q !== '' || !folded.has(slug);
      const visible = (entry) => isEntryVisible(entry, tree.bySlug, expanded);
      const visibleEntries = (roots) => roots.reduce((acc, root) => acc.concat(tree.subtree(root).filter(visible)), []);
      const toggleFor = (slug) => () => {
        if (q !== '') return;
        const next = new Set(folded);
        if (next.has(slug)) next.delete(slug);
        else next.add(slug);
        setCollapsed(next);
      };
      // [label, root tasks, collapsible] — children follow their parent's group.
      const groups = [
        [t('colInProgress'), tree.roots.filter((root) => !isDone(root) && isRunning(root)), false],
        [t('colPlanning'), tree.roots.filter((root) => !isDone(root) && !isRunning(root)), false],
        [t('colArchive'), tree.roots.filter(isDone), true],
      ];
      const doneExpanded = doneOpen || q !== '';

      const count = (wt) => searched.filter((task) => wt === 'all' || task.workType === wt).length;
      const tab = (value, label) =>
        react.createElement(
          'button',
          {
            key: value,
            type: 'button',
            'aria-pressed': (filter || 'all') === value,
            className: 'tw-tab tw-focus',
            onClick: () => onFilterChange(value),
            style: {
              height: 24,
              padding: '0 10px',
              margin: 0,
              border: 'none',
              borderRadius: TB.R.xs,
              cursor: 'pointer',
              font: 'inherit',
              fontSize: TB.T.sm,
              lineHeight: '18px',
              fontWeight: (filter || 'all') === value ? 600 : 500,
              color: (filter || 'all') === value ? TB.color.text : TB.color.textSecondary,
              // Segmented control: the pressed segment is a raised surface on the well track.
              background: (filter || 'all') === value ? TB.color.surfaceRaised : 'transparent',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              whiteSpace: 'nowrap',
            },
          },
          label,
          react.createElement('span', { style: { fontWeight: 500, color: TB.color.textMuted, fontVariantNumeric: 'tabular-nums' } }, String(count(value))),
        );

      // Shared by the column header and every row so the two never drift.
      const GRID_COLUMNS = '14px minmax(0, 1fr) 96px 64px 120px 64px';
      // Rows the user can currently see, in on-screen order (filters + fold applied).
      const visibleSlugs = groups
        .filter(([, items, collapsible]) => items.length > 0 && (!collapsible || doneExpanded))
        .reduce((acc, [, items]) => acc.concat(visibleEntries(items).map((entry) => entry.task.slug)), []);
      // Rows are not Tab stops (the list is one); expose the arrow-key
      // selection to assistive tech through aria-activedescendant.
      const rowId = (slug) => 'trellis-kanban-row-' + String(slug).replace(/[^A-Za-z0-9_-]/g, '_');
      const activeDescendant = selected && visibleSlugs.includes(selected) ? rowId(selected) : undefined;
      const onListKeyDown = (e) => {
        if (!e || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || visibleSlugs.length === 0) return;
        e.preventDefault();
        const i = visibleSlugs.indexOf(selected);
        const next = i < 0 ? 0 : e.key === 'ArrowDown' ? Math.min(visibleSlugs.length - 1, i + 1) : Math.max(0, i - 1);
        const slug = visibleSlugs[next];
        onSelect(slug);
        const host = e.currentTarget;
        const el = host && host.querySelector ? host.querySelector('[data-slug="' + slug + '"]') : null;
        if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
      };

      const row = (entry) => {
        const { task, depth } = entry;
        const isSelected = selected === task.slug;
        const isActive = activeSlug === task.slug;
        const total = task.totalSteps || 0;
        const done = isDone(task);
        return react.createElement(
          'button',
          {
            key: task.slug,
            type: 'button',
            onClick: () => onSelect(task.slug),
            title: task.title + ' (' + task.slug + ')',
            className: 'tw-tr tw-focus',
            tabIndex: -1,
            id: rowId(task.slug),
            'data-slug': task.slug,
            'data-selected': isSelected ? 'true' : 'false',
            'aria-pressed': isSelected,
            style: {
              display: 'grid',
              gridTemplateColumns: GRID_COLUMNS,
              alignItems: 'center',
              gap: 12,
              width: '100%',
              boxSizing: 'border-box',
              padding: '8px 10px 8px ' + (10 + depth * 14) + 'px',
              margin: 0,
              border: 'none',
              borderRadius: TB.R.sm,
              cursor: 'pointer',
              textAlign: 'left',
              font: 'inherit',
              background: isSelected ? TB.color.brandTint : 'transparent',
            },
          },
          react.createElement(Dot, { color: isActive ? TB.color.brand : phaseDotColor(done ? 'completed' : task.phase), live: isActive, hollow: !isActive && isPlanning(task) }),
          react.createElement(
            'span',
            { style: { minWidth: 0 } },
            react.createElement(
              'span',
              { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
              depth > 0
                ? react.createElement('span', {
                    key: 'chain',
                    className: 'tw-chain-link',
                    'aria-hidden': 'true',
                    style: {
                      flex: 'none',
                      alignSelf: 'stretch',
                      width: 8 + (depth - 1) * 8,
                      marginRight: 2,
                      borderLeft: '1px solid ' + TB.color.borderStrong,
                    },
                  })
                : null,
              (tree.children.get(task.slug) || []).length > 0
                ? react.createElement(RelationTag, { key: 'parent', label: t('parentTag') })
                : null,
              depth > 0
                ? react.createElement(RelationTag, { key: 'child', label: t('childTag') })
                : null,
              react.createElement('span', { style: { fontSize: TB.T.md, lineHeight: '20px', fontWeight: 500, color: TB.color.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, task.title),
              isActive ? react.createElement('span', { style: { flex: 'none', fontSize: TB.T.xs, fontWeight: 600, color: TB.color.brandText } }, t('currentTag')) : null,
            ),
            react.createElement('span', { style: { display: 'block', font: TB.T.xs + 'px/16px ' + TB.font.mono, color: TB.color.textMuted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, task.slug),
          ),
          react.createElement('span', { style: { display: 'flex', minWidth: 0 } }, react.createElement(TypeBadge, { workType: task.workType, t })),
          react.createElement('span', { style: { fontSize: TB.T.sm, color: TB.color.textSecondary } }, task.stage ? stageDisplayName(task.stage) : '—'),
          react.createElement(ProgressBar, { pct: taskPct(task), done }),
          react.createElement(
            'span',
            { style: { display: 'flex', justifyContent: 'flex-end', fontSize: TB.T.sm, color: TB.color.textMuted, fontVariantNumeric: 'tabular-nums' } },
            !done && (task.hasBlocked === true || task.hasPendingVerification === true)
              ? react.createElement(AnomalyFlag, { task, t })
              : total > 0
                ? (task.completedSteps || 0) + '/' + total
                : '—',
          ),
        );
      };

      // Pre-order rows: a parent is followed by its (possibly folded) children,
      // each with its own fold toggle. The toggle is a sibling of the row button.
      const renderEntries = (roots) =>
        roots.reduce((acc, root) => {
          const nodeFor = (entry) => {
            const kids = tree.children.get(entry.task.slug) || [];
            // Only direct children belong in this fold: subtree() is a full
          // pre-order walk, so using it here would duplicate grandchildren.
          const childEntries = (tree.children.get(entry.task.slug) || [])
            .map((kid) => ({ task: kid, depth: entry.depth + 1 }))
            .filter((childEntry) => visible(childEntry));
            const isExpanded = expanded(entry.task.slug);
            // The fold control sits in the SAME horizontal band as the row: a
            // flex wrapper around the (single) row button + its sibling toggle.
            // Never nest the toggle button inside the row button.
            const rowNode = row(entry);
            const toggleNode = kids.length > 0
              ? react.createElement(ChildToggle, {
                  key: 'toggle-' + entry.task.slug,
                  task: entry.task,
                  count: kids.length,
                  expanded: isExpanded,
                  t,
                  onClick: toggleFor(entry.task.slug),
                })
              : null;
            const line = toggleNode
              ? react.createElement(
                  'div',
                  {
                    key: 'line-' + entry.task.slug,
                    className: 'tw-chain-row',
                    style: { display: 'flex', alignItems: 'center', gap: 0, minWidth: 0, width: '100%' },
                  },
                  react.createElement('div', { style: { flex: 1, minWidth: 0 } }, rowNode),
                  toggleNode,
                )
              : rowNode;
            return [
              line,
              kids.length > 0 && isExpanded
                ? react.createElement(
                    'div',
                    {
                      key: 'children-' + entry.task.slug,
                      id: childGroupId(entry.task.slug),
                      role: 'group',
                      'aria-label': t('childrenCount').replace('{n}', String(childEntries.length)),
                      style: { display: 'flex', flexDirection: 'column' },
                    },
                    childEntries.map(nodeFor),
                  )
                : null,
            ];
          };
          return acc.concat(nodeFor(tree.subtree(root)[0]));
        }, []);

      return frame([
        react.createElement(
          'div',
          {
            key: 'bar',
            style: { display: 'flex', alignItems: 'center', gap: 16, minHeight: 52, boxSizing: 'border-box', padding: '10px 12px 10px 20px', borderBottom: '1px solid ' + TB.color.border, flexWrap: 'wrap' },
          },
          react.createElement('strong', { style: { fontSize: TB.T.lg, lineHeight: '22px', fontWeight: 600, letterSpacing: '-0.01em', color: TB.color.text } }, t('boardTitleShort')),
          react.createElement(
            'div',
            {
              role: 'group',
              'aria-label': t('filterAll'),
              'data-segmented': 'true',
              style: { display: 'flex', gap: 2, padding: 2, borderRadius: TB.R.sm, background: TB.color.well },
            },
            tab('all', t('filterAll')),
            tab('feat', t('filterFeat')),
            tab('issue', t('filterIssue')),
            tab('refactor', t('filterRefactor')),
          ),
          react.createElement(
            'label',
            { style: { marginLeft: 'auto', position: 'relative', display: 'flex', alignItems: 'center' } },
            react.createElement('span', { style: { position: 'absolute', left: 9, display: 'flex', pointerEvents: 'none' } }, renderIcon('search', { size: 14, color: TB.color.textMuted })),
            react.createElement('input', {
              id: 'trellis-kanban-search-input',
              type: 'search',
              className: 'tw-input',
              placeholder: t('searchPlaceholder'),
              'aria-label': t('searchPlaceholder'),
              value: query,
              onChange: (e) => setQuery(e.target.value),
              style: {
                width: 240,
                maxWidth: '40vw',
                height: 28,
                padding: '0 44px 0 30px',
                border: 'none',
                borderRadius: TB.R.sm,
                background: TB.color.well,
                color: TB.color.text,
                font: 'inherit',
                fontSize: TB.T.sm,
                outline: 'none',
                boxSizing: 'border-box',
              },
            }),
            react.createElement('span', { style: { position: 'absolute', right: 8, pointerEvents: 'none' } }, react.createElement(Kbd, null, '⌘K')),
          ),
          react.createElement(IconButton, { icon: 'close', label: t('closeLabel'), onClick: onClose }),
        ),
        react.createElement(
          'div',
          { key: 'body', style: { flex: 1, display: 'flex', minHeight: 0 } },
          react.createElement(
            'div',
            {
              className: 'tw-scroll tw-list',
              role: 'list',
              tabIndex: 0,
              'aria-label': t('kanbanTitle'),
              'aria-activedescendant': activeDescendant,
              onKeyDown: onListKeyDown,
              style: { flex: 1, minWidth: 0, overflowY: 'auto', padding: '0 12px 16px' },
            },
            // Header only labels visible rows (not an empty or fully folded table).
            visibleSlugs.length === 0
              ? null
              : react.createElement(
                  'div',
                  {
                    key: 'head',
                    'data-table-head': 'true',
                    'aria-hidden': 'true',
                    style: {
                      position: 'sticky',
                      top: 0,
                      zIndex: 1,
                      display: 'grid',
                      gridTemplateColumns: GRID_COLUMNS,
                      gap: 12,
                      // Bleeds to the list edges; inner padding lines up with row cells.
                      margin: '0 -12px',
                      padding: '10px 22px 8px',
                      borderBottom: '1px solid ' + TB.color.border,
                      background: TB.color.surfaceRaised,
                      fontSize: TB.T.xs,
                      lineHeight: '16px',
                      fontWeight: 600,
                      letterSpacing: '0.02em',
                      color: TB.color.textMuted,
                    },
                  },
                  react.createElement('span', null),
                  react.createElement('span', null, t('colHeadTask')),
                  react.createElement('span', null, t('colHeadType')),
                  react.createElement('span', null, t('colHeadStage')),
                  react.createElement('span', null, t('colHeadProgress')),
                  react.createElement('span', { style: { textAlign: 'right' } }, t('colHeadSteps')),
                ),
            tasks.length === 0
              ? react.createElement(EmptyState, { icon: 'search', text: t('noTasks') })
              : groups
                  .filter(([, items]) => items.length > 0)
                  .map(([label, items, collapsible]) => {
                    if (!collapsible) {
                      return react.createElement(
                        'div',
                        { key: label },
                        react.createElement(SectionLabel, { label, count: visibleEntries(items).length, style: { padding: '16px 10px 6px' } }),
                        renderEntries(items),
                      );
                    }
                    const doneBodyId = 'trellis-kanban-done-group';
                    return react.createElement(
                      'div',
                      { key: label, 'data-group': 'done' },
                      react.createElement(
                        'button',
                        {
                          type: 'button',
                          className: 'tw-ghost tw-focus',
                          'aria-expanded': doneExpanded,
                          'aria-controls': doneExpanded ? doneBodyId : undefined,
                          // While searching the group is force-expanded; ignore clicks so the
                          // in-memory fold state cannot flip invisibly (and surprise on clear).
                          onClick: () => {
                            if (q !== '') return;
                            setDoneOpen(!doneOpen);
                          },
                          style: {
                            display: 'flex',
                            alignItems: 'center',
                            gap: 4,
                            width: '100%',
                            margin: '8px 0 0',
                            padding: '6px 10px',
                            border: 'none',
                            borderRadius: TB.R.sm,
                            background: 'transparent',
                            cursor: 'pointer',
                            font: 'inherit',
                            textAlign: 'left',
                          },
                        },
                        renderIcon(doneExpanded ? 'chevronDown' : 'chevronRight', { size: 12, color: TB.color.textMuted, strokeWidth: 2 }),
                        react.createElement(SectionLabel, { as: 'span', label, count: items.length }),
                      ),
                      doneExpanded
                        ? react.createElement('div', { id: doneBodyId, role: 'group', 'aria-label': label }, renderEntries(items))
                        : null,
                    );
                  }),
          ),
          react.createElement(KanbanDetails, {
            task: selectedTask,
            t,
            active: !!(selectedTask && selectedTask.slug === activeSlug),
            busy,
            onActivate: () => selectedTask && onActivate(selectedTask.slug),
            onDeactivate,
            tracks,
            onOpenArtifact: (token) => openArtifactFile(clientCtx, sessionId, token),
          }),
        ),
      ]);
    }

    /**
     * The session-header chip: `● stage title ⌄`. Clicking opens the popover
     * (current-task card + grouped open tasks); the expand icon opens the full
     * board. Binding only ever touches THIS session's pointer file.
     */
    function TaskChip(props) {
      const { sessionId, t } = props;
      const [state, setState] = react.useState({ loading: true, summary: null, failed: false });
      const [open, setOpen] = react.useState(false);
      const [board, setBoard] = react.useState(null);
      const [boardFailed, setBoardFailed] = react.useState(false);
      const [selected, setSelected] = react.useState(null);
      const [busy, setBusy] = react.useState(false);
      // Type filter, shared by the popover (implicit 'all') and the expanded board.
      const [filter, setFilter] = react.useState('all');
      const [stepsOpen, setStepsOpen] = react.useState(false);
      const [expandedBoard, setExpandedBoard] = react.useState(false);
      const rootRef = react.useRef(null);
      const chipRef = react.useRef(null);
      const popRef = react.useRef(null);
      // One-shot "open the board when the in-flight summary fetch lands": a
      // click on an unknown-state chip refreshes, and opens the popover if the
      // project turns out to be Trellis-matched, so one click never looks dead.
      const pendingOpenRef = react.useRef(false);
      react.useEffect(() => ensureStyles(), []);

      const load = react.useCallback(() => {
        let cancelled = false;
        setState((prev) => (prev.loading ? prev : { ...prev, loading: true, failed: false }));
        fetch('/trellis-workflow/api/task-state', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId }),
        })
          .then((res) => (res.ok ? res.json() : Promise.reject(new Error('http ' + res.status))))
          .then((json) => {
            if (cancelled) return;
            const next = json && json.ok ? json.value : null;
            setState({ loading: false, summary: next, failed: !json || !json.ok });
            if (pendingOpenRef.current) {
              pendingOpenRef.current = false;
              if (next && (next.kind === 'task' || next.kind === 'no-task')) setOpen(true);
            }
          })
          .catch(() => {
            if (!cancelled) {
              setState({ loading: false, summary: null, failed: true });
              pendingOpenRef.current = false;
            }
          });
        return () => {
          cancelled = true;
        };
      }, [sessionId]);

      const loadBoard = react.useCallback(() => {
        let cancelled = false;
        setBoardFailed(false);
        fetch('/trellis-workflow/api/board', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId }),
        })
          .then((res) => (res.ok ? res.json() : Promise.reject(new Error('http ' + res.status))))
          .then((json) => {
            if (cancelled) return;
            const value = json && json.ok ? json.value : null;
            if (!value || value.kind !== 'board') {
              setBoardFailed(true);
              return;
            }
            setBoard(value);
            setSelected((prev) => {
              if (prev && Array.isArray(value.tasks) && value.tasks.some((task) => task.slug === prev)) return prev;
              if (value.currentTask) return value.currentTask;
              if (Array.isArray(value.tasks) && value.tasks.length > 0) return value.tasks[0].slug;
              return null;
            });
          })
          .catch(() => {
            if (!cancelled) setBoardFailed(true);
          });
        return () => {
          cancelled = true;
        };
      }, [sessionId]);

      const bind = react.useCallback(
        (taskSlug) => {
          setBusy(true);
          fetch('/trellis-workflow/api/bind', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId, taskSlug }),
          })
            .then((res) => (res.ok ? res.json() : Promise.reject(new Error('http ' + res.status))))
            .then((json) => {
              if (json && json.ok) {
                loadBoard();
                load();
              }
            })
            .catch(() => {
              /* keep the board as-is; the user can retry */
            })
            .finally(() => setBusy(false));
        },
        [sessionId, load, loadBoard],
      );

      react.useEffect(() => load(), [load]);
      react.useEffect(() => {
        const refetch = () => {
          if (document.visibilityState === 'visible' && !document.hidden) load();
        };
        document.addEventListener('visibilitychange', refetch);
        window.addEventListener('focus', refetch);
        return () => {
          document.removeEventListener('visibilitychange', refetch);
          window.removeEventListener('focus', refetch);
        };
      }, [load]);
      react.useEffect(() => {
        if (!open) return undefined;
        const onDown = (e) => {
          if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
        };
        const onKey = (e) => {
          if (e.key !== 'Escape') return;
          setOpen(false);
          // Keyboard dismissal from inside the popover returns focus to the trigger;
          // focus elsewhere (or outside clicks) is left alone.
          const pop = popRef.current;
          const inside = !!(pop && pop.contains && typeof document !== 'undefined' && pop.contains(document.activeElement));
          if (inside && chipRef.current && chipRef.current.focus) chipRef.current.focus();
        };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
          document.removeEventListener('mousedown', onDown);
          document.removeEventListener('keydown', onKey);
        };
      }, [open]);
      // Every open of the popover is an explicit refresh point. Host state can
      // change between opens with no push to the browser — `trellis_task_archive`
      // (and create/update/bind) run as host tools inside the conversation — so
      // an open must never serve a snapshot taken before that change. This mirrors
      // the expanded board's "expand always re-fetches" contract. The current
      // board is kept on screen while the refetch is in flight (we never clear it
      // to null), so reopening does not flash a skeleton.
      react.useEffect(() => {
        if (!open) return;
        load();
        loadBoard();
      }, [open, load, loadBoard]);
      // Once the popover has data, move focus into it: the task list if there
      // is one (so ↑↓/↵ work at once), else the current card's primary action.
      react.useEffect(() => {
        if (!open || !board) return;
        const pop = popRef.current;
        if (!pop || !pop.querySelector) return;
        if (pop.contains && typeof document !== 'undefined' && pop.contains(document.activeElement)) return;
        const target = pop.querySelector('.tw-list') || pop.querySelector('.tw-primary');
        if (target && target.focus) target.focus({ preventScroll: true });
      }, [open, board]);

      const { loading, summary, failed } = state;

      // Hooks before any conditional return (rules of hooks).
      const closeExpanded = react.useCallback(() => setExpandedBoard(false), []);
      const openExpanded = react.useCallback(() => {
        // Expanding always re-fetches so the full view never shows stale data;
        // the modal's null-board guard renders a skeleton while it lands.
        setOpen(false);
        loadBoard();
        setExpandedBoard(true);
      }, [loadBoard]);

      // Workspace not managed by Trellis: render nothing.
      if (!loading && summary && summary.kind === 'no-match') return null;

      // Interactive for ANY Trellis-matched project, with or without an active
      // task: the popover is the entry point to pick and bind a task.
      const interactive = !!(summary && (summary.kind === 'task' || summary.kind === 'no-task'));

      // Chip readout: `● stage title ⌄` (type omitted on purpose — design v2).
      let title = t('chipTitle');
      let dot = react.createElement(Dot, { color: TB.color.textMuted, hollow: true, size: 7 });
      let body = null;
      if (failed) {
        title = t('chipFailed');
        dot = react.createElement(Dot, { color: TB.color.dangerSoft, size: 7 });
        body = react.createElement('span', { style: { color: TB.color.dangerText } }, t('chipRetry'));
      } else if (loading && !summary) {
        dot = react.createElement('span', { className: 'tw-skeleton', style: { width: 7, height: 7, borderRadius: '50%', background: TB.color.well, flex: 'none' } });
        body = react.createElement('span', { className: 'tw-skeleton', 'aria-hidden': 'true', style: { width: 96, height: 8, borderRadius: TB.R.xs, background: TB.color.well } });
      } else if (summary && summary.kind === 'no-task') {
        title = t('chipNoTask');
        body = react.createElement('span', null, t('chipPick'));
      } else if (summary && summary.kind === 'no-summary') {
        title = t('chipNoSummary');
        body = react.createElement('span', null, t('chipRefresh'));
      } else if (summary && summary.kind === 'task') {
        const running = summary.phase === 'in_progress' || summary.phase === 'in_progress-inline';
        dot = react.createElement(Dot, { color: phaseDotColor(summary.phase), live: running, size: 7, hollow: !running && summary.phase !== 'completed' });
        title = [summary.title, chipTypeLabel(summary, t)].filter(Boolean).join(' — ');
        body = react.createElement(
          react.Fragment,
          null,
          summary.stage ? react.createElement('span', { style: { color: TB.color.textMuted } }, stageDisplayName(summary.stage)) : null,
          summary.title
            ? react.createElement('span', { style: { maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', color: TB.color.text } }, summary.title)
            : null,
        );
      }

      const chipOpen = interactive && (open || expandedBoard);
      const chip = react.createElement(
        'button',
        {
          type: 'button',
          title,
          'aria-label': title,
          'aria-haspopup': interactive ? 'dialog' : undefined,
          'aria-expanded': interactive ? chipOpen : undefined,
          'data-open': chipOpen ? 'true' : 'false',
          ref: chipRef,
          className: 'tw-chip tw-focus',
          onClick: () => {
            // While the expanded modal is open the chip closes IT instead of
            // toggling the popover, so the two surfaces never stack.
            if (expandedBoard) {
              setExpandedBoard(false);
              return;
            }
            if (interactive) setOpen((v) => !v);
            else {
              pendingOpenRef.current = true;
              load();
            }
          },
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            height: 26,
            boxSizing: 'border-box',
            padding: '0 6px 0 9px',
            margin: 0,
            font: 'inherit',
            fontSize: TB.T.sm,
            fontWeight: 500,
            lineHeight: '16px',
            color: TB.color.textSecondary,
            background: 'transparent',
            border: 'none',
            // Hairline at rest so the chip reads as a grounded control, not floating text.
            boxShadow: 'inset 0 0 0 1px ' + TB.color.border,
            borderRadius: TB.R.sm,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          },
        },
        dot,
        body,
        interactive
          ? react.createElement('span', { className: 'tw-chevron', style: { display: 'inline-flex', flex: 'none' } }, renderIcon('chevronDown', { size: 12, color: TB.color.textMuted, strokeWidth: 2 }))
          : null,
      );

      const tasksForCount = board && Array.isArray(board.tasks) ? board.tasks : [];
      const archivedCount = tasksForCount.filter(isDone).length;

      const popover =
        interactive && open
          ? react.createElement(
              'div',
              { ref: popRef, style: KANBAN_POPOVER_STYLE, className: 'tw-pop', role: 'dialog', 'aria-label': t('kanbanTitle') },
              react.createElement(
                'div',
                { style: KANBAN_HEADER_STYLE },
                react.createElement(SectionLabel, { label: t('currentSessionTask'), style: { flex: 1 } }),
                react.createElement(IconButton, { icon: 'maximize', label: t('expandBoard'), onClick: openExpanded }),
              ),
              boardFailed && !board
                ? react.createElement(EmptyState, {
                    icon: 'alertTriangle',
                    tone: 'danger',
                    text: t('boardFailedText'),
                    actionLabel: t('chipRetry'),
                    onAction: () => {
                      setBoard(null);
                      setBoardFailed(false);
                      loadBoard();
                    },
                  })
                : !board
                  ? react.createElement(SkeletonRows, null)
                  : react.createElement(KanbanBoard, {
                      board,
                      t,
                      selected,
                      onSelect: setSelected,
                      busy,
                      onActivate: bind,
                      onDeactivate: () => bind(null),
                      filter: 'all',
                      stepsOpen,
                      onToggleSteps: () => setStepsOpen((v) => !v),
                    }),
              board
                ? react.createElement(
                    'div',
                    { style: KANBAN_FOOTER_STYLE },
                    react.createElement(
                      'button',
                      {
                        type: 'button',
                        onClick: openExpanded,
                        className: 'tw-ghost tw-focus',
                        style: {
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          height: 24,
                          padding: '0 6px',
                          border: 'none',
                          borderRadius: TB.R.sm,
                          background: 'transparent',
                          font: 'inherit',
                          fontSize: TB.T.xs,
                          color: TB.color.textMuted,
                          cursor: 'pointer',
                        },
                      },
                      t('archivedCount').replace('{n}', String(archivedCount)),
                      renderIcon('chevronRight', { size: 12, color: TB.color.textMuted }),
                    ),
                    react.createElement('span', { style: { flex: 1 } }),
                    react.createElement(Kbd, null, '↑↓'),
                    react.createElement('span', null, t('hintSelect')),
                    react.createElement(Kbd, null, '↵'),
                    react.createElement('span', null, t('hintBind')),
                  )
                : null,
            )
          : null;

      const expandedModal = expandedBoard
        ? react.createElement(KanbanExpandedModal, {
            board,
            t,
            sessionId,
            selected,
            onSelect: setSelected,
            busy,
            onActivate: bind,
            onDeactivate: () => bind(null),
            filter,
            onFilterChange: setFilter,
            onClose: closeExpanded,
          })
        : null;

      return react.createElement(
        'div',
        { ref: rootRef, style: { position: 'relative', display: 'inline-flex', alignItems: 'center' } },
        chip,
        popover,
        renderExpandedModal(expandedModal),
      );
    }

    /**
     * Blank-session (hero) seat for the task chip. The session header that
     * hosts `conversation.session.header.utilities` hides its whole chrome
     * while the session is blank (a brand-new conversation, before the first
     * message), which made the chip — and with it the kanban activate flow —
     * unreachable exactly when a new conversation needs to pick its task.
     * This entry renders the SAME chip on `conversation.input.dock` (the row
     * above the composer card, rendered in the hero phase too), but ONLY
     * while that header seat is hidden (`session.blank === true`, the same
     * predicate the header uses to hide itself: for a blank session
     * activeTargets is empty, running is false, and promptAttempted is false,
     * so conversationPhase always returns "blank"), so the two seats are
     * mutually exclusive and the chip never duplicates.
     */
    function HeroTaskChip(props) {
      const { session, sessionId, t } = props;
      // The header hides itself when `session.blank && conversationPhase(session, conversation) === "blank"`.
      // `conversation.input.dock` owner props (InputZone) expose `session: SessionSnapshot` without
      // `conversation`, so `conversationPhase` is not computable here.  For a brand-new blank session,
      // `session.blank === true` is equivalent — activeTargets is empty, running is false, and
      // promptAttempted is false, so conversationPhase always returns "blank".
      const headerHidden = !!(
        session &&
        session.blank === true
      );
      if (!headerHidden) return null;
      return react.createElement(
        'div',
        {
          style: {
            position: 'relative',
            display: 'inline-flex',
            alignItems: 'center',
            alignSelf: 'flex-end',
          },
        },
        react.createElement(TaskChip, { sessionId, t }),
      );
    }
    // #endregion

    // #region lib/types/client/trellis-doc-config.js

    /** Same-origin route behind the project document editor. */
    const DOC_CONFIG_API = '/trellis-workflow/api/doc-config';

    /**
     * POST one doc-config action and always resolve the JSON envelope.
     * Validation failures answer 400 WITH a body the editor must render, so
     * this deliberately does not reject on `!res.ok`.
     * @param {object} body request payload.
     * @returns {Promise<object | null>} parsed envelope or null.
     */
    function postDocConfig(body) {
      try {
        return fetch(DOC_CONFIG_API, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
          .then((res) => res.json().catch(() => null))
          .catch(() => null);
      } catch {
        return Promise.resolve(null);
      }
    }

    /** Map server-side validation details onto draft row indexes. */
    function docErrorRows(details, t) {
      const rows = {};
      for (const detail of Array.isArray(details) ? details : []) {
        if (!detail || typeof detail.index !== 'number') continue;
        rows[detail.index] =
          detail.reason === 'empty'
            ? t('docErrEmpty')
            : detail.reason === 'outside'
              ? t('docErrOutside')
              : detail.reason === 'not-markdown'
                ? t('docErrNotMarkdown')
                : detail.reason === 'duplicate'
                  ? t('docErrDuplicate')
                  : t('docErrMissing');
      }
      return rows;
    }

    /** Format a byte count for the size column. */
    function docBytes(value) {
      return typeof value === 'number' && value >= 0 ? `${value} B` : '—';
    }

    /** Format the spent budget as KB with one decimal. */
    function docKb(value) {
      if (typeof value !== 'number' || value <= 0) return '0 KB';
      return `${Math.round(value / 102.4) / 10} KB`;
    }

    /** Hard caps mirrored from lib/spec.js, for the input's immediate hint only. */
    const DOC_BUDGET_MAX_KB = { file: 128, total: 512 };

    /**
     * The budget inputs for one snapshot value. `''` means "inherit the plugin
     * default" — the same meaning the server gives an empty draft field.
     * @param {object | null} value a snapshot / preview payload.
     */
    function docBudgetDraft(value) {
      const budgets = value && value.budgets ? value.budgets : null;
      const asText = (number) => (typeof number === 'number' && Number.isFinite(number) ? String(number) : '');
      return {
        fileKb: asText(budgets ? budgets.fileKB : NaN),
        totalKb: asText(budgets ? budgets.totalKB : NaN),
      };
    }

    /**
     * Immediate hint for one budget input. Authority stays on the server
     * (`parseBudgetDraft`); this only keeps the row marked without a round-trip.
     * @param {string} raw current input text.
     * @param {'file' | 'total'} which which cap applies.
     * @param {(key: string) => string} t locale lookup.
     * @returns {string | null} error text, or null when the value is fine.
     */
    function docBudgetInputError(raw, which, t) {
      const text = String(raw == null ? '' : raw).trim();
      if (text === '') return null;
      if (!/^\d+$/.test(text)) return t('docErrBudgetNumber');
      const kb = Number(text);
      if (kb < 1) return t('docErrBudgetNumber');
      if (kb > DOC_BUDGET_MAX_KB[which]) {
        return which === 'file' ? t('docErrBudgetTooLargeFile') : t('docErrBudgetTooLargeTotal');
      }
      return null;
    }

    /**
     * Status badge copy/colour for one planned document row.
     * @param {string | null} status planned status.
     * @param {(key: string) => string} t locale lookup.
     * @param {string} fileKb the cap actually applied to this file, as a label.
     */
    function docStatusMeta(status, t, fileKb) {
      if (status === 'truncated') {
        return { label: `${t('docStatusTruncated')} ${fileKb || '—'}`, color: TB.color.warnText };
      }
      if (status === 'over-budget') return { label: t('docStatusOver'), color: TB.color.warnText };
      if (status === 'unreadable') return { label: t('docStatusUnreadable'), color: TB.color.dangerText };
      return { label: t('docStatusFull'), color: TB.color.textSecondary };
    }

    /**
     * Map the server's `budgetErrors` codes onto locale text.
     * @param {{ file?: string | null, total?: string | null } | null | undefined} budgetErrors
     * @param {(key: string) => string} t locale lookup.
     * @returns {{ file: string | null, total: string | null }}
     */
    function docBudgetErrorRows(budgetErrors, t) {
      const source = budgetErrors && typeof budgetErrors === 'object' ? budgetErrors : {};
      const label = (code, which) => {
        if (!code) return null;
        if (code === 'too-large') {
          return which === 'file' ? t('docErrBudgetTooLargeFile') : t('docErrBudgetTooLargeTotal');
        }
        return t('docErrBudgetNumber');
      };
      return { file: label(source.file, 'file'), total: label(source.total, 'total') };
    }

    const DOC_PAGE_STYLE = {
      height: '100%',
      overflowY: 'auto',
      background: TB.color.surface,
      color: TB.color.text,
      padding: '28px 32px 40px',
      boxSizing: 'border-box',
    };

    const DOC_INNER_STYLE = {
      maxWidth: 980,
      margin: '0 auto',
      display: 'flex',
      flexDirection: 'column',
      gap: 14,
    };

    const DOC_CARD_STYLE = {
      border: '1px solid ' + TB.color.border,
      borderRadius: TB.R.md,
      background: TB.color.surfaceRaised,
      padding: '14px 16px',
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
    };

    const DOC_ROW_STYLE = {
      display: 'grid',
      gridTemplateColumns: '26px minmax(0, 1fr) 70px 112px 76px',
      alignItems: 'center',
      gap: 10,
      padding: '8px 10px',
      borderRadius: TB.R.sm,
      background: TB.color.surfaceRaised,
      border: '1px solid ' + TB.color.border,
    };

    const DOC_INPUT_STYLE = {
      flex: 1,
      minWidth: 0,
      height: 30,
      boxSizing: 'border-box',
      padding: '0 10px',
      font: 'inherit',
      fontSize: TB.T.sm,
      color: TB.color.text,
      background: TB.color.surface,
      border: '1px solid ' + TB.color.borderStrong,
      borderRadius: TB.R.sm,
    };

    const DOC_PRIMARY_STYLE = {
      height: 28,
      padding: '0 14px',
      border: 'none',
      borderRadius: TB.R.sm,
      background: TB.color.brandSolid,
      color: '#FFFFFF',
      font: 'inherit',
      fontSize: TB.T.sm,
      fontWeight: 600,
      cursor: 'pointer',
      whiteSpace: 'nowrap',
    };

    const DOC_GHOST_STYLE = {
      height: 26,
      padding: '0 9px',
      border: 'none',
      borderRadius: TB.R.sm,
      background: 'transparent',
      color: TB.color.textSecondary,
      font: 'inherit',
      fontSize: TB.T.xs,
      cursor: 'pointer',
      whiteSpace: 'nowrap',
    };

    const DOC_ROW_BUTTON_STYLE = {
      width: 22,
      height: 22,
      padding: 0,
      border: 'none',
      borderRadius: TB.R.xs,
      background: 'transparent',
      color: TB.color.textMuted,
      font: 'inherit',
      fontSize: TB.T.sm,
      lineHeight: '20px',
      cursor: 'pointer',
    };

    /** State pill: absent / configured / invalid / unmanaged. */
    function DocStatePill(props) {
      const { state, t } = props;
      const meta =
        state === 'configured'
          ? { label: t('docStateConfigured'), color: TB.color.brandText, background: TB.color.brandTint }
          : state === 'invalid'
            ? { label: t('docStateInvalid'), color: TB.color.dangerText, background: TB.color.well }
            : state === 'unmanaged'
              ? { label: t('docStateUnmanaged'), color: TB.color.textMuted, background: TB.color.well }
              : { label: t('docStateAbsent'), color: TB.color.textSecondary, background: TB.color.well };
      return react.createElement(
        'span',
        {
          'data-doc-state': state || 'absent',
          style: {
            fontSize: TB.T.xs,
            fontWeight: 600,
            lineHeight: '18px',
            padding: '0 8px',
            borderRadius: TB.R.pill,
            color: meta.color,
            background: meta.background,
            whiteSpace: 'nowrap',
          },
        },
        meta.label,
      );
    }

    /**
     * Project-level `.trellis/doc.json` editor, mounted as a top-level
     * `conversation.view`: it lists the files whose BODIES are injected into
     * every prompt, validates the draft on the server (the same code path the
     * renderer uses) and writes the config for the current project.
     *
     * The standard props provide `sessionId` (the framework re-mounts on
     * session switch) and the locale-bound `t`.
     */
    function DocConfigView(props) {
      const { sessionId } = props;
      // The seat injects a locale-bound `t`; keep a passthrough fallback so a
      // minimal carrier without the locale bundle renders keys instead of
      // throwing on every label.
      const t = typeof props.t === 'function' ? props.t : (key) => key;
      react.useEffect(() => ensureStyles(), []);
      const [snapshot, setSnapshot] = react.useState(null);
      const [draft, setDraft] = react.useState({ root: '', files: [], budgets: { fileKb: '', totalKb: '' } });
      const [preview, setPreview] = react.useState(null);
      const [errors, setErrors] = react.useState({ root: null, list: null, rows: {}, budget: { file: null, total: null } });
      const [status, setStatus] = react.useState('loading');
      const [busy, setBusy] = react.useState(false);
      const [notice, setNotice] = react.useState(null);
      const [input, setInput] = react.useState('');
      const [reloadKey, setReloadKey] = react.useState(0);

      react.useEffect(() => {
        let cancelled = false;
        setStatus('loading');
        setNotice(null);
        postDocConfig({ sessionId, action: 'read' }).then((json) => {
          if (cancelled) return;
          if (!json || !json.ok) {
            setStatus(json && json.error === 'forbidden' ? 'unmanaged' : 'failed');
            return;
          }
          const value = json.value;
          const configured = value && value.state === 'configured';
          setSnapshot(value);
          setDraft({
            root: value && value.root ? value.root : '',
            files: configured ? value.files.map((file) => file.path) : [],
            budgets: docBudgetDraft(value),
          });
          setPreview(configured ? { files: value.files, budget: value.budget } : null);
          setErrors({ root: null, list: null, rows: {}, budget: { file: null, total: null } });
          setStatus('ready');
        });
        return () => {
          cancelled = true;
        };
      }, [sessionId, reloadKey]);

      // Live budget/validation preview. The server owns the budget algorithm
      // (the prompt renderer consumes the same function), so the editor never
      // guesses: it debounces the draft and renders the server's answer.
      const signature = JSON.stringify({ root: draft.root, files: draft.files, budgets: draft.budgets });
      react.useEffect(() => {
        if (status !== 'ready') return undefined;
        if (draft.files.length === 0) {
          setPreview(null);
          setErrors({ root: null, list: null, rows: {}, budget: { file: null, total: null } });
          return undefined;
        }
        let cancelled = false;
        const timer = setTimeout(() => {
          postDocConfig({
            sessionId,
            action: 'preview',
            root: draft.root,
            files: draft.files,
            budgets: { fileKB: draft.budgets.fileKb, totalKB: draft.budgets.totalKb },
          }).then((json) => {
            if (cancelled || !json) return;
            if (json.ok) {
              setPreview(json.value);
              setErrors({ root: null, list: null, rows: {}, budget: { file: null, total: null } });
            } else {
              setErrors({
                root: json.rootError ? t('docErrBadRoot') : null,
                list: json.listError === 'empty' ? t('docErrEmptyList') : null,
                rows: docErrorRows(json.details, t),
                budget: docBudgetErrorRows(json.budgetErrors, t),
              });
            }
          });
        }, 400);
        return () => {
          cancelled = true;
          clearTimeout(timer);
        };
      }, [signature, sessionId, status]);

      react.useEffect(() => {
        if (!notice) return undefined;
        const timer = setTimeout(() => setNotice(null), 3200);
        return () => clearTimeout(timer);
      }, [notice]);

      const baseline =
        snapshot && snapshot.state === 'configured'
          ? {
              root: snapshot.root || '',
              files: snapshot.files.map((file) => file.path),
              budgets: docBudgetDraft(snapshot),
            }
          : { root: '', files: [], budgets: docBudgetDraft(snapshot) };
      const dirty =
        draft.root !== baseline.root ||
        draft.files.length !== baseline.files.length ||
        draft.files.some((file, index) => file !== baseline.files[index]) ||
        draft.budgets.fileKb !== baseline.budgets.fileKb ||
        draft.budgets.totalKb !== baseline.budgets.totalKb;
      const rowErrors = errors.rows || {};
      // Immediate hint so an out-of-range input marks the row without waiting
      // for the round-trip; the server (`parseBudgetDraft`) stays authoritative.
      const budgetErrors = {
        file: docBudgetInputError(draft.budgets.fileKb, 'file', t) || (errors.budget ? errors.budget.file : null),
        total: docBudgetInputError(draft.budgets.totalKb, 'total', t) || (errors.budget ? errors.budget.total : null),
      };
      const canSave =
        status === 'ready' &&
        dirty &&
        !busy &&
        draft.files.length > 0 &&
        !errors.root &&
        !errors.list &&
        !budgetErrors.file &&
        !budgetErrors.total &&
        Object.keys(rowErrors).length === 0;

      const updateRoot = (value) => setDraft((prev) => ({ ...prev, root: value }));
      const updateBudget = (which, value) =>
        setDraft((prev) => ({
          ...prev,
          budgets: { ...prev.budgets, [which === 'file' ? 'fileKb' : 'totalKb']: value },
        }));
      const addFile = () => {
        const value = input.trim().replace(/\\/g, '/');
        if (value === '') return;
        setDraft((prev) => ({ ...prev, files: [...prev.files, value] }));
        setInput('');
      };
      const removeFile = (index) =>
        setDraft((prev) => ({ ...prev, files: prev.files.filter((_, i) => i !== index) }));
      const moveFile = (index, delta) =>
        setDraft((prev) => {
          const next = index + delta;
          if (next < 0 || next >= prev.files.length) return prev;
          const files = [...prev.files];
          const [item] = files.splice(index, 1);
          files.splice(next, 0, item);
          return { ...prev, files };
        });
      const loadLegacy = () =>
        setDraft((prev) => ({
          ...prev,
          root: snapshot && snapshot.root ? snapshot.root : '',
          files: snapshot && Array.isArray(snapshot.legacy) ? [...snapshot.legacy] : [],
        }));
      const discard = () => {
        setDraft({ root: baseline.root, files: [...baseline.files], budgets: { ...baseline.budgets } });
        setNotice(null);
      };
      const save = () => {
        if (!canSave) return;
        setBusy(true);
        postDocConfig({
          sessionId,
          action: 'save',
          root: draft.root,
          files: draft.files,
          budgets: { fileKB: draft.budgets.fileKb, totalKB: draft.budgets.totalKb },
        }).then((json) => {
          setBusy(false);
          if (!json || !json.ok) {
            if (json && json.error === 'invalid') {
              setErrors({
                root: json.rootError ? t('docErrBadRoot') : null,
                list: json.listError === 'empty' ? t('docErrEmptyList') : null,
                rows: docErrorRows(json.details, t),
                budget: docBudgetErrorRows(json.budgetErrors, t),
              });
            }
            setNotice({ kind: 'error', text: t('docSaveFailed') });
            return;
          }
          const value = json.value;
          setSnapshot(value);
          setDraft({
            root: value.root || '',
            files: value.files.map((file) => file.path),
            budgets: docBudgetDraft(value),
          });
          setPreview({ files: value.files, budget: value.budget });
          setErrors({ root: null, list: null, rows: {}, budget: { file: null, total: null } });
          setNotice({ kind: 'ok', text: t('docSaved') });
        });
      };

      const budget = preview && preview.budget ? preview.budget : snapshot ? snapshot.budget : null;
      const usedPct = budget && budget.totalMax > 0 ? Math.min(100, Math.round((budget.usedBytes / budget.totalMax) * 100)) : 0;
      const fileKbLabel = budget ? docKb(budget.fileMax) : '';
      const budgetDefaults =
        preview && preview.budgetDefaults
          ? preview.budgetDefaults
          : snapshot && snapshot.budgetDefaults
            ? snapshot.budgetDefaults
            : null;
      const inheritPlaceholder = (which) => {
        const preset = budgetDefaults ? budgetDefaults[which === 'file' ? 'fileKB' : 'totalKB'] : null;
        return typeof preset === 'number' && preset > 0 ? `${t('docBudgetInherit')} ${preset}` : t('docBudgetInherit');
      };
      const state = status === 'unmanaged' ? 'unmanaged' : snapshot ? snapshot.state : 'absent';

      const header = react.createElement(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
        react.createElement('div', { style: { fontSize: TB.T.lg, fontWeight: 600, letterSpacing: '-0.01em' } }, t('docTitle')),
        react.createElement(DocStatePill, { state, t }),
        react.createElement('span', { style: { flex: 1 } }),
        budget
          ? react.createElement(
              'span',
              { style: { display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: TB.T.xs, color: TB.color.textMuted } },
              react.createElement('span', null, `${docKb(budget.usedBytes)} / ${docKb(budget.totalMax)}`),
              react.createElement(
                'span',
                { style: { width: 120, height: 4, borderRadius: TB.R.xs, background: TB.color.track, overflow: 'hidden' } },
                react.createElement('span', { style: { display: 'block', width: `${usedPct}%`, height: '100%', background: TB.color.brand } }),
              ),
            )
          : null,
        status === 'ready'
          ? react.createElement(
              'button',
              {
                type: 'button',
                className: 'tw-focus',
                onClick: save,
                disabled: !canSave,
                'data-doc-save': 'true',
                style: { ...DOC_PRIMARY_STYLE, opacity: canSave ? 1 : 0.45, cursor: canSave ? 'pointer' : 'default' },
              },
              busy ? t('docSaving') : t('docSave'),
            )
          : null,
      );

      const intro = react.createElement(
        'div',
        { style: { fontSize: TB.T.sm, lineHeight: '20px', color: TB.color.textSecondary } },
        t('docIntro'),
      );

      let body;
      if (status === 'loading') {
        body = react.createElement('div', { style: { fontSize: TB.T.sm, color: TB.color.textMuted } }, t('docLoading'));
      } else if (status === 'unmanaged') {
        body = react.createElement(
          'div',
          { style: DOC_CARD_STYLE },
          react.createElement('div', { style: { fontSize: TB.T.md, fontWeight: 600 } }, t('docUnmanagedTitle')),
          react.createElement('div', { style: { fontSize: TB.T.sm, lineHeight: '20px', color: TB.color.textSecondary } }, t('docUnmanagedBody')),
        );
      } else if (status === 'failed') {
        body = react.createElement(
          'div',
          { style: DOC_CARD_STYLE },
          react.createElement('div', { style: { fontSize: TB.T.sm, color: TB.color.dangerText } }, t('docFailed')),
          react.createElement(
            'button',
            {
              type: 'button',
              className: 'tw-ghost tw-focus',
              onClick: () => setReloadKey((key) => key + 1),
              style: { ...DOC_GHOST_STYLE, alignSelf: 'flex-start' },
            },
            t('docRetry'),
          ),
        );
      } else {
        const cards = [];
        if (snapshot && snapshot.state === 'absent' && draft.files.length === 0) {
          const legacy = Array.isArray(snapshot.legacy) ? snapshot.legacy : [];
          cards.push(
            react.createElement(
              'div',
              { key: 'absent', style: DOC_CARD_STYLE },
              react.createElement('div', { style: { fontSize: TB.T.md, fontWeight: 600 } }, t('docAbsentTitle')),
              react.createElement(
                'div',
                { style: { fontSize: TB.T.sm, lineHeight: '20px', color: TB.color.textSecondary } },
                t('docAbsentBody').replace('{n}', String(legacy.length)),
              ),
              legacy.length > 0
                ? react.createElement(
                    'button',
                    {
                      type: 'button',
                      className: 'tw-ghost tw-focus',
                      onClick: loadLegacy,
                      style: { ...DOC_GHOST_STYLE, alignSelf: 'flex-start', color: TB.color.brandText },
                    },
                    t('docLoadLegacy'),
                  )
                : null,
              react.createElement('div', { style: { fontSize: TB.T.xs, color: TB.color.textMuted } }, t('docAbsentHint')),
            ),
          );
        }
        if (snapshot && snapshot.state === 'invalid') {
          cards.push(
            react.createElement(
              'div',
              { key: 'invalid', style: DOC_CARD_STYLE },
              react.createElement('div', { style: { fontSize: TB.T.md, fontWeight: 600, color: TB.color.dangerText } }, t('docInvalidTitle')),
              react.createElement(
                'div',
                { style: { fontSize: TB.T.sm, lineHeight: '20px', color: TB.color.textSecondary } },
                t('docInvalidBody'),
              ),
            ),
          );
        }

        const rows =
          draft.files.length === 0
            ? [
                react.createElement(
                  'div',
                  { key: 'empty', style: { fontSize: TB.T.sm, color: TB.color.textMuted, padding: '6px 2px' } },
                  t('docEmptyList'),
                ),
              ]
            : draft.files.map((file, index) => {
                const planned = preview && Array.isArray(preview.files) ? preview.files[index] : null;
                // A body can be cut by the per-file cap OR by what is left of the
                // total, so label the cap the plan actually applied (`limit`),
                // falling back to the configured cap for older snapshots.
                const capLabel =
                  planned && typeof planned.limit === 'number' && planned.limit > 0
                    ? docKb(planned.limit)
                    : fileKbLabel;
                const meta = docStatusMeta(planned ? planned.status : null, t, capLabel);
                const rowError = rowErrors[index];
                return react.createElement(
                  'div',
                  { key: `${index}:${file}`, style: DOC_ROW_STYLE, 'data-doc-row': 'true' },
                  react.createElement(
                    'span',
                    { style: { fontSize: TB.T.xs, color: TB.color.textMuted, fontVariantNumeric: 'tabular-nums' } },
                    String(index + 1),
                  ),
                  react.createElement(
                    'div',
                    { style: { minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 } },
                    react.createElement(
                      'span',
                      {
                        title: file,
                        style: { fontSize: TB.T.md, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                      },
                      file,
                    ),
                    rowError
                      ? react.createElement('span', { role: 'alert', style: { fontSize: TB.T.xs, color: TB.color.dangerText } }, rowError)
                      : null,
                  ),
                  react.createElement(
                    'span',
                    { style: { fontSize: TB.T.xs, color: TB.color.textMuted, textAlign: 'right', fontVariantNumeric: 'tabular-nums' } },
                    docBytes(planned ? planned.bytes : null),
                  ),
                  react.createElement('span', { style: { fontSize: TB.T.xs, fontWeight: 600, color: planned ? meta.color : TB.color.textMuted } }, planned ? meta.label : '—'),
                  react.createElement(
                    'div',
                    { style: { display: 'flex', gap: 2, justifyContent: 'flex-end' } },
                    react.createElement(
                      'button',
                      {
                        type: 'button',
                        className: 'tw-focus',
                        'aria-label': t('docMoveUp'),
                        title: t('docMoveUp'),
                        disabled: index === 0,
                        onClick: () => moveFile(index, -1),
                        style: { ...DOC_ROW_BUTTON_STYLE, opacity: index === 0 ? 0.35 : 1 },
                      },
                      '↑',
                    ),
                    react.createElement(
                      'button',
                      {
                        type: 'button',
                        className: 'tw-focus',
                        'aria-label': t('docMoveDown'),
                        title: t('docMoveDown'),
                        disabled: index === draft.files.length - 1,
                        onClick: () => moveFile(index, 1),
                        style: { ...DOC_ROW_BUTTON_STYLE, opacity: index === draft.files.length - 1 ? 0.35 : 1 },
                      },
                      '↓',
                    ),
                    react.createElement(
                      'button',
                      {
                        type: 'button',
                        className: 'tw-focus',
                        'aria-label': t('docRemove'),
                        title: t('docRemove'),
                        onClick: () => removeFile(index),
                        style: { ...DOC_ROW_BUTTON_STYLE, color: TB.color.dangerText },
                      },
                      '✕',
                    ),
                  ),
                );
              });

        const list = react.createElement(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          react.createElement('div', { style: { fontSize: TB.T.sm, fontWeight: 600 } }, t('docListTitle')),
          errors.list ? react.createElement('div', { role: 'alert', style: { fontSize: TB.T.xs, color: TB.color.dangerText } }, errors.list) : null,
          rows,
        );

        const addRow = react.createElement(
          'div',
          { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          react.createElement('input', {
            type: 'text',
            value: input,
            placeholder: t('docAddPlaceholder'),
            'aria-label': t('docAddPlaceholder'),
            onChange: (event) => setInput(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                addFile();
              }
            },
            style: { ...DOC_INPUT_STYLE, fontFamily: TB.font.mono, fontSize: TB.T.sm },
          }),
          react.createElement(
            'button',
            {
              type: 'button',
              className: 'tw-ghost tw-focus',
              onClick: addFile,
              disabled: input.trim() === '',
              style: { ...DOC_GHOST_STYLE, height: 30, opacity: input.trim() === '' ? 0.45 : 1 },
            },
            t('docAdd'),
          ),
        );

        const budgetField = (which, label, placeholder, error) =>
          react.createElement(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 160px', minWidth: 140 } },
            react.createElement('label', { style: { fontSize: TB.T.xs, color: TB.color.textSecondary } }, label),
            react.createElement('input', {
              type: 'text',
              value: which === 'file' ? draft.budgets.fileKb : draft.budgets.totalKb,
              placeholder,
              inputMode: 'numeric',
              'aria-label': label,
              'data-doc-budget': which,
              onChange: (event) => updateBudget(which, event.target.value),
              style: { ...DOC_INPUT_STYLE, fontVariantNumeric: 'tabular-nums' },
            }),
            error
              ? react.createElement('span', { role: 'alert', style: { fontSize: TB.T.xs, color: TB.color.dangerText } }, error)
              : null,
          );

        const budgetRow = react.createElement(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 } },
          react.createElement('div', { style: { fontSize: TB.T.sm, fontWeight: 600 } }, t('docBudgetTitle')),
          react.createElement(
            'div',
            { style: { display: 'flex', gap: 10, flexWrap: 'wrap' } },
            budgetField('file', t('docBudgetFile'), inheritPlaceholder('file'), budgetErrors.file),
            budgetField('total', t('docBudgetTotal'), inheritPlaceholder('total'), budgetErrors.total),
          ),
          react.createElement('span', { style: { fontSize: TB.T.xs, color: TB.color.textMuted } }, t('docBudgetHint')),
        );

        const rootRow = react.createElement(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 } },
          react.createElement('label', { style: { fontSize: TB.T.sm, fontWeight: 600 } }, t('docRootLabel')),
          react.createElement('input', {
            type: 'text',
            value: draft.root,
            placeholder: t('docRootPlaceholder'),
            'aria-label': t('docRootLabel'),
            onChange: (event) => updateRoot(event.target.value),
            style: { ...DOC_INPUT_STYLE, fontFamily: TB.font.mono },
          }),
          errors.root
            ? react.createElement('span', { role: 'alert', style: { fontSize: TB.T.xs, color: TB.color.dangerText } }, errors.root)
            : react.createElement('span', { style: { fontSize: TB.T.xs, color: TB.color.textMuted } }, t('docRootHint')),
        );

        const footer = react.createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 10, minHeight: 24 } },
          notice
            ? react.createElement(
                'span',
                {
                  role: 'status',
                  style: { fontSize: TB.T.xs, color: notice.kind === 'error' ? TB.color.dangerText : TB.color.brandText },
                },
                notice.text,
              )
            : dirty
              ? react.createElement('span', { style: { fontSize: TB.T.xs, color: TB.color.textMuted } }, t('docDirty'))
              : null,
          react.createElement('span', { style: { flex: 1 } }),
          dirty
            ? react.createElement(
                'button',
                { type: 'button', className: 'tw-ghost tw-focus', onClick: discard, style: DOC_GHOST_STYLE },
                t('docDiscard'),
              )
            : null,
          react.createElement(
            'button',
            { type: 'button', className: 'tw-ghost tw-focus', onClick: () => setReloadKey((key) => key + 1), style: DOC_GHOST_STYLE },
            t('docReload'),
          ),
        );

        body = react.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } }, ...cards, list, addRow, budgetRow, rootRow, footer);
      }

      return react.createElement('div', { className: 'tw-doc', style: DOC_PAGE_STYLE }, react.createElement('div', { style: DOC_INNER_STYLE }, header, intro, body));
    }

    // #endregion

    function apply(ctx) {
      clientCtx = ctx;
      ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh, en }), 'trellis-workflow: dictionaries');
      const t = ctx.locale.bind(LOCALE_NS);
      // The entry's configuration on the Plugins page: staged edits over the
      // shared `configForms` form, rendered by the bundle seat (outer page).
      // The controller resolves the entry's (possibly namespaced) id from the
      // describe mirror itself, so the card also works when the Host has not
      // served it yet.
      const controller = new TrellisConfigController(ctx.configForms);
      ctx.effect(() => () => controller.dispose(), 'trellis-workflow: config form');
      // The single seat: the bundle's own page in the Plugins section. Keyed by
      // the package name and rendered as a page, so the form sits at the top
      // level of that page instead of behind a component row below it. No
      // `plugins.row.config` registration on purpose — that would repeat the
      // same form one level deeper.
      ctx.slots.inject('plugins.bundle.config', () =>
        ctx.slots.register(
          {
            name: 'plugins.bundle.config',
            key: BUNDLE_CONFIG_KEY,
            locale: LOCALE_NS,
            inject: () => controller.inject(),
          },
          TrellisConfigCard,
        ),
      );
      // Session-header phase chip: additive list seat; the framework injects
      // sessionId on this session-scope slot, so no sessions subscription.
      ctx.slots.inject('conversation.session.header.utilities', () =>
        ctx.slots.register(
          {
            name: 'conversation.session.header.utilities',
            id: 'trellis-workflow:task-chip',
            order: 100,
            locale: LOCALE_NS,
          },
          TaskChip,
        ),
      );
      // Blank-session (hero) seat: the session header hides its chrome — and
      // with it the utilities seat above — while the session is blank (a new
      // conversation before the first message), so the same chip also takes a
      // seat on the input dock row, which renders in the hero phase too.
      // HeroTaskChip renders only while the header seat is hidden, so the
      // chip is always visible exactly once and the kanban activate flow
      // stays reachable from a brand-new conversation.
      ctx.slots.inject('conversation.input.dock', () =>
        ctx.slots.register(
          {
            name: 'conversation.input.dock',
            id: 'trellis-workflow:task-chip-hero',
            order: 20,
            locale: LOCALE_NS,
          },
          HeroTaskChip,
        ),
      );
      // Top-level conversation view: the project's `.trellis/doc.json` editor,
      // rendered as a tab beside the shipped 对话 / 轨迹 / Git views. The seat
      // is a session-scoped list; a fresh id adds a tab instead of replacing
      // one, and the framework supplies `sessionId` plus the locale-bound `t`
      // as standard props. `slots.inject` keeps the registration inert when the
      // declaring package is absent instead of throwing.
      ctx.slots.inject('conversation.view', () =>
        ctx.slots.register(
          {
            name: 'conversation.view',
            id: 'trellis-workflow:docs',
            order: 20,
            locale: LOCALE_NS,
            label: () => t('viewDocs'),
          },
          DocConfigView,
        ),
      );
    }
    // #endregion

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
