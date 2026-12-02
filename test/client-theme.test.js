import test from 'node:test'
import assert from 'node:assert/strict'
import { clientSource, loadClient, palettes, renderViews, tasks } from './helpers/client-theme.js'

// This is deliberately a small evaluator for the color expressions the bundle
// uses, not a CSS engine. Unknown syntax fails closed; browser validation covers
// actual computed styles and live theme switching separately.
function color(value, palette) {
  value = value.replace(/var\((--[\w-]+),\s*([^()]+)\)/g,
    (_, name, fallback) => palette[name] || fallback).trim()
  const mix = /^color-mix\(in srgb,\s*(.+?)\s+([\d.]+)%\s*,\s*(.+)\)$/.exec(value)
  if (mix) {
    const a = color(mix[1], palette), b = color(mix[3], palette), weight = Number(mix[2]) / 100
    return a.map((channel, i) => channel * weight + b[i] * (1 - weight))
  }
  if (value === 'transparent') return [0, 0, 0, 0]
  if (value.startsWith('#')) {
    let hex = value.slice(1)
    if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('')
    assert.match(hex, /^(?:[a-f\d]{6}|[a-f\d]{8})$/i)
    return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .concat(hex.length === 8 ? parseInt(hex.slice(6), 16) / 255 : 1)
  }
  const rgb = /^rgba?\(([^)]+)\)$/.exec(value)
  assert.ok(rgb, 'Unsupported color: ' + value)
  const channels = rgb[1].split(',').map(Number)
  return channels.slice(0, 3).map((n) => n / 255).concat(channels[3] ?? 1)
}
function over(fg, bg) {
  return fg.slice(0, 3).map((n, i) => n * fg[3] + bg[i] * (1 - fg[3])).concat(1)
}
function luminance(rgb) {
  return rgb.slice(0, 3).map((n) => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)
    .reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0)
}
function contrast(fg, bg) {
  const a = luminance(over(fg, bg)), b = luminance(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}
function textColors(node, palette, background, foreground, result = []) {
  if (node == null || typeof node === 'boolean') return result
  if (typeof node !== 'object') {
    result.push({ text: String(node), background, foreground })
    return result
  }
  if (node.type === 'style' || node.type === 'svg') return result
  const style = node.props.style || {}
  const bg = style.background && style.background !== 'none'
    ? over(color(style.background, palette), background) : background
  const fg = style.color ? color(style.color, palette) : foreground
  for (const child of node.children) textColors(child, palette, bg, fg, result)
  return result
}
const flat = (node, out = []) => {
  if (node == null || typeof node !== 'object') return out
  out.push(node)
  for (const child of node.children || []) flat(child, out)
  return out
}
const texts = (node, out = []) => {
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (node == null || typeof node !== 'object') return out
  for (const child of node.children || []) texts(child, out)
  return out
}

const client = loadClient()
const zh = client.zh
const t = (key) => zh[key] || key

test('kanban uses real host surface aliases, never nonexistent layer zero', () => {
  assert.doesNotMatch(clientSource, /--dsw-alias-bg-layer-0/)
  for (const key of ['surface', 'surfaceRaised', 'well']) {
    const light = color(client.TB.color[key], palettes.light)
    const dark = color(client.TB.color[key], palettes.dark)
    assert.notDeepEqual(dark, light, key + ' must follow host theme')
    assert.ok(luminance(dark) < 0.15, key + ' must stay dark in dark mode')
  }
})

// Design v2 visual rule: one accent. No colored type badges, no hardcoded
// near-black CTA that vanishes in dark mode, no v1 selection leftovers.
test('design v2 drops colored type badges and v1 selection tokens', () => {
  for (const gone of ['featBg', 'issueBg', 'refactorBg', 'raised', 'ink', 'selectBg', 'selectBgPop', 'accentBright', 'brandBar', 'ring']) {
    assert.equal(client.TB.color[gone], undefined, gone + ' must not come back')
  }
  assert.doesNotMatch(clientSource, /#0B0C0D/i)
})

// No host tokens exercises standalone fallbacks. Literal strings from the
// rendered tree ensure titles, type/stage text, step counts and step titles
// are checked on their actual ancestor backgrounds, including selected rows.
const readable = (text) =>
  tasks.some((task) => text === task.title) ||
  ['功能', '缺陷', '重构', '当前', '阻塞', '待验证', '解除绑定', '推进任务', '激活任务', '人工',
    // feat-10-24: table header and segmented filter labels.
    '任务', '类型', '阶段', '进度', '步骤', '全部'].includes(text) ||
  /(?:Completed|Current|Pending) step$/.test(text) ||
  /^验收：/.test(text) ||
  /^\d+\/\d+(?: 步骤)?$/.test(text) ||
  / · /.test(text)
for (const [mode, palette] of Object.entries({ fallback: {}, light: palettes.light, dark: palettes.dark })) {
  for (const selected of tasks.map((task) => task.slug)) {
    for (const [view, tree] of Object.entries(renderViews(client, selected))) {
      test(`${mode} ${view} selected=${selected}: text is readable`, () => {
        const base = color(palette['--dsw-alias-bg-base'] || '#ffffff', palette)
        const text = color(palette['--dsw-alias-label-primary'] || '#0f172a', palette)
        const entries = textColors(tree, palette, base, text).filter(({ text }) => readable(text))
        assert.ok(entries.length >= 8, 'Expected titles, meta and step text, got ' + entries.length)
        if (view === 'board') {
          for (const label of ['任务', '类型', '阶段', '进度', '全部']) {
            assert.ok(entries.some((e) => e.text === label), 'contrast matrix covers ' + label)
          }
        }
        for (const { text, foreground, background } of entries) {
          const ratio = contrast(foreground, background)
          assert.ok(ratio >= 4.5, `${text}: contrast ${ratio.toFixed(2)} < 4.5:1`)
        }
      })
    }
  }
}

// ---- Popover: current-task card + grouped rows ---------------------------
const buildBoard = (selected, currentTask, overrides = {}) => {
  const props = {
    board: { tasks, currentTask },
    selected,
    t,
    filter: 'all',
    busy: false,
    stepsOpen: false,
    onToggleSteps: () => {},
    onSelect: () => {},
    onActivate: () => {},
    onDeactivate: () => {},
  }
  const tree = client.KanbanBoard(Object.assign(props, overrides))
  const rows = flat(tree).filter((node) => node.type === 'div' && node.props.role === 'listitem')
  const card = flat(tree).find((node) => node.props && node.props['data-current-card'] === 'true') || null
  return { tree, rows, card }
}
const rowOf = (rows, task) => rows.find((node) => texts(node).includes(task.title)) || null
const buttons = (node) => flat(node).filter((n) => n.type === 'button')
const labelled = (node, label) => buttons(node).filter((n) => String(n.props['aria-label'] || '').startsWith(label))

test('current task lives in the card (with steps), not in the row list', () => {
  const [first, second] = tasks
  const { rows, card } = buildBoard(second.slug, first.slug)
  assert.ok(card, 'current-task card must render when a task is bound')
  assert.ok(texts(card).includes(first.title))
  assert.equal(rowOf(rows, first), null, 'the bound task must not be repeated as a row')
  assert.ok(rowOf(rows, second) && rowOf(rows, tasks[2]), 'every other open task gets a row')
  // Steps are kept visible on the card.
  assert.ok(texts(card).includes('Current step'), 'card shows the step checklist')
  // Exactly one unbind action, on the card, labelled with the task title.
  assert.equal(labelled(card, zh.deactivate).length, 1)
  for (const row of rows) assert.equal(labelled(row, zh.deactivate).length, 0, 'rows never carry the unbind action')
})

test('no bound task: the card becomes a pick-one prompt and every open task is a row', () => {
  const { rows, card, tree } = buildBoard(tasks[0].slug, null)
  assert.equal(card, null)
  assert.ok(texts(tree).includes(zh.noCurrentTask))
  assert.equal(rows.length, tasks.length)
})

test('rows never nest buttons and keep exactly one ▶ action', () => {
  const { rows } = buildBoard(tasks[1].slug, tasks[0].slug)
  assert.ok(rows.length >= 2)
  for (const row of rows) {
    assert.equal(row.props.style.boxSizing, 'border-box', 'row must set border-box')
    for (const b of buttons(row)) {
      assert.equal(buttons(b).length, 1, 'row actions must not be nested inside another button')
    }
    const play = labelled(row, zh.activate)
    assert.equal(play.length, 1, 'each row has exactly one activate action')
    assert.ok(flat(play[0]).some((n) => n.props && n.props.d === 'M7 4.5v15l13-7.5-13-7.5Z'), 'play glyph uses the stroke path')
  }
})

test('row ▶ selects first, then binds, stops propagation and honours busy', () => {
  const [first, second] = tasks
  const calls = []
  const { rows } = buildBoard(second.slug, first.slug, {
    onSelect: (slug) => calls.push(['select', slug]),
    onActivate: (slug) => calls.push(['activate', slug]),
  })
  const play = labelled(rowOf(rows, second), zh.activate)[0]
  assert.equal(play.props.disabled, false)
  assert.equal(play.props.style.cursor, 'pointer')
  let stopped = 0
  play.props.onClick({ stopPropagation: () => { stopped += 1 } })
  assert.equal(stopped, 1, 'row click must not bubble to the popover')
  assert.deepEqual(calls, [['select', second.slug], ['activate', second.slug]])
  play.props.onClick(undefined) // synthetic event without stopPropagation
  assert.equal(calls.length, 4)

  const busy = labelled(rowOf(buildBoard(second.slug, first.slug, { busy: true }).rows, second), zh.activate)[0]
  assert.equal(busy.props.disabled, true)
  assert.equal(busy.props.style.opacity, 0.5)
  assert.equal(busy.props.style.cursor, 'not-allowed')
})

test('card unbind clears the binding, stops propagation and honours busy', () => {
  const [first] = tasks
  let deactivated = 0
  let selectCalls = 0
  const { card } = buildBoard(first.slug, first.slug, {
    onDeactivate: () => { deactivated += 1 },
    onSelect: () => { selectCalls += 1 },
  })
  const stop = labelled(card, zh.deactivate)[0]
  let stopped = 0
  stop.props.onClick({ stopPropagation: () => { stopped += 1 } })
  assert.equal(stopped, 1)
  assert.equal(deactivated, 1)
  assert.equal(selectCalls, 0, 'unbinding must not move the selection')
  const busyStop = labelled(buildBoard(first.slug, first.slug, { busy: true }).card, zh.deactivate)[0]
  assert.equal(busyStop.props.disabled, true)
})

// v2 selection model: a quiet tint only. No brand border, no accent bar, no
// absolute decoration inside rows.
test('selected rows carry no border, bar or absolutely positioned decoration', () => {
  const views = renderViews(client, tasks[1].slug)
  const { rows } = buildBoard(tasks[1].slug, tasks[0].slug)
  const tableRows = flat(views.board).filter((n) => n.props && /tw-tr/.test(n.props.className || ''))
  assert.ok(tableRows.length >= tasks.length)
  const selectedTable = tableRows.find((n) => n.props['data-selected'] === 'true')
  assert.equal(selectedTable.props.style.background, client.TB.color.brandTint)
  for (const row of [...rows, ...tableRows]) {
    for (const n of flat(row)) {
      const s = (n.props && n.props.style) || {}
      assert.ok(!Object.entries(s).some(([k, v]) => /^border/.test(k) && String(v).includes(client.TB.color.brand)), 'no brand border')
      if (n !== row) assert.notEqual(s.position, 'absolute', 'no absolutely positioned bar/dot')
    }
  }
})

// ---- Step checklist --------------------------------------------------------
const step = (title, status, extra = {}) => ({ id: title, title, status, ...extra })
const stepRows = (tree) => flat(tree).filter((n) => n.type === 'li')

test('StepList emphasises the current step with acceptance and the human tag', () => {
  const tree = client.StepList({
    t,
    steps: [step('A', 'completed'), step('B', 'in_progress', { acceptance: ['x', 'y'], verification: 'human' }), step('C', 'pending')],
  })
  const lis = stepRows(tree)
  assert.equal(lis.length, 3)
  const cur = lis.find((li) => li.props['data-step-current'] === 'true')
  assert.ok(cur && texts(cur).includes('B'))
  assert.ok(texts(cur).includes(zh.acceptanceLabel + '：x；y'))
  assert.ok(texts(cur).includes(zh.humanTag))
  assert.ok(texts(cur).includes(zh.stepInProgress))
})

test('StepList shows the blocked reason on a blocked current step', () => {
  const tree = client.StepList({ t, steps: [step('A', 'completed'), step('B', 'blocked', { blockedReason: 'waiting' })] })
  assert.ok(texts(tree).includes(zh.blocked + '：waiting'))
})

test('StepList compact folds earlier completed steps but keeps the last one', () => {
  const steps = [step('A', 'completed'), step('B', 'completed'), step('C', 'completed'), step('D', 'verifying'), step('E', 'pending')]
  const compact = client.StepList({ t, steps, compact: true })
  const all = texts(compact)
  assert.ok(all.includes(zh.stepsFolded.replace('{n}', '2')))
  assert.ok(!all.includes('A') && !all.includes('B'))
  assert.ok(all.includes('C') && all.includes('D') && all.includes('E'))
  const full = texts(client.StepList({ t, steps }))
  for (const s of 'ABCDE') assert.ok(full.includes(s))
})

test('StepList renders an empty hint without steps', () => {
  assert.ok(texts(client.StepList({ t, steps: [] })).includes(zh.noSteps))
})

// ---- feat-10-22: type badges + foldable completed group ------------------
const doneTask = { ...tasks[0], slug: 'theme-done', title: 'Done task', status: 'completed', phase: 'completed', archived: true }
// Scripted hooks: KanbanExpandedModal calls useState(query) then useState(doneOpen).
// Only explicitly supplied values override; otherwise the component's own initial
// value is used — so "folded by default" really tests the component default.
function renderModal({ query, doneOpen } = {}) {
  const sets = []
  const overrides = { 0: query, 1: doneOpen }
  let i = 0
  const c = loadClient(undefined, {
    react: {
      useState: (init) => {
        const idx = i++
        const value = overrides[idx] === undefined ? init : overrides[idx]
        return [value, (v) => sets.push([idx, v])]
      },
    },
  })
  const tree = c.KanbanExpandedModal({
    board: { tasks: [...tasks, doneTask], currentTask: null }, t: (k) => c.zh[k] || k, selected: null,
    filter: 'all', busy: false, onSelect() {}, onActivate() {}, onDeactivate() {}, onFilterChange() {}, onClose() {},
  })
  return { tree, sets }
}
const doneToggle = (tree) => flat(tree).find((n) => n.type === 'button' && 'aria-expanded' in n.props)

test('expanded board rows show a distinct type badge per work type', () => {
  const badges = flat(renderViews(client).board).filter((n) => n.props && n.props['data-work-type'])
  const icons = {}
  for (const b of badges) {
    const svg = flat(b).find((n) => n.type === 'svg')
    assert.ok(svg, 'badge has an icon')
    icons[b.props['data-work-type']] = JSON.stringify(svg.children)
  }
  assert.deepEqual(Object.keys(icons).sort(), ['feat', 'issue', 'refactor'])
  assert.equal(new Set(Object.values(icons)).size, 3, 'each type has its own glyph')
  for (const b of badges) {
    assert.equal(b.props.style.color, client.TB.color.textSecondary, 'badge text stays neutral')
    assert.equal(b.props.style.border, '1px solid ' + client.TB.color.borderStrong, 'badge border stays neutral')
  }
})

test('a task without a work type falls back to plain text, not an empty pill', () => {
  const untyped = { ...tasks[2], slug: 'theme-untyped', workType: null }
  const c = loadClient()
  const tree = c.KanbanExpandedModal({
    board: { tasks: [untyped], currentTask: null }, t: (k) => c.zh[k] || k, selected: null,
    filter: 'all', busy: false, onSelect() {}, onActivate() {}, onDeactivate() {}, onFilterChange() {}, onClose() {},
  })
  for (const n of flat(tree)) {
    assert.notEqual(n.props && n.props['data-work-type'], '', 'no badge for an untyped task')
  }
})

test('completed group is folded by default and toggles both ways', () => {
  const { tree, sets } = renderModal()
  const toggle = doneToggle(tree)
  assert.ok(toggle)
  assert.equal(toggle.props['aria-expanded'], false, 'component default must be folded')
  assert.ok(texts(toggle).includes(zh.colArchive) && texts(toggle).includes('1'))
  assert.ok(!texts(tree).includes('Done task'), 'completed rows hidden while folded')
  toggle.props.onClick()
  assert.deepEqual(sets, [[1, true]], 'click expands')
  const open = renderModal({ doneOpen: true }).tree
  assert.equal(doneToggle(open).props['aria-expanded'], true)
  assert.ok(texts(open).includes('Done task'))
  const collapse = renderModal({ doneOpen: true })
  collapse.tree && doneToggle(collapse.tree).props.onClick()
  assert.deepEqual(collapse.sets, [[1, false]], 'click again folds it back')
})

test('a search query reveals the completed group even when folded', () => {
  const { tree, sets } = renderModal({ query: 'done' })
  assert.equal(doneToggle(tree).props['aria-expanded'], true)
  assert.ok(texts(tree).includes('Done task'))
  // While searching the group is force-expanded: a click must not flip the
  // in-memory fold state (that would surprise the user after clearing search).
  doneToggle(tree).props.onClick()
  assert.deepEqual(sets, [], 'click while searching is a no-op')
})

test('the done toggle is accessible: phrasing content only, aria-controls wired', () => {
  const folded = doneToggle(renderModal().tree)
  assert.equal(folded.props['aria-controls'], undefined, 'nothing to control while folded')
  assert.ok(!flat(folded).some((n) => n.type === 'div'), 'button may not contain flow content')

  const open = renderModal({ doneOpen: true }).tree
  const expanded = doneToggle(open)
  const bodyId = expanded.props['aria-controls']
  assert.equal(bodyId, 'trellis-kanban-done-group')
  assert.ok(!flat(expanded).some((n) => n.type === 'div'), 'button may not contain flow content')
  const body = flat(open).find((n) => n.props && n.props.id === bodyId)
  assert.ok(body, 'aria-controls points at the expanded body')
  assert.equal(body.props.role, 'group')
  assert.equal(body.props['aria-label'], zh.colArchive)
})

test('expanded board details show the full step checklist for the selection', () => {
  const tree = renderViews(client, tasks[0].slug).board
  const aside = flat(tree).find((n) => n.type === 'aside')
  assert.ok(aside)
  for (const s of ['Completed step', 'Current step', 'Pending step']) assert.ok(texts(aside).includes(s))
})

// ---- Parent-child tasks (S4) ---------------------------------------------
const pcTasks = () => {
  const [feat, issue, refactor] = tasks
  return [
    { ...feat, slug: 'pc-parent', title: 'Parent task', parentSlug: null, status: 'in_progress', phase: 'in_progress', archived: false },
    { ...issue, slug: 'pc-child-plan', title: 'Child planning task', parentSlug: 'pc-parent', status: 'planning', phase: 'planning', archived: false },
    { ...refactor, slug: 'pc-child-done', title: 'Child done task', parentSlug: 'pc-parent', status: 'completed', phase: 'completed', archived: true },
  ]
}
const pcProps = (t, extras = {}) => Object.assign({
  board: { tasks: pcTasks(), currentTask: null },
  t,
  selected: null,
  filter: 'all',
  busy: false,
  stepsOpen: false,
  onSelect() {},
  onActivate() {},
  onDeactivate() {},
  onFilterChange() {},
  onClose() {},
  onToggleSteps() {},
}, extras)
const pcSets = (state) => {
  const sets = []
  let i = 0
  const c = loadClient(undefined, { react: {
    useState: (init) => {
      const idx = i++
      return [state[idx] === undefined ? init : state[idx], (v) => sets.push([idx, v])]
    },
  } })
  return { c, sets, t: (key) => c.zh[key] || key }
}
const pcModal = ({ state = {}, ...props } = {}) => {
  const h = pcSets(state)
  return { ...h, tree: h.c.KanbanExpandedModal(pcProps(h.t, props)) }
}
const pcBoard = ({ state = {}, ...props } = {}) => {
  const h = pcSets(state)
  return { ...h, tree: h.c.KanbanBoard(pcProps(h.t, props)) }
}
const tableRows = (tree) => flat(tree).filter((n) => n.props && /tw-tr/.test(n.props.className || ''))
const toggleFor = (tree, slug) => flat(tree).find((n) => n.props && n.props['data-child-toggle'] === slug)
const chainOf = (node) => flat(node).filter((n) => n.props && /tw-chain-link/.test(n.props.className || ''))
const slugsOf = (rows) => rows.map((n) => n.props['data-slug'])

test('expanded board: children follow their parent, whatever their own phase', () => {
  const { tree, t } = pcModal({ state: { 2: new Set(), 1: true } })
  const rows = tableRows(tree)
  assert.deepEqual(slugsOf(rows), ['pc-parent', 'pc-child-plan', 'pc-child-done'])
  const [parent, child] = rows
  assert.ok(texts(parent).includes(t('parentTag')))
  assert.ok(texts(child).includes(t('childTag')))
  assert.notEqual(child.props.style.padding, parent.props.style.padding, 'child row is indented')
  const link = chainOf(child)[0]
  assert.ok(link, 'child row carries a chain connector')
  assert.equal(link.props.style.borderLeft, '1px solid ' + client.TB.color.borderStrong)
  assert.equal(chainOf(parent).length, 0, 'top-level rows have no connector')
})

test('expanded board: a parent moving to archive carries its children with it', () => {
  const archived = pcTasks().concat([
    { ...tasks[0], slug: 'pc-archive', title: 'Archived parent', parentSlug: null, status: 'completed', phase: 'completed', archived: true },
    { ...tasks[1], slug: 'pc-archive-child', title: 'Archived child', parentSlug: 'pc-archive', status: 'in_progress', phase: 'in_progress', archived: false },
  ])
  const { c, t } = pcSets({ 1: true, 2: new Set() })
  const tree = c.KanbanExpandedModal(pcProps(t, { board: { tasks: archived, currentTask: null } }))
  const group = flat(tree).find((n) => n.props && n.props['data-group'] === 'done')
  assert.ok(group, 'archive group is rendered when expanded')
  assert.ok(texts(group).includes('Archived parent'))
  assert.ok(texts(group).includes('Archived child'))
  assert.deepEqual(slugsOf(tableRows(group)), ['pc-archive', 'pc-archive-child'])
})

test('parents with children are folded by default in both board views', () => {
  const modal = pcModal()
  assert.deepEqual(slugsOf(tableRows(modal.tree)), ['pc-parent'])
  const toggle = toggleFor(modal.tree, 'pc-parent')
  assert.ok(toggle)
  assert.equal(toggle.props['aria-expanded'], false)
  assert.equal(toggle.props['aria-controls'], undefined)
  assert.ok(texts(toggle).includes(zh.childrenCount.replace('{n}', '2')))
  const popover = pcBoard()
  const rows = flat(popover.tree).filter((n) => n.type === 'div' && n.props.role === 'listitem')
  assert.deepEqual(slugsOf(rows), ['pc-parent'])
  assert.ok(toggleFor(popover.tree, 'pc-parent'), 'popover parent also has its own fold control')
})

test('a parent fold toggles open and then closed again', () => {
  const closed = pcModal()
  toggleFor(closed.tree, 'pc-parent').props.onClick()
  assert.equal(closed.sets.length, 1)
  assert.equal(closed.sets[0][0], 2, 'fold state lives in its own useState slot')
  assert.deepEqual([...closed.sets[0][1]], [], 'clicking removes the parent from collapsed')
  const open = pcModal({ state: { 2: closed.sets[0][1] } })
  const toggle = toggleFor(open.tree, 'pc-parent')
  assert.equal(toggle.props['aria-expanded'], true)
  assert.equal(toggle.props['aria-controls'], 'trellis-kanban-children-pc-parent')
  const body = flat(open.tree).find((n) => n.props && n.props.id === 'trellis-kanban-children-pc-parent')
  assert.ok(body && body.props.role === 'group')
  assert.deepEqual(slugsOf(tableRows(body)), ['pc-child-plan', 'pc-child-done'])
  toggle.props.onClick()
  assert.deepEqual([...open.sets[0][1]], ['pc-parent'], 'a second click folds the parent again')
})

test('search force-expands children, and clicking a fold cannot flip memory', () => {
  const { tree, sets } = pcModal({ state: { 0: 'pc' } })
  assert.deepEqual(slugsOf(tableRows(tree)), ['pc-parent', 'pc-child-plan', 'pc-child-done'])
  const toggle = toggleFor(tree, 'pc-parent')
  assert.equal(toggle.props['aria-expanded'], true)
  toggle.props.onClick()
  assert.deepEqual(sets, [], 'no in-memory fold is recorded while searching')
})

test('folded children are not part of keyboard navigation', () => {
  const picks = []
  const scrolled = []
  const folded = pcModal({ selected: 'pc-child-plan', onSelect: (slug) => picks.push(slug) })
  const list = flat(folded.tree).find((n) => n.props && n.props.role === 'list' && typeof n.props.onKeyDown === 'function')
  assert.equal(list.props['aria-activedescendant'], undefined)
  list.props.onKeyDown({
    key: 'ArrowDown',
    preventDefault() {},
    currentTarget: { querySelector: (sel) => ({ scrollIntoView: (o) => scrolled.push([sel, o]) }) },
  })
  assert.deepEqual(picks, ['pc-parent'], 'navigation skips the folded child')
  assert.deepEqual(JSON.parse(JSON.stringify(scrolled)), JSON.parse(JSON.stringify([['[data-slug="pc-parent"]', { block: 'nearest' }]])))
  const open = pcModal({ state: { 2: new Set() }, selected: 'pc-child-plan' })
  const openList = flat(open.tree).find((n) => n.props && n.props.role === 'list' && typeof n.props.onKeyDown === 'function')
  assert.equal(openList.props['aria-activedescendant'], 'trellis-kanban-row-pc-child-plan')
})

test('popover children follow the parent with a connector and no nested buttons', () => {
  const { tree, t } = pcBoard({ state: { 0: new Set() } })
  const rows = flat(tree).filter((n) => n.type === 'div' && n.props.role === 'listitem')
  assert.deepEqual(slugsOf(rows), ['pc-parent', 'pc-child-plan'])
  const link = chainOf(rows[1])[0]
  assert.ok(link, 'popover child row carries a connector')
  assert.equal(link.props.style.borderLeft, '1px solid ' + client.TB.color.borderStrong)
  assert.ok(texts(rows[0]).includes(t('parentTag')))
  assert.ok(texts(rows[1]).includes(t('childTag')))
  const group = flat(tree).find((n) => n.props && n.props.id === 'trellis-kanban-children-pc-parent')
  assert.ok(group && group.props.role === 'group')
  for (const row of rows) {
    for (const b of buttons(row)) assert.equal(buttons(b).length, 1, 'fold and play controls stay siblings')
  }
})

test('parent-child tags are readable in light and dark themes', () => {
  const { tree } = pcModal({ state: { 2: new Set() } })
  for (const [mode, palette] of [['light', palettes.light], ['dark', palettes.dark]]) {
    const base = color(palette['--dsw-alias-bg-base'] || '#ffffff', palette)
    const foreground = color(palette['--dsw-alias-label-primary'] || '#0f172a', palette)
    const wanted = [zh.parentTag, zh.childTag, zh.childrenCount.replace('{n}', '2')]
    const entries = textColors(tree, palette, base, foreground).filter(({ text }) => wanted.includes(text))
    assert.ok(entries.length >= 3, mode + ' covers every parent/child tag')
    for (const { text, foreground: fg, background } of entries) {
      assert.ok(contrast(fg, background) >= 4.5, mode + ' ' + text + ' is readable')
    }
  }
})

test('fold control is a compact neutral pill beside the row, never inside it', () => {
  const { tree } = pcModal()
  const toggle = toggleFor(tree, 'pc-parent')
  assert.ok(toggle, 'real button keeps the fold contract')
  assert.match(toggle.props.className, /tw-chain-pill/)
  assert.equal(toggle.props.style.borderRadius, client.TB.R.pill)
  assert.equal(toggle.props.style.background, client.TB.color.well)
  assert.equal(toggle.props.style.color, client.TB.color.textSecondary)
  assert.equal(toggle.props['aria-expanded'], false)
  assert.ok(texts(toggle).includes(zh.childrenCount.replace('{n}', '2')))
  assert.equal(buttons(toggle).length, 1, 'fold control is a button with no nested button')
  const parentRow = tableRows(tree)[0]
  assert.ok(!flat(parentRow).includes(toggle), 'toggle is a sibling of the row button')
  const line = flat(tree).find((n) => n.props && /tw-chain-row/.test(n.props.className || '') && flat(n).includes(toggle))
  assert.ok(line, 'row and toggle share one horizontal band')
  assert.ok(flat(line).includes(parentRow), 'the row button lives in the same band')
})

test('parent and child relation tags are neutral pills in both views', () => {
  const modal = pcModal({ state: { 2: new Set() } })
  const popover = pcBoard({ state: { 0: new Set() } })
  for (const tree of [modal.tree, popover.tree]) {
    const pills = flat(tree).filter((n) => {
      const s = (n.props && n.props.style) || {}
      return s.borderRadius === client.TB.R.pill &&
        texts(n).some((text) => text === zh.parentTag || text === zh.childTag)
    })
    assert.ok(pills.length >= 2, 'parent and child tags are pill-shaped')
    for (const pill of pills) {
      assert.equal(pill.props.style.background, client.TB.color.well)
      assert.equal(pill.props.style.color, client.TB.color.textSecondary)
      assert.equal(pill.props.style.border, '1px solid ' + client.TB.color.border)
    }
  }
})

// Three-level chains: each fold owns only its direct children. A full
// pre-order subtree here used to duplicate grandchildren and desync arrow
// navigation from what is on screen.
const pc3Tasks = () => {
  const [feat, issue, refactor] = tasks
  return [
    { ...feat, slug: 'pc3-a', title: 'Three level A', parentSlug: null, status: 'in_progress', phase: 'in_progress' },
    { ...issue, slug: 'pc3-b', title: 'Three level B', parentSlug: 'pc3-a', status: 'in_progress', phase: 'in_progress' },
    { ...refactor, slug: 'pc3-c', title: 'Three level C', parentSlug: 'pc3-b', status: 'planning', phase: 'planning' },
  ]
}
const pc3Board = () => ({ tasks: pc3Tasks(), currentTask: null })
test('expanded board renders a three-level chain once, with matching depth and navigation', () => {
  const open = pcModal({ state: { 2: new Set() }, board: pc3Board(), selected: 'pc3-c' })
  const rows = tableRows(open.tree)
  assert.deepEqual(slugsOf(rows), ['pc3-a', 'pc3-b', 'pc3-c'], 'no duplicated grandchild')
  assert.deepEqual(rows.map((r) => r.props.style.padding), [
    '8px 10px 8px 10px', '8px 10px 8px 24px', '8px 10px 8px 38px',
  ], 'depth increases one level at a time')
  assert.equal(flat(open.tree).filter((n) => n.props && /tw-chain-link/.test(n.props.className || '')).length, 2)
  const list = flat(open.tree).find((n) => n.props && n.props.role === 'list' && typeof n.props.onKeyDown === 'function')
  assert.equal(list.props['aria-activedescendant'], 'trellis-kanban-row-pc3-c')
  const picks = []
  const spied = pcModal({ state: { 2: new Set() }, board: pc3Board(), selected: 'pc3-b', onSelect: (slug) => picks.push(slug) })
  const spiedList = flat(spied.tree).find((n) => n.props && n.props.role === 'list' && typeof n.props.onKeyDown === 'function')
  spiedList.props.onKeyDown({ key: 'ArrowDown', preventDefault() {}, currentTarget: { querySelector: () => ({ scrollIntoView() {} }) } })
  assert.deepEqual(picks, ['pc3-c'], 'arrow sequence follows the rendered order')

  const foldedB = pcModal({ state: { 2: new Set(['pc3-b']) }, board: pc3Board(), selected: 'pc3-c' })
  assert.deepEqual(slugsOf(tableRows(foldedB.tree)), ['pc3-a', 'pc3-b'], 'C is hidden while B is folded')
  const foldedList = flat(foldedB.tree).find((n) => n.props && n.props.role === 'list' && typeof n.props.onKeyDown === 'function')
  assert.equal(foldedList.props['aria-activedescendant'], undefined)
  const foldedPicks = []
  const foldedSpied = pcModal({
    state: { 2: new Set(['pc3-b']) }, board: pc3Board(), selected: 'pc3-a',
    onSelect: (slug) => foldedPicks.push(slug),
  })
  const foldedSpiedList = flat(foldedSpied.tree).find((n) => n.props && n.props.role === 'list' && typeof n.props.onKeyDown === 'function')
  foldedSpiedList.props.onKeyDown({ key: 'ArrowDown', preventDefault() {}, currentTarget: { querySelector: () => ({ scrollIntoView() {} }) } })
  assert.deepEqual(foldedPicks, ['pc3-b'], 'arrow stays on the visible rows')
})

test('popover renders a three-level chain once, with matching indent and navigation', () => {
  const open = pcBoard({ state: { 0: new Set() }, board: pc3Board(), selected: 'pc3-b' })
  const rows = flat(open.tree).filter((n) => n.type === 'div' && n.props.role === 'listitem')
  assert.deepEqual(slugsOf(rows), ['pc3-a', 'pc3-b', 'pc3-c'], 'no duplicated grandchild')
  assert.deepEqual(rows.slice(1).map((r) => chainOf(r)[0].props.style.marginLeft), [6, 18], 'indent grows per level')
  assert.equal(flat(open.tree).filter((n) => n.props && /tw-chain-link/.test(n.props.className || '')).length, 2)
  const list = flat(open.tree).find((n) => n.props && n.props.role === 'list' && typeof n.props.onKeyDown === 'function')
  const picks = []
  const spied = pcBoard({ state: { 0: new Set() }, board: pc3Board(), selected: 'pc3-b', onSelect: (slug) => picks.push(slug) })
  const spiedList = flat(spied.tree).find((n) => n.props && n.props.role === 'list' && typeof n.props.onKeyDown === 'function')
  spiedList.props.onKeyDown({ key: 'ArrowDown', preventDefault() {}, currentTarget: { querySelector: () => ({ scrollIntoView() {} }) } })
  assert.deepEqual(picks, ['pc3-c'], 'arrow sequence follows the rendered order')

  const foldedB = pcBoard({ state: { 0: new Set(['pc3-b']) }, board: pc3Board(), selected: 'pc3-c' })
  const foldedRows = flat(foldedB.tree).filter((n) => n.type === 'div' && n.props.role === 'listitem')
  assert.deepEqual(slugsOf(foldedRows), ['pc3-a', 'pc3-b'], 'C is hidden while B is folded')
})

// D4: the initial fold set is seeded from every task that has direct children,
// not only roots. An intermediate parent must not start expanded just because
// it is not a root. These cases deliberately pass NO explicit Set override on
// the first render so the seed itself is exercised (scripted useState returns
// its eager init when no override is supplied).
test('default seed folds intermediate parents in the expanded board', () => {
  const initial = pcModal({ board: pc3Board() })
  assert.deepEqual(slugsOf(tableRows(initial.tree)), ['pc3-a'], 'only A is visible while both A and B are seeded folded')

  toggleFor(initial.tree, 'pc3-a').props.onClick()
  assert.equal(initial.sets.length, 1)
  assert.equal(initial.sets[0][0], 2)
  const bFolded = pcModal({ state: { 2: initial.sets[0][1] }, board: pc3Board() })
  assert.deepEqual(slugsOf(tableRows(bFolded.tree)), ['pc3-a', 'pc3-b'], 'B stays folded after A opens')

  toggleFor(bFolded.tree, 'pc3-b').props.onClick()
  const allOpen = pcModal({ state: { 2: bFolded.sets[0][1] }, board: pc3Board() })
  assert.deepEqual(slugsOf(tableRows(allOpen.tree)), ['pc3-a', 'pc3-b', 'pc3-c'], 'C only appears after B opens')

  toggleFor(allOpen.tree, 'pc3-b').props.onClick()
  const bRefolded = pcModal({ state: { 2: allOpen.sets[0][1] }, board: pc3Board() })
  assert.deepEqual(slugsOf(tableRows(bRefolded.tree)), ['pc3-a', 'pc3-b'], 'folding B hides C again')
})

test('default seed folds intermediate parents in the popover board', () => {
  const rowsOf = (tree) => flat(tree).filter((n) => n.type === 'div' && n.props.role === 'listitem')
  const initial = pcBoard({ board: pc3Board() })
  assert.deepEqual(slugsOf(rowsOf(initial.tree)), ['pc3-a'], 'only A is visible with the default seed')

  toggleFor(initial.tree, 'pc3-a').props.onClick()
  const bFolded = pcBoard({ state: { 0: initial.sets[0][1] }, board: pc3Board() })
  assert.deepEqual(slugsOf(rowsOf(bFolded.tree)), ['pc3-a', 'pc3-b'], 'B stays folded after A opens')

  toggleFor(bFolded.tree, 'pc3-b').props.onClick()
  const allOpen = pcBoard({ state: { 0: bFolded.sets[0][1] }, board: pc3Board() })
  assert.deepEqual(slugsOf(rowsOf(allOpen.tree)), ['pc3-a', 'pc3-b', 'pc3-c'], 'C only appears after B opens')

  toggleFor(allOpen.tree, 'pc3-b').props.onClick()
  const bRefolded = pcBoard({ state: { 0: allOpen.sets[0][1] }, board: pc3Board() })
  assert.deepEqual(slugsOf(rowsOf(bRefolded.tree)), ['pc3-a', 'pc3-b'], 'folding B hides C again')
})
