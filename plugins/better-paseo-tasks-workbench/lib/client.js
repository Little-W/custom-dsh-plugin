const PACKAGE_ID = 'dsh-task-board'
const LEGACY_PACKAGE_ID = 'better-paseo-tasks-workbench'
const STYLE_ID = `${PACKAGE_ID}-styles`

const EMPTY_LIST = Object.freeze({ phase: 'ready', ids: [], byId: Object.freeze({}) })
const EMPTY_WORKSPACES = Object.freeze({ items: [], archivedSessionIds: [], pinnedSessionIds: [] })
const EMPTY_STORE = Object.freeze({
  getSnapshot: () => EMPTY_LIST,
  subscribe: () => () => {},
})
const EMPTY_WORKSPACE_STORE = Object.freeze({
  getSnapshot: () => EMPTY_WORKSPACES,
  subscribe: () => () => {},
})

function safeRead(read, fallback) {
  try {
    const value = read()
    return value ?? fallback
  } catch {
    return fallback
  }
}

function usableStore(store, fallback) {
  if (!store || typeof store.getSnapshot !== 'function' || typeof store.subscribe !== 'function') return fallback
  return store
}

function useStoreSnapshot(React, store) {
  const [snapshot, setSnapshot] = React.useState(() => safeRead(() => store.getSnapshot(), null))
  React.useEffect(() => {
    let active = true
    const publish = () => {
      if (!active) return
      setSnapshot(safeRead(() => store.getSnapshot(), null))
    }
    publish()
    const unsubscribe = safeRead(() => store.subscribe(publish), undefined)
    return () => {
      active = false
      if (typeof unsubscribe !== 'function') return
      try {
        unsubscribe()
      } catch {}
    }
  }, [store])
  return snapshot
}

const LANES = Object.freeze([
  { id: 'needs_input', label: '待输入', mark: '!', tone: 'input' },
  { id: 'running', label: '运行中', mark: '', tone: 'running' },
  { id: 'review', label: '待查看', mark: '✓', tone: 'review' },
  { id: 'done', label: '已完成', mark: '·', tone: 'done' },
  { id: 'archived', label: '已归档', mark: '▰', tone: 'done' },
])

function statusFor(statuses, sessionId) {
  if (statuses instanceof Map) return statuses.get(sessionId)
  return statuses && typeof statuses === 'object' ? statuses[sessionId] : undefined
}

function classifySession(row, status) {
  if (status?.pendingInteraction) return 'needs_input'
  if (status?.running ?? row.running) return 'running'
  if (status?.completionUnread) return 'review'
  return 'done'
}

function sessionTitle(row) {
  const projection = row.projectionValues?.title ?? row.projections?.values?.title
  const candidate = row.displayTitle ?? row.title ?? projection
  if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  if (candidate && typeof candidate === 'object') {
    const projected = candidate.title ?? candidate.value
    if (typeof projected === 'string' && projected.trim()) return projected.trim()
  }
  return row.sessionId
}

function sessionModelLabel(row) {
  const values = row.projectionValues ?? row.projections?.values
  const selection = values?.modelSelection?.lastUsed ?? values?.modelSelection?.next
  if (selection?.provider && selection?.model) return `${selection.provider} · ${selection.model}`
  if (typeof values?.agentPreset === 'string' && values.agentPreset) return values.agentPreset
  return ''
}

function sessionAgentLabel(row) {
  const values = row.projectionValues ?? row.projections?.values
  if (typeof values?.agentPreset === 'string' && values.agentPreset) return values.agentPreset
  const selection = values?.modelSelection?.lastUsed ?? values?.modelSelection?.next
  if (selection?.provider) return selection.provider
  return row.origin === 'subagent' ? '子 Agent' : '默认 Agent'
}

function projectSessions(snapshot, statuses, archivedSessionIds = []) {
  const byId = snapshot?.byId ?? EMPTY_LIST.byId
  const ids = Array.isArray(snapshot?.ids) ? snapshot.ids : Object.keys(byId)
  const archived = archivedSessionIds instanceof Set ? archivedSessionIds : new Set(archivedSessionIds)
  return ids
    .map((id) => byId[id])
    .filter((row) => row && row.blank !== true)
    .map((row) => {
      const sessionId = row.id ?? row.sessionId
      const parentSessionId = row.parentId ?? row.parentSessionId
      const status = statusFor(statuses, sessionId)
      const isArchived = archived.has(sessionId)
      return {
        ...row,
        sessionId,
        parentSessionId,
        title: sessionTitle({ ...row, sessionId }),
        running: status?.running ?? row.running,
        pendingInteraction: status?.pendingInteraction ?? null,
        completionUnread: status?.completionUnread === true,
        archived: isArchived,
        lane: isArchived ? 'archived' : classifySession(row, status),
      }
    })
    .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
}

function filterSessions(rows, query) {
  const needle = String(query ?? '').trim().toLocaleLowerCase()
  if (!needle) return rows
  return rows.filter((row) => [row.title, row.cwd, row.sessionId, row.parentSessionId]
    .some((value) => typeof value === 'string' && value.toLocaleLowerCase().includes(needle)))
}

function attachWorkspaces(rows, workspaces) {
  const members = new Map()
  for (const workspace of workspaces ?? []) {
    if (typeof workspace.workspaceId !== 'string' || !Array.isArray(workspace.sessionIds)) continue
    for (const id of workspace.sessionIds) {
      const entries = members.get(id) ?? []
      entries.push({ id: workspace.workspaceId, title: workspace.title || workspace.path || workspace.workspaceId })
      members.set(id, entries)
    }
  }
  return rows.map((row) => ({ ...row, workspaces: members.get(row.sessionId) ?? [] }))
}

function filterSessionScope(rows, agents, directories, kind) {
  return rows.filter((row) => {
    if (agents.length && !agents.includes(sessionAgentLabel(row))) return false
    if (directories.length && !row.workspaces?.some((workspace) => directories.includes(workspace.id))) return false
    if (kind === 'main' && row.parentSessionId) return false
    if (kind === 'subagent' && !row.parentSessionId) return false
    return true
  })
}

function filterBoardSessions(rows, query, options = {}, now = Date.now(), contentMatches = new Set()) {
  const { doneWindow = '24h', showSubtasks = true, showArchived = true } = options
  const doneAge = doneWindow === '24h' ? 24 * 60 * 60 * 1000 : doneWindow === '7d' ? 7 * 24 * 60 * 60 * 1000 : Number.POSITIVE_INFINITY
  const localMatches = new Set(filterSessions(rows, query).map((row) => row.sessionId))
  const needle = String(query ?? '').trim()
  return rows.filter((row) => {
    if (needle && !localMatches.has(row.sessionId) && !contentMatches.has(row.sessionId)) return false
    if (!showArchived && row.lane === 'archived') return false
    if (!showSubtasks && row.parentSessionId && (row.lane === 'review' || row.lane === 'done' || row.lane === 'archived')) return false
    if ((row.lane === 'done' || row.lane === 'archived') && Number.isFinite(doneAge) && now - (row.updatedAt ?? 0) > doneAge) return false
    return true
  })
}

function laneCounts(rows) {
  return Object.fromEntries(LANES.map((lane) => [lane.id, rows.filter((row) => row.lane === lane.id).length]))
}

function formatUpdatedAt(timestamp) {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return '时间未知'
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(timestamp))
  } catch {
    return new Date(timestamp).toLocaleString()
  }
}

function dateTimeValue(timestamp) {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return undefined
  return new Date(timestamp).toISOString()
}

function laneLabel(laneId) {
  return LANES.find((lane) => lane.id === laneId)?.label ?? laneId
}

function getSavedPreference(key) {
  return globalThis.localStorage?.getItem(`${PACKAGE_ID}.${key}`) ?? globalThis.localStorage?.getItem(`${LEGACY_PACKAGE_ID}.${key}`) ?? null
}

function readPreference(key, fallback) {
  try {
    const stored = getSavedPreference(key)
    if (stored === 'true') return true
    if (stored === 'false') return false
    return stored ?? fallback
  } catch {
    return fallback
  }
}

function readStringListPreference(key) {
  try {
    const value = JSON.parse(getSavedPreference(key) ?? '[]')
    return Array.isArray(value) ? [...new Set(value.filter((item) => typeof item === 'string' && item.length > 0))] : []
  } catch {
    return []
  }
}

function useCompactLayout(React, rootRef) {
  const [compact, setCompact] = React.useState(() => typeof window !== 'undefined' && window.matchMedia?.('(max-width: 620px)').matches === true)
  React.useEffect(() => {
    const node = rootRef.current
    if (!node) return undefined
    const update = () => setCompact(node.getBoundingClientRect().width <= 620)
    update()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update)
      return () => window.removeEventListener('resize', update)
    }
    const observer = new ResizeObserver(update)
    observer.observe(node)
    return () => observer.disconnect()
  }, [rootRef])
  return compact
}

function pendingLabel(interaction) {
  if (!interaction) return ''
  const kind = interaction.kind ?? interaction.type
  if (kind === 'approval' || kind === 'permission') return '等待审批'
  if (kind === 'question') return '等待回答'
  if (kind === 'plan') return '计划待审'
  return '等待处理'
}

function activeArchiveRefusal(error) {
  return error?.rpcError?.code === 'workspace/session-active' || error?.code === 'workspace/session-active'
}

async function workspaceSessionOperation(context, method, sessionId, options) {
  const uiWorkspace = context?.uiWorkspace
  if (typeof uiWorkspace?.[method] === 'function') return uiWorkspace[method](sessionId, options)
  const workspaces = context?.workspaces
  if (typeof workspaces?.[method] !== 'function') throw new Error('此 DSH 版本没有提供会话归档功能。')
  const result = await workspaces[method](sessionId, options)
  if (result?.ok === false) {
    const error = new Error(result.error?.message ?? result.error?.code ?? 'DSH 拒绝了会话归档操作。')
    error.rpcError = result.error
    throw error
  }
  return result?.value
}

const STYLES = `
.bpw-root {
  --bpw-bg: var(--dsw-alias-bg-base, #15171c);
  --bpw-layer: var(--dsw-alias-bg-layer-1, rgba(255, 255, 255, .035));
  --bpw-layer-raised: var(--dsw-alias-bg-layer-2, rgba(255, 255, 255, .065));
  --bpw-lane: color-mix(in srgb, var(--bpw-bg) 96%, var(--bpw-text));
  --bpw-text: var(--dsw-alias-label-primary, #f5f6f7);
  --bpw-secondary: var(--dsw-alias-label-secondary, #aeb3bc);
  --bpw-tertiary: var(--dsw-alias-label-tertiary, #818791);
  --bpw-border: var(--dsw-alias-border-l2, rgba(255, 255, 255, .11));
  --bpw-input: var(--dsw-alias-state-warn-primary, #d99a37);
  --bpw-running: var(--dsw-alias-state-business-primary, #5588ff);
  --bpw-review: var(--dsw-alias-state-success-primary, #28a879);
  --bpw-done: var(--bpw-tertiary);
  --bpw-error: var(--dsw-alias-state-error-primary, #e46c68);
  display: flex;
  container-type: inline-size;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  position: relative;
  overflow: hidden;
  color: var(--bpw-text);
  background: var(--bpw-bg);
  font-family: var(--dsw-font-family, var(--dsh-font-family-text, sans-serif));
  font-size: 14px;
}
.bpw-root *, .bpw-root *::before, .bpw-root *::after { box-sizing: border-box; }
.bpw-toolbar {
  position: sticky;
  z-index: 3;
  top: 0;
  display: grid;
  grid-template-columns: minmax(220px, 1fr) auto minmax(150px, 1fr);
  align-items: center;
  gap: 20px;
  min-height: 72px;
  padding: 12px 24px;
  border-bottom: 1px solid var(--bpw-border);
  background: var(--bpw-bg);
}
.bpw-heading { display: flex; align-items: center; gap: 12px; min-width: 0; }
.bpw-mark {
  display: grid;
  flex: 0 0 38px;
  width: 38px;
  height: 38px;
  place-items: center;
  border: 1px solid var(--bpw-border);
  border-radius: 11px;
  color: var(--bpw-running);
  background: var(--bpw-layer-raised);
  font-size: 21px;
  line-height: 1;
}
.bpw-title { overflow: hidden; margin: 0; color: var(--bpw-text); font-size: 16px; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
.bpw-subtitle { margin: 4px 0 0; color: var(--bpw-tertiary); font-size: 12px; }
.bpw-summary { display: flex; align-items: center; gap: 8px; }
.bpw-board-total { display: flex; align-items: baseline; justify-content: center; gap: 7px; white-space: nowrap; }
.bpw-board-total strong { color: var(--bpw-text); font-size: 14px; font-variant-numeric: tabular-nums; }
.bpw-board-total span { color: var(--bpw-secondary); font-size: 12px; }
.bpw-toolbar-spacer { justify-self: end; color: var(--bpw-tertiary); font-size: 11px; white-space: nowrap; }
.bpw-sidebar-toggle { justify-self: end; display: inline-flex; min-height: 34px; align-items: center; gap: 6px; padding: 0 10px; border: 1px solid var(--bpw-border); border-radius: 6px; color: var(--bpw-secondary); background: var(--bpw-layer); cursor: pointer; font: inherit; font-size: 12px; white-space: nowrap; }
.bpw-sidebar-toggle:hover { color: var(--bpw-text); background: var(--bpw-layer-raised); }
.bpw-sidebar-toggle:focus-visible { outline: 2px solid var(--bpw-running); outline-offset: 2px; }
.bpw-sidebar-toggle-icon { display: block; width: 16px; height: 16px; }
.bpw-visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
.bpw-summary-item { display: inline-flex; align-items: center; gap: 6px; padding: 6px 9px; border: 1px solid var(--bpw-border); border-radius: 999px; color: var(--bpw-secondary); background: var(--bpw-layer); white-space: nowrap; }
.bpw-summary-item strong { color: var(--bpw-text); font-variant-numeric: tabular-nums; font-weight: 650; }
.bpw-summary-item[data-tone="input"] strong { color: var(--bpw-input); }
.bpw-summary-item[data-tone="running"] strong { color: var(--bpw-running); }
.bpw-search { position: relative; display: flex; align-items: center; }
.bpw-search-icon { position: absolute; left: 12px; display: grid; width: 16px; height: 16px; place-items: center; color: var(--bpw-tertiary); pointer-events: none; }
.bpw-icon { display: block; width: 100%; height: 100%; flex: none; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.bpw-search input { width: 100%; height: 38px; padding: 0 12px 0 36px; border: 1px solid var(--bpw-border); border-radius: 8px; outline: none; color: var(--bpw-text); background: var(--bpw-layer); font: inherit; }
.bpw-search input::placeholder { color: var(--bpw-tertiary); }
.bpw-search input:focus { border-color: var(--bpw-running); box-shadow: 0 0 0 2px color-mix(in srgb, var(--bpw-running) 20%, transparent); }
.bpw-search-status { padding: 4px 24px 0; color: var(--bpw-tertiary); font-size: 11px; }
.bpw-search-status[data-tone="error"] { color: var(--bpw-error); }
.bpw-controls { display: flex; flex: 0 0 auto; align-items: center; flex-wrap: wrap; gap: 8px 14px; padding: 9px 24px; border-bottom: 1px solid var(--bpw-border); background: var(--bpw-bg); }
.bpw-control { display: inline-flex; align-items: center; gap: 7px; color: var(--bpw-secondary); font-size: 12px; }
.bpw-control select { min-height: 30px; padding: 0 26px 0 9px; border: 1px solid var(--bpw-border); border-radius: 6px; color: var(--bpw-text); background: var(--bpw-layer); font: inherit; }
.bpw-segmented { display: inline-flex; min-height: 30px; padding: 2px; border: 1px solid var(--bpw-border); border-radius: 7px; background: var(--bpw-layer); }
.bpw-segmented button { display: inline-flex; min-width: 38px; min-height: 24px; align-items: center; justify-content: center; padding: 0 8px; border: 0; border-radius: 5px; color: var(--bpw-secondary); background: transparent; cursor: pointer; font: inherit; font-size: 11px; }
.bpw-width-icon { display: block; width: 16px; height: 16px; }
.bpw-segmented button[aria-pressed="true"] { color: var(--bpw-text); background: var(--bpw-layer-raised); box-shadow: 0 2px 6px rgba(0, 0, 0, .22), 0 0 0 1px color-mix(in srgb, var(--bpw-running) 28%, transparent); }
.bpw-toggle { min-height: 30px; padding: 0 9px; border: 1px solid var(--bpw-border); border-radius: 6px; color: var(--bpw-secondary); background: transparent; cursor: pointer; font: inherit; font-size: 12px; }
.bpw-toggle[aria-pressed="true"] { border-color: color-mix(in srgb, var(--bpw-running) 50%, var(--bpw-border)); color: var(--bpw-text); background: color-mix(in srgb, var(--bpw-running) 12%, transparent); }
.bpw-mobile-lanes { display: none; }
.bpw-notice { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin: 14px 24px 0; padding: 10px 12px; border: 1px solid var(--bpw-border); border-radius: 8px; color: var(--bpw-secondary); background: var(--bpw-layer); }
.bpw-notice[data-tone="error"] { border-color: color-mix(in srgb, var(--bpw-error) 40%, var(--bpw-border)); color: var(--bpw-error); }
.bpw-notice button { border: 0; color: inherit; background: transparent; cursor: pointer; font: inherit; }
.bpw-content { display: flex; flex: 1; min-width: 0; min-height: 0; overflow: hidden; }
.bpw-board-area { display: flex; flex: 1; min-width: 0; min-height: 0; flex-direction: column; }
.bpw-board-scroll { flex: 1; min-width: 0; min-height: 0; overflow: auto; padding: 16px 12px 20px; }
.bpw-board-scroll::-webkit-scrollbar { height: 16px; width: 12px; }
.bpw-board-scroll::-webkit-scrollbar-track { background: var(--bpw-layer); border-radius: 8px; }
.bpw-board-scroll::-webkit-scrollbar-thumb { background: color-mix(in srgb, var(--bpw-secondary) 75%, var(--bpw-bg)); border: 3px solid var(--bpw-layer); border-radius: 8px; }
.bpw-board-scroll::-webkit-scrollbar-thumb:hover { background: var(--bpw-secondary); }
.bpw-board-scroll[data-scroll-control="true"]::-webkit-scrollbar:horizontal { height: 0; }
.bpw-horizontal-scroll { flex: none; padding: 0 12px 6px; background: var(--bpw-bg); }
.bpw-horizontal-scroll input { display: block; appearance: none; width: 100%; height: 18px; margin: 0; border-radius: 9px; background: color-mix(in srgb, var(--bpw-secondary) 22%, var(--bpw-bg)); cursor: pointer; }
.bpw-horizontal-scroll input::-webkit-slider-thumb { appearance: none; width: 96px; height: 12px; border-radius: 6px; background: color-mix(in srgb, var(--bpw-secondary) 75%, var(--bpw-bg)); }
.bpw-horizontal-scroll input::-webkit-slider-thumb:hover { background: var(--bpw-secondary); }
.bpw-horizontal-scroll input::-moz-range-thumb { width: 96px; height: 12px; border: 0; border-radius: 6px; background: var(--bpw-secondary); }
.bpw-horizontal-scroll input:focus-visible { outline: 2px solid var(--bpw-running); outline-offset: 2px; }
@supports not selector(::-webkit-scrollbar) {
  .bpw-board-scroll { scrollbar-width: auto; scrollbar-color: var(--bpw-secondary) var(--bpw-layer); }
}
.bpw-board { display: flex; align-items: stretch; gap: 10px; width: max-content; min-width: 100%; height: 100%; }
.bpw-lane { position: relative; display: flex; flex-direction: column; min-width: 0; max-height: 100%; overflow: hidden; border: 1px solid var(--bpw-border); border-radius: 5px; background: var(--bpw-lane); }
.bpw-board > .bpw-lane { flex: 0 0 clamp(250px, 19vw, 300px); }
.bpw-lane-resize { position: absolute; z-index: 2; top: 0; right: 0; bottom: 0; width: 10px; cursor: col-resize; touch-action: none; }
.bpw-lane-resize:hover, .bpw-lane-resize:focus-visible { background: color-mix(in srgb, var(--bpw-running) 25%, transparent); outline: none; }
.bpw-lane-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 48px; padding: 0 13px; border-bottom: 1px solid var(--bpw-border); }
.bpw-lane-title { display: flex; align-items: center; gap: 9px; min-width: 0; margin: 0; color: var(--bpw-text); font-size: 13px; font-weight: 650; }
.bpw-lane-mark { display: inline-flex; flex: 0 0 18px; width: 18px; height: 18px; align-items: center; justify-content: center; color: var(--bpw-lane-color); line-height: 0; }
.bpw-lane-mark[data-tone="running"] svg { animation: bpw-spin 1.25s linear infinite; }
.bpw-lane-count { min-width: 24px; padding: 2px 7px; border-radius: 999px; color: var(--bpw-secondary); background: var(--bpw-layer-raised); text-align: center; font-size: 12px; font-variant-numeric: tabular-nums; }
.bpw-lane-empty { display: flex; min-height: 126px; flex-direction: column; align-items: center; justify-content: center; gap: 8px; margin: 16px 10px; padding: 18px 14px; border: 1px dashed var(--bpw-border); border-radius: 7px; color: var(--bpw-secondary); text-align: center; }
.bpw-lane-empty-mark { display: flex; width: 20px; height: 20px; align-items: center; justify-content: center; color: var(--bpw-lane-color, var(--bpw-tertiary)); line-height: 0; }
.bpw-lane-empty strong { color: var(--bpw-text); font-size: 12px; font-weight: 600; }
.bpw-lane-empty span:last-child { color: var(--bpw-tertiary); font-size: 10px; line-height: 1.45; }
.bpw-cards { display: flex; flex: 1; flex-direction: column; gap: 9px; min-height: 96px; padding: 10px; overflow-y: auto; }
.bpw-lane[data-wide="true"] .bpw-cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-content: start; align-items: start; }
.bpw-card { min-width: 0; padding: 12px; border: 1px solid var(--bpw-border); border-radius: 8px; background: var(--bpw-bg); transition: border-color 120ms ease, background 120ms ease; }
.bpw-card:hover { border-color: color-mix(in srgb, var(--bpw-running) 38%, var(--bpw-border)); background: var(--bpw-layer-raised); }
.bpw-card-title-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.bpw-card-title { display: -webkit-box; min-width: 0; overflow: hidden; margin: 0; color: var(--bpw-text); font-size: 13px; font-weight: 600; line-height: 1.45; text-align: left; overflow-wrap: anywhere; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.bpw-card-title-button { display: block; min-width: 0; max-width: 100%; padding: 0; border: 0; color: inherit; background: transparent; cursor: pointer; font: inherit; text-align: left; }
.bpw-card-eyebrow { display: flex; align-items: center; gap: 6px; min-width: 0; margin-bottom: 9px; color: var(--bpw-tertiary); font-size: 10px; }
.bpw-card-origin { overflow: hidden; flex: 0 1 auto; text-overflow: ellipsis; white-space: nowrap; }
.bpw-card-model { overflow: hidden; min-width: 0; margin-top: 8px; padding: 4px 7px; border-radius: 999px; color: var(--bpw-secondary); background: var(--bpw-layer-raised); font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
.bpw-card-path { display: inline-flex; max-width: 100%; margin-top: 8px; padding: 4px 7px; overflow: hidden; border-radius: 999px; color: var(--bpw-running); background: color-mix(in srgb, var(--bpw-running) 11%, transparent); font-family: var(--dsw-font-family-code, monospace); font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
.bpw-status { display: inline-flex; flex: 0 0 auto; align-items: center; gap: 5px; max-width: 102px; padding: 3px 7px; border-radius: 999px; color: var(--bpw-lane-color); background: color-mix(in srgb, var(--bpw-lane-color) 12%, transparent); font-size: 11px; white-space: nowrap; }
.bpw-location { margin: 9px 0 0; color: var(--bpw-secondary); font-family: var(--dsw-font-family-code, monospace); font-size: 11px; line-height: 1.45; overflow-wrap: anywhere; }
.bpw-parent { margin: 8px 0 0; color: var(--bpw-tertiary); font-size: 11px; overflow-wrap: anywhere; }
.bpw-card-footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 11px; padding-top: 9px; border-top: 1px solid var(--bpw-border); }
.bpw-updated { min-width: 0; color: var(--bpw-tertiary); font-size: 11px; font-variant-numeric: tabular-nums; }
.bpw-actions { display: flex; align-items: center; gap: 6px; }
.bpw-card-quick-actions { display: flex; align-items: center; gap: 6px; margin-top: 10px; }
.bpw-branch-summary { margin-top: 10px; padding: 9px; border: 1px solid var(--bpw-border); border-radius: 6px; background: var(--bpw-layer); }
.bpw-branch-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--bpw-secondary); font-size: 11px; }
.bpw-branch-files { display: flex; max-height: 180px; flex-direction: column; gap: 5px; overflow: auto; margin: 8px 0 0; padding: 0; list-style: none; }
.bpw-branch-file { display: flex; min-width: 0; align-items: center; justify-content: space-between; gap: 8px; color: var(--bpw-secondary); font-size: 11px; }
.bpw-branch-file span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bpw-branch-file span:last-child { flex: none; color: var(--bpw-tertiary); font-variant-numeric: tabular-nums; }
.bpw-branch-note { margin: 8px 0 0; color: var(--bpw-secondary); font-size: 11px; line-height: 1.5; }
.bpw-branch-file-details { min-width: 0; }
.bpw-branch-file-details summary { cursor: pointer; list-style: none; }
.bpw-branch-file-details summary::-webkit-details-marker { display: none; }
.bpw-diff-lines { max-height: 220px; overflow: auto; margin: 6px 0 0; padding: 8px; border-radius: 5px; color: var(--bpw-text); background: var(--bpw-bg); font: 10px/1.5 var(--dsw-font-family-code, monospace); white-space: pre; }
.bpw-button { display: inline-flex; min-height: 30px; align-items: center; justify-content: center; gap: 6px; padding: 0 9px; border: 1px solid var(--bpw-border); border-radius: 6px; color: var(--bpw-secondary); background: transparent; cursor: pointer; font: inherit; font-size: 11px; white-space: nowrap; }
.bpw-button:hover { border-color: var(--bpw-running); color: var(--dsw-alias-label-primary, var(--bpw-text)); background: var(--bpw-layer-raised); }
.bpw-button:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--bpw-running)); outline-offset: 2px; }
.bpw-button-primary { border-color: transparent; color: var(--dsw-alias-label-primary-foreground, #fff); background: var(--dsw-alias-button-primary-fill, #326cf5); }
.bpw-button-primary:hover { color: var(--dsw-alias-label-primary-foreground, #fff); background: var(--dsw-alias-button-primary-hover, #245bd7); }
.bpw-button-danger { color: var(--bpw-error); }
.bpw-empty { display: grid; min-height: 90px; flex: 1; place-items: center; padding: 14px; color: var(--bpw-tertiary); font-size: 12px; text-align: center; }
.bpw-load { display: flex; min-height: 190px; align-items: center; justify-content: center; color: var(--bpw-secondary); }
.bpw-session-view { position: absolute; z-index: 20; inset: 0; display: flex; justify-content: flex-end; background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, .35)); }
.bpw-session-view[data-closing="true"] { pointer-events: none; animation: bpw-mask-out 180ms ease both; }
.bpw-session-view[data-closing="true"] .bpw-session-panel { animation: bpw-slide-out 180ms ease both; }
.bpw-session-panel { display: flex; flex-direction: column; width: min(760px, 86vw); height: 100%; min-width: 0; border-left: 1px solid var(--bpw-border); background: var(--bpw-bg); box-shadow: var(--dsw-elevation-panel, 0 12px 36px rgba(0, 0, 0, .24)); }
.bpw-session-panel { animation: bpw-slide-in 200ms ease-out both; }
.bpw-session-head { display: flex; flex: 0 0 auto; align-items: center; justify-content: space-between; gap: 12px; min-height: 54px; padding: 8px 14px; border-bottom: 1px solid var(--bpw-border); }
.bpw-session-head strong { overflow: hidden; color: var(--bpw-text); font-size: 13px; text-overflow: ellipsis; white-space: nowrap; }
.bpw-session-body { display: flex; flex: 1; min-width: 0; min-height: 0; overflow: hidden; }
.bpw-session-body > * { flex: 1; min-width: 0; min-height: 0; }
.bpw-detail-scroll { flex: 1; min-width: 0; overflow: auto; padding: 18px; }
.bpw-detail-status { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px; border: 1px solid var(--bpw-border); border-radius: 8px; background: var(--bpw-layer); }
.bpw-detail-status strong { color: var(--bpw-text); font-size: 13px; }
.bpw-detail-section { margin-top: 18px; }
.bpw-detail-section h3 { margin: 0 0 8px; color: var(--bpw-tertiary); font-size: 11px; font-weight: 650; letter-spacing: .04em; text-transform: uppercase; }
.bpw-detail-value { margin: 0; color: var(--bpw-text); font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; }
.bpw-detail-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 20px; }
.bpw-detail-actions .bpw-button { min-height: 36px; padding: 0 12px; font-size: 12px; }
.bpw-confirm-layer { position: absolute; z-index: 30; inset: 0; display: grid; place-items: center; padding: 20px; background: var(--dsw-alias-bg-mask-2, rgba(0, 0, 0, .48)); }
.bpw-confirm { width: min(420px, 100%); padding: 20px; border: 1px solid var(--bpw-border); border-radius: 12px; background: var(--bpw-bg); box-shadow: var(--dsw-elevation-prominent, 0 16px 48px rgba(0, 0, 0, .3)); }
.bpw-confirm h2 { margin: 0; color: var(--bpw-text); font-size: 16px; }
.bpw-confirm p { margin: 10px 0 18px; color: var(--bpw-secondary); font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; }
.bpw-confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }
.bpw-sidebar { display: flex; flex: 0 0 286px; min-width: 0; min-height: 0; flex-direction: column; overflow: auto; border-left: 1px solid var(--bpw-border); background: var(--bpw-bg); }
.bpw-sidebar { animation: bpw-sidebar-in 180ms ease-out both; }
.bpw-sidebar[data-closing="true"] { pointer-events: none; overflow: hidden; animation: bpw-sidebar-out 180ms ease both; }
.bpw-sidebar-head { padding: 16px 16px 12px; border-bottom: 1px solid var(--bpw-border); }
.bpw-sidebar-head strong { display: block; color: var(--bpw-text); font-size: 14px; font-variant-numeric: tabular-nums; }
.bpw-side-counts { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; margin-top: 12px; }
.bpw-side-count { display: flex; min-width: 0; flex-direction: column; align-items: center; gap: 5px; padding: 8px 3px; border: 1px solid var(--bpw-border); border-radius: 8px; color: var(--bpw-secondary); background: var(--bpw-layer); cursor: pointer; font: inherit; }
.bpw-side-count strong { color: var(--bpw-text); font-size: 12px; font-variant-numeric: tabular-nums; }
.bpw-side-count span:not(.bpw-lane-mark) { overflow: hidden; max-width: 100%; font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
.bpw-side-count:hover, .bpw-side-count:focus-visible { border-color: var(--bpw-running); outline: none; }
.bpw-side-section { padding: 14px 16px; border-bottom: 1px solid var(--bpw-border); }
.bpw-side-section h2 { margin: 0 0 10px; color: var(--bpw-secondary); font-size: 12px; font-weight: 600; }
.bpw-side-search { box-sizing: border-box; width: 100%; min-height: 32px; margin-bottom: 6px; padding: 0 9px; border: 1px solid var(--bpw-border); border-radius: 6px; color: var(--bpw-text); background: var(--bpw-layer); font: inherit; font-size: 11px; }
.bpw-side-search:focus-visible { outline: 2px solid var(--bpw-running); outline-offset: 1px; }
.bpw-side-options { display: flex; flex-direction: column; gap: 3px; }
.bpw-side-option { display: flex; min-width: 0; min-height: 32px; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 8px; border: 1px solid transparent; border-radius: 6px; color: var(--bpw-secondary); background: transparent; cursor: pointer; font: inherit; text-align: left; }
.bpw-side-option:hover, .bpw-side-option:focus-visible { border-color: var(--bpw-border); outline: none; }
.bpw-side-option[aria-pressed="true"] { border-color: color-mix(in srgb, var(--bpw-running) 45%, var(--bpw-border)); color: var(--bpw-text); background: color-mix(in srgb, var(--bpw-running) 10%, transparent); }
.bpw-side-option span:first-child { overflow: hidden; font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
.bpw-side-option span:last-child { flex: 0 0 auto; color: var(--bpw-tertiary); font-size: 10px; font-variant-numeric: tabular-nums; }
.bpw-recent-list { display: flex; flex-direction: column; gap: 4px; }
.bpw-recent { display: flex; min-width: 0; flex-direction: column; gap: 4px; padding: 8px; border: 1px solid transparent; border-radius: 7px; color: var(--bpw-text); background: transparent; cursor: pointer; font: inherit; text-align: left; }
.bpw-recent:hover, .bpw-recent:focus-visible { border-color: var(--bpw-border); background: var(--bpw-layer); outline: none; }
.bpw-recent-title { overflow: hidden; font-size: 11px; line-height: 1.4; text-overflow: ellipsis; white-space: nowrap; }
.bpw-recent-meta { color: var(--bpw-tertiary); font-size: 10px; }
@keyframes bpw-spin { to { transform: rotate(360deg); } }
@keyframes bpw-slide-in { from { transform: translateX(100%); } to { transform: translateX(0); } }
@keyframes bpw-slide-out { from { transform: translateX(0); } to { transform: translateX(100%); } }
@keyframes bpw-mask-out { to { background: transparent; } }
@keyframes bpw-sidebar-in { from { flex-basis: 0; opacity: 0; } to { flex-basis: 286px; opacity: 1; } }
@keyframes bpw-sidebar-out { from { flex-basis: 286px; opacity: 1; } to { flex-basis: 0; opacity: 0; } }
@container (max-width: 980px) {
  .bpw-toolbar { grid-template-columns: minmax(160px, 1fr) auto; gap: 12px; padding: 10px 16px; }
  .bpw-board-total { grid-column: 2; grid-row: 1; }
  .bpw-toolbar-spacer { display: none; }
  .bpw-sidebar-toggle { display: none; }
  .bpw-board-scroll { padding: 16px; }
  .bpw-sidebar { display: none; }
  .bpw-board { height: 100%; }
}
@container (max-width: 620px) {
  .bpw-toolbar { grid-template-columns: minmax(0, 1fr) auto; gap: 9px; padding: 10px 12px; }
  .bpw-heading { display: none; }
  .bpw-board-total { grid-column: 2; grid-row: 1; }
  .bpw-toolbar-spacer { display: none; }
  .bpw-summary { grid-column: 1 / -1; grid-row: 2; gap: 6px; }
  .bpw-summary-item { padding: 5px 8px; font-size: 12px; }
  .bpw-search { grid-column: 1; grid-row: 1; }
  .bpw-controls { gap: 7px; padding: 8px 12px; }
  .bpw-control { flex: 1 1 auto; justify-content: space-between; }
  .bpw-control select { max-width: 152px; }
  .bpw-toggle { min-height: 34px; }
  .bpw-mobile-lanes { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 4px; padding: 8px 10px 0; }
  .bpw-mobile-lane { display: flex; min-width: 0; min-height: 42px; flex-direction: column; align-items: center; justify-content: center; gap: 2px; padding: 3px 2px; border: 1px solid transparent; border-radius: 7px; color: var(--bpw-tertiary); background: transparent; cursor: pointer; font: inherit; }
  .bpw-mobile-lane[aria-pressed="true"] { border-color: var(--bpw-border); color: var(--bpw-text); background: var(--bpw-layer-raised); }
  .bpw-mobile-lane span:first-child { overflow: hidden; max-width: 100%; font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
  .bpw-mobile-lane strong { color: var(--bpw-secondary); font-size: 11px; font-variant-numeric: tabular-nums; }
  .bpw-board-scroll { padding: 12px; }
  .bpw-board { display: block; width: 100%; min-width: 0; height: auto; }
  .bpw-board > .bpw-lane { width: 100%; min-height: 0; max-height: none; }
  .bpw-lane-resize { display: none; }
  .bpw-controls select { max-width: 140px; }
  .bpw-cards { min-height: 54px; max-height: none; }
  .bpw-card-footer { align-items: flex-start; flex-direction: column; }
  .bpw-actions { width: 100%; }
  .bpw-actions .bpw-button { flex: 1; }
  .bpw-card-quick-actions .bpw-button { flex: 1; }
  .bpw-session-panel { width: 100%; }
  .bpw-session-head { min-height: 52px; }
  .bpw-detail-scroll { padding: 14px; }
  .bpw-notice { margin: 10px 12px 0; }
}
@media (prefers-reduced-motion: reduce) {
  .bpw-lane-mark[data-tone="running"] svg { animation: none; }
  .bpw-card { transition: none; }
  .bpw-sidebar, .bpw-sidebar[data-closing="true"], .bpw-session-panel, .bpw-session-view[data-closing="true"], .bpw-session-view[data-closing="true"] .bpw-session-panel { animation-duration: 1ms; }
}
`

function mountStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return () => {}
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = STYLES
  document.head.appendChild(style)
  return () => style.remove()
}

function createPanel(React) {
  const h = React.createElement

  function icon(name) {
    const paths = {
      needs_input: [h('circle', { key: 'circle', cx: 12, cy: 12, r: 9 }), h('path', { key: 'mark', d: 'M12 7v5m0 4h.01' })],
      running: [h('path', { key: 'spinner', d: 'M21 12a9 9 0 1 1-5.5-8.3' })],
      review: [h('circle', { key: 'circle', cx: 12, cy: 12, r: 9 }), h('path', { key: 'check', d: 'm8 12 2.7 2.7L16.5 9' })],
      done: [h('circle', { key: 'circle', cx: 12, cy: 12, r: 9 }), h('path', { key: 'check', d: 'm8 12 2.7 2.7L16.5 9' })],
      archived: [h('rect', { key: 'box', x: 4, y: 7, width: 16, height: 13, rx: 2 }), h('path', { key: 'line', d: 'M3 4h18v3H3zm7 7h4' })],
      search: [h('circle', { key: 'circle', cx: 10.5, cy: 10.5, r: 6.5 }), h('path', { key: 'handle', d: 'm15.5 15.5 4 4' })],
      compact: [h('rect', { key: 'rect', x: 8, y: 4, width: 8, height: 16, rx: 1.5 })],
      standard: [h('rect', { key: 'rect', x: 5, y: 4, width: 14, height: 16, rx: 1.5 })],
      wide: [h('rect', { key: 'rect', x: 3, y: 4, width: 18, height: 16, rx: 1.5 })],
      sidebar: [h('rect', { key: 'frame', x: 3, y: 4, width: 18, height: 16, rx: 2 }), h('path', { key: 'divider', d: 'M15 4v16' })],
    }
    return h('svg', { className: 'bpw-icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' }, ...(paths[name] ?? []))
  }

  function WorkbenchContent({ service, conversation }) {
    const context = service?.ctx
    const rootRef = React.useRef(null)
    const boardScrollRef = React.useRef(null)
    const horizontalControlRef = React.useRef(null)
    const resizeRef = React.useRef(null)
    const positionsRef = React.useRef(new Map())
    const wideStateRef = React.useRef('')
    const layoutStateRef = React.useRef('')
    const diffStateRef = React.useRef(null)
    const scrollControlRef = React.useRef({ frame: 0, target: 0 })
    const sessionList = usableStore(safeRead(() => context.sessions.list, null), EMPTY_STORE)
    const sessionStatus = usableStore(safeRead(() => context.uiSession.sessionStatus, null), EMPTY_STORE)
    const workspaceList = usableStore(safeRead(() => context.workspaces.list, null), EMPTY_WORKSPACE_STORE)
    const listSnapshot = useStoreSnapshot(React, sessionList)
    const statuses = useStoreSnapshot(React, sessionStatus)
    const workspaceSnapshot = useStoreSnapshot(React, workspaceList)
    const compact = useCompactLayout(React, rootRef)
    const [query, setQuery] = React.useState(() => { try { return getSavedPreference('query') ?? '' } catch { return '' } })
    const [agentFilter, setAgentFilter] = React.useState(() => readStringListPreference('agentFilter'))
    const [directoryFilter, setDirectoryFilter] = React.useState(() => readStringListPreference('directoryFilter'))
    const [agentSearch, setAgentSearch] = React.useState('')
    const [directorySearch, setDirectorySearch] = React.useState('')
    const [sessionKindFilter, setSessionKindFilter] = React.useState(() => { const value = readPreference('sessionKindFilter', 'all'); return ['all', 'main', 'subagent'].includes(value) ? value : 'all' })
    const [sidebarOpen, setSidebarOpen] = React.useState(() => readPreference('sidebarOpen', true) !== false)
    const [sidebarMounted, setSidebarMounted] = React.useState(() => readPreference('sidebarOpen', true) !== false)
    const [laneWidths, setLaneWidths] = React.useState(() => {
      try {
        const value = JSON.parse(getSavedPreference('laneWidths') ?? '{}')
        return Object.fromEntries(LANES.filter((lane) => Number.isFinite(value?.[lane.id])).map((lane) => [lane.id, Math.max(240, Math.min(800, value[lane.id]))]))
      } catch { return {} }
    })
    const [openSessionId, setOpenSessionId] = React.useState(null)
    const [sessionClosing, setSessionClosing] = React.useState(false)
    const closeTimerRef = React.useRef(null)
    const [showConversation, setShowConversation] = React.useState(false)
    const [mobileLane, setMobileLane] = React.useState(null)
    const [doneWindow, setDoneWindow] = React.useState(() => {
      const saved = readPreference('doneWindow', '7d')
      return ['24h', '7d', 'all'].includes(saved) ? saved : '7d'
    })
    const [showSubtasks, setShowSubtasks] = React.useState(() => readPreference('showSubtasks', true) !== false)
    const [showArchived, setShowArchived] = React.useState(() => readPreference('showArchived', true) !== false)
    const [pendingAction, setPendingAction] = React.useState(null)
    const [busySessionId, setBusySessionId] = React.useState(null)
    const [notice, setNotice] = React.useState(null)
    const [branchPreview, setBranchPreview] = React.useState({})
    const [branchDiff, setBranchDiff] = React.useState({})
    const [horizontalScroll, setHorizontalScroll] = React.useState({ max: 0, value: 0 })
    const [contentSearch, setContentSearch] = React.useState({ query: '', status: 'idle', items: [] })
    const touchStart = React.useRef(null)

    React.useEffect(() => mountStyles(), [])
    React.useEffect(() => {
      const element = boardScrollRef.current
      if (!element) return undefined
      const update = () => {
        const max = Math.max(0, element.scrollWidth - element.clientWidth)
        const value = element.scrollLeft
        setHorizontalScroll((previous) => previous.max === max && previous.value === value ? previous : { max, value })
      }
      update()
      if (typeof ResizeObserver === 'undefined') return undefined
      const observer = new ResizeObserver(update)
      observer.observe(element)
      if (element.firstElementChild) observer.observe(element.firstElementChild)
      return () => observer.disconnect()
    }, [compact, sidebarOpen, showArchived, listSnapshot?.phase])
    React.useEffect(() => {
      const control = horizontalControlRef.current
      const board = boardScrollRef.current
      if (!control || !board) return undefined
      const scrollState = scrollControlRef.current
      const step = () => {
        const distance = scrollState.target - board.scrollLeft
        if (Math.abs(distance) < 0.5) {
          board.scrollLeft = scrollState.target
          scrollState.frame = 0
          return
        }
        board.scrollLeft += distance * 0.18
        scrollState.frame = requestAnimationFrame(step)
      }
      const onWheel = (event) => {
        if (event.ctrlKey) return
        const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
        if (!delta) return
        event.preventDefault()
        const max = Math.max(0, board.scrollWidth - board.clientWidth)
        const amount = delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? board.clientWidth : 1)
        scrollState.target = Math.max(0, Math.min(max, board.scrollLeft + amount))
        if (!scrollState.frame) scrollState.frame = requestAnimationFrame(step)
      }
      control.addEventListener('wheel', onWheel, { passive: false })
      return () => {
        control.removeEventListener('wheel', onWheel)
        if (scrollState.frame) cancelAnimationFrame(scrollState.frame)
        scrollState.frame = 0
      }
    }, [compact, horizontalScroll.max > 0])
    React.useEffect(() => {
      const normalized = query.trim()
      if (!normalized) {
        setContentSearch({ query: '', status: 'idle', items: [] })
        return undefined
      }
      const search = context?.sessions?.search
      if (typeof search !== 'function') {
        setContentSearch({ query: normalized, status: 'error', items: [] })
        return undefined
      }
      const controller = new AbortController()
      setContentSearch({ query: normalized, status: 'loading', items: [] })
      const timer = setTimeout(() => {
        search.call(context.sessions, normalized, controller.signal).then((result) => {
          if (controller.signal.aborted) return
          if (!result?.ok) throw new Error(result?.error?.message ?? '会话内容搜索失败。')
          setContentSearch({ query: normalized, status: 'ready', items: result.value?.items ?? [] })
        }).catch(() => {
          if (controller.signal.aborted) return
          setContentSearch({ query: normalized, status: 'error', items: [] })
        })
      }, 250)
      return () => {
        clearTimeout(timer)
        controller.abort()
      }
    }, [query, context?.sessions])
    React.useEffect(() => {
      try { globalThis.localStorage?.setItem(`${PACKAGE_ID}.doneWindow`, doneWindow) } catch {}
    }, [doneWindow])
    React.useEffect(() => {
      try { globalThis.localStorage?.setItem(`${PACKAGE_ID}.showSubtasks`, String(showSubtasks)) } catch {}
    }, [showSubtasks])
    React.useEffect(() => {
      try { globalThis.localStorage?.setItem(`${PACKAGE_ID}.showArchived`, String(showArchived)) } catch {}
    }, [showArchived])
    React.useEffect(() => {
      try { globalThis.localStorage?.setItem(`${PACKAGE_ID}.query`, query) } catch {}
    }, [query])
    React.useEffect(() => {
      try { globalThis.localStorage?.setItem(`${PACKAGE_ID}.agentFilter`, JSON.stringify(agentFilter)) } catch {}
    }, [agentFilter])
    React.useEffect(() => {
      try { globalThis.localStorage?.setItem(`${PACKAGE_ID}.directoryFilter`, JSON.stringify(directoryFilter)) } catch {}
    }, [directoryFilter])
    React.useEffect(() => {
      try { globalThis.localStorage?.setItem(`${PACKAGE_ID}.sessionKindFilter`, sessionKindFilter) } catch {}
    }, [sessionKindFilter])
    React.useEffect(() => {
      try { globalThis.localStorage?.setItem(`${PACKAGE_ID}.sidebarOpen`, String(sidebarOpen)) } catch {}
    }, [sidebarOpen])
    React.useEffect(() => {
      if (sidebarOpen) { setSidebarMounted(true); return undefined }
      const timer = setTimeout(() => setSidebarMounted(false), 180)
      return () => clearTimeout(timer)
    }, [sidebarOpen])
    React.useEffect(() => () => clearTimeout(closeTimerRef.current), [])
    React.useEffect(() => {
      try { globalThis.localStorage?.setItem(`${PACKAGE_ID}.laneWidths`, JSON.stringify(laneWidths)) } catch {}
    }, [laneWidths])
    React.useEffect(() => {
      if (!openSessionId && !pendingAction) return undefined
      const onKeyDown = (event) => {
        if (event.key !== 'Escape') return
        if (pendingAction) setPendingAction(null)
        else closeDetails()
      }
      document.addEventListener('keydown', onKeyDown)
      return () => document.removeEventListener('keydown', onKeyDown)
    }, [openSessionId, pendingAction])

    const allRows = React.useMemo(
      () => attachWorkspaces(projectSessions(listSnapshot, statuses, workspaceSnapshot?.archivedSessionIds), workspaceSnapshot?.items),
      [listSnapshot, statuses, workspaceSnapshot],
    )
    const searchSnapshot = contentSearch.query === query.trim() ? contentSearch : { query: query.trim(), status: 'idle', items: [] }
    const contentMatches = React.useMemo(() => new Set(searchSnapshot.items.map((item) => item.sessionId)), [searchSnapshot])
    const contentSnippets = React.useMemo(() => new Map(searchSnapshot.items.map((item) => [item.sessionId, item.snippet])), [searchSnapshot])
    const agentOptions = React.useMemo(() => [...new Set([...allRows.map(sessionAgentLabel), ...agentFilter])].sort((a, b) => a.localeCompare(b, 'zh-CN')), [allRows, agentFilter])
    const directoryOptions = React.useMemo(() => {
      const options = new Map((workspaceSnapshot?.items ?? []).map((workspace) => [workspace.workspaceId, workspace.title || workspace.path || workspace.workspaceId]))
      for (const id of directoryFilter) if (!options.has(id)) options.set(id, id)
      return [...options].sort((a, b) => a[1].localeCompare(b[1], 'zh-CN'))
    }, [workspaceSnapshot, directoryFilter])
    const scopedRows = React.useMemo(() => filterSessionScope(allRows, agentFilter, directoryFilter, sessionKindFilter), [allRows, agentFilter, directoryFilter, sessionKindFilter])
    const visibleRows = React.useMemo(
      () => filterBoardSessions(scopedRows, query, { doneWindow, showSubtasks, showArchived }, Date.now(), contentMatches)
        .map((row) => ({ ...row, searchSnippet: contentSnippets.get(row.sessionId) })),
      [scopedRows, query, doneWindow, showSubtasks, showArchived, contentMatches, contentSnippets],
    )
    const counts = React.useMemo(() => laneCounts(visibleRows), [visibleRows])
    const visibleLanes = showArchived ? LANES : LANES.filter((lane) => lane.id !== 'archived')
    const selectedMobileLane = visibleLanes.some((lane) => lane.id === mobileLane)
      ? mobileLane
      : (counts.needs_input ? 'needs_input' : counts.running ? 'running' : counts.review ? 'review' : visibleLanes[0]?.id ?? 'done')
    const renderedLanes = compact ? visibleLanes.filter((lane) => lane.id === selectedMobileLane) : visibleLanes
    const layoutSignature = JSON.stringify([renderedLanes.map((lane) => lane.id), visibleRows.map((row) => [row.sessionId, row.lane])])
    const wideSignature = LANES.map((lane) => (laneWidths[lane.id] ?? 280) >= 500 ? '1' : '0').join('')
    ;(React.useLayoutEffect ?? React.useEffect)(() => {
      const board = rootRef.current?.querySelector?.('.bpw-board')
      if (!board) return
      const boardRect = board.getBoundingClientRect()
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      const shouldAnimate = wideStateRef.current !== wideSignature || layoutStateRef.current !== layoutSignature || diffStateRef.current !== branchDiff
      const cards = Array.from(board.querySelectorAll('.bpw-card[data-session-id]'))
      const next = new Map()
      cards.forEach((card, index) => {
        const box = card.getBoundingClientRect()
        const position = { left: box.left - boardRect.left, top: box.top - boardRect.top }
        const laneId = card.closest('.bpw-lane')?.id ?? ''
        next.set(card.dataset.sessionId, { ...position, laneId })
        const previous = positionsRef.current.get(card.dataset.sessionId)
        if (!previous || reduced || typeof card.animate !== 'function') {
          if (!previous && !reduced && typeof card.animate === 'function') {
            card.animate(
              [{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'translateY(0)' }],
              { duration: 280, delay: Math.min(index, 12) * 45, easing: 'ease-out', fill: 'backwards' },
            )
          }
          return
        }
        if (!shouldAnimate) return
        const dx = previous.left - position.left
        const dy = previous.top - position.top
        if (previous.laneId !== laneId || Math.abs(dx) > 1 || Math.abs(dy) > 1) {
          card.animate(
            [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
            { duration: 260, easing: 'cubic-bezier(.2, .8, .2, 1)' },
          )
        }
      })
      positionsRef.current = next
      wideStateRef.current = wideSignature
      layoutStateRef.current = layoutSignature
      diffStateRef.current = branchDiff
    }, [layoutSignature, wideSignature, laneWidths, compact, branchDiff])
    const childCounts = React.useMemo(() => {
      const result = Object.create(null)
      for (const row of allRows) {
        if (row.parentSessionId) result[row.parentSessionId] = (result[row.parentSessionId] ?? 0) + 1
      }
      return result
    }, [allRows])
    const selectedSession = openSessionId ? allRows.find((row) => row.sessionId === openSessionId) : null

    function openDetails(row) {
      clearTimeout(closeTimerRef.current)
      setSessionClosing(false)
      setOpenSessionId(row.sessionId)
      setShowConversation(false)
      setNotice(null)
    }

    function closeDetails() {
      if (sessionClosing) return
      setSessionClosing(true)
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = setTimeout(() => { setOpenSessionId(null); setSessionClosing(false) }, 180)
    }

    async function loadBranch(row) {
      const panel = safeRead(() => context.remote.forgePanel, null)
      if (typeof panel?.branches !== 'function') return
      setBranchPreview((prev) => ({ ...prev, [row.sessionId]: { state: 'loading' } }))
      try {
        const result = await panel.branches(row.sessionId)
        setBranchPreview((prev) => ({ ...prev, [row.sessionId]: result?.ok
          ? { state: 'ready', current: result.value?.current ?? null }
          : { state: 'error' } }))
      } catch {
        setBranchPreview((prev) => ({ ...prev, [row.sessionId]: { state: 'error' } }))
      }
    }

    async function loadBranchDiff(row) {
      const panel = safeRead(() => context.remote.forgePanel, null)
      if (typeof panel?.localDiff !== 'function') return
      setBranchDiff((prev) => ({ ...prev, [row.sessionId]: { state: 'loading' } }))
      try {
        const result = await panel.localDiff(row.sessionId, { kind: 'branch' })
        const value = result?.value
        setBranchDiff((prev) => ({ ...prev, [row.sessionId]: result?.ok && Array.isArray(value?.files)
          ? { state: 'ready', base: value.base, files: value.files, omitted: value.omitted ?? 0 }
          : { state: 'error' } }))
      } catch {
        setBranchDiff((prev) => ({ ...prev, [row.sessionId]: { state: 'error' } }))
      }
    }

    async function openConversation(row) {
      clearTimeout(closeTimerRef.current)
      setSessionClosing(false)
      setOpenSessionId(row.sessionId)
      setShowConversation(true)
      setNotice(null)
      try {
        if (row.archived) await workspaceSessionOperation(context, 'unarchiveSession', row.sessionId)
        if (typeof service?.showSession === 'function') service.showSession(row.sessionId)
        else if (typeof context?.uiWorkspace?.openSession === 'function') context.uiWorkspace.openSession(row.sessionId)
        else throw new Error('此 DSH 版本没有提供会话打开功能。')
      } catch (error) {
        setNotice({ tone: 'error', text: error instanceof Error ? error.message : String(error) })
        setShowConversation(false)
      }
    }

    async function archiveSession(row) {
      try {
        await workspaceSessionOperation(context, 'archiveSession', row.sessionId)
        setNotice({ tone: 'info', text: `已归档「${row.title}」。` })
      } catch (error) {
        if (activeArchiveRefusal(error)) {
          setPendingAction({ kind: 'stop-and-archive', row })
          return
        }
        setNotice({ tone: 'error', text: error instanceof Error ? error.message : String(error) })
      }
    }

    async function restoreSession(row) {
      try {
        await workspaceSessionOperation(context, 'unarchiveSession', row.sessionId)
        setNotice({ tone: 'info', text: `已恢复「${row.title}」。` })
      } catch (error) {
        setNotice({ tone: 'error', text: error instanceof Error ? error.message : String(error) })
      }
    }

    function requestRowAction(row) {
      if (row.archived) {
        void restoreSession(row)
      } else if (row.running) {
        setPendingAction({ kind: 'stop', row })
      } else {
        void archiveSession(row)
      }
    }

    function moveMobileLane(direction) {
      const currentIndex = visibleLanes.findIndex((lane) => lane.id === selectedMobileLane)
      const next = visibleLanes[Math.max(0, Math.min(visibleLanes.length - 1, currentIndex + direction))]
      if (next) setMobileLane(next.id)
    }

    function onTouchStart(event) {
      if (event.touches?.length === 1) touchStart.current = { x: event.touches[0].clientX, y: event.touches[0].clientY }
    }

    function onTouchEnd(event) {
      const start = touchStart.current
      touchStart.current = null
      const touch = event.changedTouches?.[0]
      if (!compact || !start || !touch) return
      const dx = touch.clientX - start.x
      const dy = touch.clientY - start.y
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.25) moveMobileLane(dx < 0 ? 1 : -1)
    }

    function focusLane(laneId) {
      setMobileLane(laneId)
      const lane = rootRef.current?.querySelector?.(`#bpw-lane-${laneId}`)
      lane?.scrollIntoView?.({ block: 'nearest', inline: 'start', behavior: 'smooth' })
    }

    function renderCard(row, lane) {
      const statusText = pendingLabel(row.pendingInteraction) || lane.label
      const actionLabel = row.archived ? '恢复' : row.running ? '停止' : '归档'
      const diff = branchDiff[row.sessionId]
      return h('article', { className: 'bpw-card', key: row.sessionId, 'data-session-id': row.sessionId },
        h('div', { className: 'bpw-card-eyebrow' },
          h('span', { className: 'bpw-card-origin' }, row.origin === 'subagent' ? (row.projectionValues?.subagent?.label || '子 Agent') : 'DSH 会话'),
          h('span', { 'aria-hidden': 'true' }, '·'),
          h('time', { className: 'bpw-updated', dateTime: dateTimeValue(row.updatedAt) }, formatUpdatedAt(row.updatedAt))),
        h('div', { className: 'bpw-card-title-row' },
          h('button', { type: 'button', className: 'bpw-card-title-button', onClick: () => openDetails(row), 'aria-label': `查看会话详情：${row.title}` },
            h('span', { className: 'bpw-card-title' }, row.title)),
          h('span', { className: 'bpw-status', style: { '--bpw-lane-color': `var(--bpw-${lane.tone})` } }, statusText)),
        sessionModelLabel(row) ? h('div', { className: 'bpw-card-model', title: sessionModelLabel(row) }, sessionModelLabel(row)) : null,
        row.workspaces?.length ? h('div', { className: 'bpw-card-model' }, row.workspaces.map((workspace) => workspace.title).join(' · ')) : null,
        row.cwd ? h('div', { className: 'bpw-card-path', title: row.cwd }, row.cwd) : null,
        typeof safeRead(() => context.remote.forgePanel.branches, null) === 'function' ? h('div', { className: 'bpw-card-quick-actions' },
          h('button', { type: 'button', className: 'bpw-button', disabled: branchPreview[row.sessionId]?.state === 'loading', onClick: () => { void loadBranch(row) } },
            branchPreview[row.sessionId]?.state === 'loading' ? '正在读取分支…' : branchPreview[row.sessionId]?.state === 'error' ? '重新读取分支' : branchPreview[row.sessionId]?.state === 'ready' ? `分支 · ${branchPreview[row.sessionId].current || '未命名'}` : '查看 Git 分支')) : null,
        typeof safeRead(() => context.remote.forgePanel.localDiff, null) === 'function' ? h('div', { className: 'bpw-card-quick-actions' },
          h('button', { type: 'button', className: 'bpw-button', disabled: diff?.state === 'loading', onClick: () => { void loadBranchDiff(row) } }, diff?.state === 'loading' ? '正在读取变更…' : diff?.state === 'ready' ? '刷新分支变更' : diff?.state === 'error' ? '重新读取变更' : '查看分支变更')) : null,
        diff?.state === 'error' ? h('p', { className: 'bpw-branch-note', role: 'status' }, '无法读取分支变更，请检查会话权限或仓库状态。') : null,
        diff?.state === 'ready' ? h('section', { className: 'bpw-branch-summary', 'aria-label': '分支变更' },
          h('div', { className: 'bpw-branch-heading' }, h('strong', null, `变更文件 ${diff.files.length}`), h('span', null, diff.base ? `比较 ${diff.base}` : '分支变更')),
          diff.files.length ? h('ul', { className: 'bpw-branch-files' }, ...diff.files.map((file, index) => h('li', { className: 'bpw-branch-file-details', key: `${file.path}-${index}` },
            h('details', null,
              h('summary', { className: 'bpw-branch-file' }, h('span', { title: file.previousPath ? `${file.previousPath} → ${file.path}` : file.path }, file.path),
                h('span', null, file.binary ? '二进制文件' : file.oversized ? '文件过大' : `+${file.additions ?? 0} −${file.deletions ?? 0}`)),
              file.binary || file.oversized ? h('p', { className: 'bpw-branch-note' }, file.binary ? '二进制文件不显示文本变更。' : '文件过大，无法显示文本变更。') :
                file.hunks?.length ? h('pre', { className: 'bpw-diff-lines' }, file.hunks.flatMap((hunk) => [`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`, ...(hunk.lines ?? [])]).join('\n')) :
                  h('p', { className: 'bpw-branch-note' }, '没有文本变更。'))))) : h('p', { className: 'bpw-branch-note' }, '没有变更文件'),
          diff.omitted ? h('p', { className: 'bpw-branch-note' }, `另有 ${diff.omitted} 个未跟踪文件未显示`) : null) : null,
        row.searchSnippet ? h('p', { className: 'bpw-parent' }, `匹配内容 · ${row.searchSnippet}`) : null,
        row.parentSessionId ? h('p', { className: 'bpw-parent' }, `父会话 · ${row.parentSessionId}`) : null,
        childCounts[row.sessionId] ? h('p', { className: 'bpw-parent' }, `子会话 · ${childCounts[row.sessionId]}`) : null,
      h('div', { className: 'bpw-card-footer' },
        h('time', { className: 'bpw-updated', dateTime: dateTimeValue(row.updatedAt) }, `最近活动 · ${formatUpdatedAt(row.updatedAt)}`),
        h('div', { className: 'bpw-actions' },
          h('button', { type: 'button', className: 'bpw-button bpw-button-primary', onClick: () => { void openConversation(row) } }, row.archived ? '恢复并打开' : row.pendingInteraction ? '处理会话' : '打开会话'),
          h('button', { type: 'button', className: `bpw-button${row.running ? ' bpw-button-danger' : ''}`, onClick: () => requestRowAction(row) }, actionLabel),
          row.running ? h('button', { type: 'button', className: 'bpw-button', onClick: () => { void archiveSession(row) } }, '归档') : null)))
    }

    function renderLane(lane) {
      const rows = visibleRows.filter((row) => row.lane === lane.id)
      const emptyCopy = {
        needs_input: ['没有等待你处理的任务', '需要授权或回答的问题会显示在这里'],
        running: ['当前没有运行中的任务', '在任意工作区启动任务后会显示在这里'],
        review: ['暂时没有待查看的任务', '完成或失败的会话会显示在这里'],
        done: ['此时间范围内没有已完成任务', '切换时间范围可查看更早的任务'],
        archived: ['暂无已归档任务', '归档的会话会显示在这里'],
      }[lane.id]
      const width = laneWidths[lane.id]
      return h('section', { className: 'bpw-lane', key: lane.id, id: `bpw-lane-${lane.id}`, 'aria-labelledby': `bpw-lane-title-${lane.id}`, 'data-wide': width >= 500 ? 'true' : undefined, style: !compact && width ? { flexBasis: `${width}px` } : undefined },
        h('div', { className: 'bpw-lane-head' },
          h('h2', { id: `bpw-lane-title-${lane.id}`, className: 'bpw-lane-title' },
            h('span', { className: 'bpw-lane-mark', 'data-tone': lane.tone, style: { '--bpw-lane-color': `var(--bpw-${lane.tone})` }, 'aria-hidden': 'true' }, icon(lane.id)),
            lane.label),
          h('span', { className: 'bpw-lane-count', 'aria-label': `${rows.length} 个任务` }, String(rows.length))),
        rows.length === 0 ? h('div', { className: 'bpw-lane-empty', style: { '--bpw-lane-color': `var(--bpw-${lane.tone})` } },
          h('span', { className: 'bpw-lane-empty-mark', 'aria-hidden': 'true' }, icon(lane.id)),
          h('strong', null, query || agentFilter.length || directoryFilter.length || sessionKindFilter !== 'all' ? '没有匹配的任务' : emptyCopy[0]),
          h('span', null, query || agentFilter.length || directoryFilter.length || sessionKindFilter !== 'all' ? '调整搜索条件或筛选选项' : emptyCopy[1])) :
          h('div', { className: 'bpw-cards' }, ...rows.map((row) => renderCard(row, lane))),
        !compact ? h('div', { className: 'bpw-lane-resize', role: 'separator', tabIndex: 0, 'aria-label': `调整${lane.label}栏目宽度`, 'aria-orientation': 'vertical', 'aria-valuemin': 240, 'aria-valuemax': 800, 'aria-valuenow': Math.round(width ?? 280),
          onPointerDown: (event) => { const box = event.currentTarget.parentElement.getBoundingClientRect(); resizeRef.current = { lane: lane.id, x: event.clientX, width: box.width }; event.currentTarget.setPointerCapture(event.pointerId); event.preventDefault() },
          onPointerMove: (event) => { const start = resizeRef.current; if (start?.lane === lane.id) setLaneWidths((prev) => ({ ...prev, [lane.id]: Math.round(Math.max(240, Math.min(800, start.width + event.clientX - start.x))) })) },
          onPointerUp: () => { resizeRef.current = null },
          onPointerCancel: () => { resizeRef.current = null },
          onKeyDown: (event) => { if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return; event.preventDefault(); const current = event.currentTarget.parentElement.getBoundingClientRect().width; setLaneWidths((prev) => ({ ...prev, [lane.id]: Math.round(Math.max(240, Math.min(800, current + (event.key === 'ArrowRight' ? 20 : -20))) ) })) },
        }) : null)
    }

    function renderSidebar() {
      const statusButtons = LANES.slice(0, 4).map((lane) => h('button', {
        type: 'button',
        className: 'bpw-side-count',
        key: lane.id,
        onClick: () => focusLane(lane.id),
        'aria-label': `查看${lane.label}任务，共 ${counts[lane.id] ?? 0} 个`,
      },
      h('span', { className: 'bpw-lane-mark', 'data-tone': lane.tone, style: { '--bpw-lane-color': `var(--bpw-${lane.tone})` }, 'aria-hidden': 'true' }, icon(lane.id)),
      h('strong', null, String(counts[lane.id] ?? 0)),
      h('span', null, lane.label)))
      const recentItems = visibleRows.slice(0, 6).map((row) => h('button', {
        type: 'button', className: 'bpw-recent', key: row.sessionId, onClick: () => openDetails(row),
      },
      h('span', { className: 'bpw-recent-title' }, row.title),
      h('span', { className: 'bpw-recent-meta' }, `${laneLabel(row.lane)} · ${formatUpdatedAt(row.updatedAt)}`)))
      const agentCounts = new Map()
      const directoryCounts = new Map()
      let mainSessionCount = 0
      let subagentCount = 0
      for (const row of allRows) {
        const agent = sessionAgentLabel(row)
        agentCounts.set(agent, (agentCounts.get(agent) ?? 0) + 1)
        for (const workspace of row.workspaces ?? []) directoryCounts.set(workspace.id, (directoryCounts.get(workspace.id) ?? 0) + 1)
        if (row.parentSessionId) subagentCount += 1
        else mainSessionCount += 1
      }
      for (const name of agentFilter) if (!agentCounts.has(name)) agentCounts.set(name, 0)
      for (const path of directoryFilter) if (!directoryCounts.has(path)) directoryCounts.set(path, 0)
      const agentItems = [...agentCounts].filter(([name]) => name.toLocaleLowerCase().includes(agentSearch.trim().toLocaleLowerCase())).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN')).map(([name, count]) => h('button', {
        type: 'button', className: 'bpw-side-option', key: name, 'aria-pressed': agentFilter.includes(name),
        onClick: () => setAgentFilter((selected) => selected.includes(name) ? selected.filter((item) => item !== name) : [...selected, name]),
      }, h('span', null, name), h('span', null, String(count))))
      const directoryLabels = new Map(directoryOptions)
      const directoryItems = [...directoryCounts].filter(([id]) => (directoryLabels.get(id) ?? id).toLocaleLowerCase().includes(directorySearch.trim().toLocaleLowerCase())).sort((a, b) => b[1] - a[1] || (directoryLabels.get(a[0]) ?? a[0]).localeCompare(directoryLabels.get(b[0]) ?? b[0], 'zh-CN')).map(([id, count]) => h('button', {
        type: 'button', className: 'bpw-side-option', key: id, title: directoryLabels.get(id) ?? id, 'aria-pressed': directoryFilter.includes(id),
        onClick: () => setDirectoryFilter((selected) => selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id]),
      }, h('span', null, directoryLabels.get(id) ?? id), h('span', null, String(count))))
      return h('aside', { className: 'bpw-sidebar', id: 'bpw-sidebar', 'data-closing': sidebarOpen ? undefined : 'true', 'aria-hidden': sidebarOpen ? undefined : true, inert: sidebarOpen ? undefined : true, 'aria-label': '任务概览与最近会话' },
        h('div', { className: 'bpw-sidebar-head' },
          h('strong', null, `${total} 个任务`),
          h('div', { className: 'bpw-side-counts' }, ...statusButtons)),
        h('section', { className: 'bpw-side-section' },
          h('h2', null, 'Agent'),
          h('input', { className: 'bpw-side-search', name: 'agent-search', placeholder: '搜索 Agent', 'aria-label': '搜索 Agent 筛选选项', value: agentSearch, onChange: (event) => setAgentSearch(event.target.value) }),
          h('div', { className: 'bpw-side-options' }, ...agentItems)),
        h('section', { className: 'bpw-side-section' },
          h('h2', null, '会话类型'),
          h('div', { className: 'bpw-side-options' },
            h('button', { type: 'button', className: 'bpw-side-option', 'aria-pressed': sessionKindFilter === 'main', onClick: () => setSessionKindFilter(sessionKindFilter === 'main' ? 'all' : 'main') }, h('span', null, '主会话'), h('span', null, String(mainSessionCount))),
            h('button', { type: 'button', className: 'bpw-side-option', 'aria-pressed': sessionKindFilter === 'subagent', onClick: () => setSessionKindFilter(sessionKindFilter === 'subagent' ? 'all' : 'subagent') }, h('span', null, '子会话'), h('span', null, String(subagentCount))))),
        directoryCounts.size ? h('section', { className: 'bpw-side-section' },
          h('h2', null, '工作区'), h('input', { className: 'bpw-side-search', name: 'directory-search', placeholder: '搜索工作区', 'aria-label': '搜索工作区筛选选项', value: directorySearch, onChange: (event) => setDirectorySearch(event.target.value) }), h('div', { className: 'bpw-side-options' }, ...directoryItems)) : null,
        h('section', { className: 'bpw-side-section' },
          h('h2', null, '最近活动'),
          visibleRows.length ? h('div', { className: 'bpw-recent-list' }, ...recentItems) : h('div', { className: 'bpw-empty' }, '暂无会话活动'))
      )
    }

    function renderSessionPanel() {
      if (!selectedSession) return null
      const statusText = pendingLabel(selectedSession.pendingInteraction) || laneLabel(selectedSession.lane)
      const body = showConversation
        ? (conversation ?? h('div', { className: 'bpw-empty' }, '当前没有可嵌入的会话视图。'))
        : h('div', { className: 'bpw-detail-scroll' },
          h('div', { className: 'bpw-detail-status' },
            h('strong', null, statusText),
            h('span', { className: 'bpw-updated' }, `最近活动 · ${formatUpdatedAt(selectedSession.updatedAt)}`)),
          selectedSession.pendingInteraction ? h('section', { className: 'bpw-detail-section' },
            h('h3', null, '待处理交互'),
            h('p', { className: 'bpw-detail-value' }, '打开会话后，可使用 DSH 原生界面处理审批、计划审阅或问题回答。')) : null,
          selectedSession.cwd ? h('section', { className: 'bpw-detail-section' },
            h('h3', null, '工作目录'), h('p', { className: 'bpw-detail-value bpw-location' }, selectedSession.cwd)) : null,
          h('section', { className: 'bpw-detail-section' },
            h('h3', null, '会话 ID'), h('p', { className: 'bpw-detail-value bpw-location' }, selectedSession.sessionId)),
          selectedSession.parentSessionId ? h('section', { className: 'bpw-detail-section' },
            h('h3', null, '父会话'), h('p', { className: 'bpw-detail-value bpw-location' }, selectedSession.parentSessionId)) : null,
          childCounts[selectedSession.sessionId] ? h('section', { className: 'bpw-detail-section' },
            h('h3', null, '子会话'), h('p', { className: 'bpw-detail-value' }, `${childCounts[selectedSession.sessionId]} 个直接子会话`)) : null,
          h('div', { className: 'bpw-detail-actions' },
            h('button', { type: 'button', className: 'bpw-button bpw-button-primary', onClick: () => { void openConversation(selectedSession) } }, selectedSession.archived ? '恢复并处理' : '打开并处理'),
            h('button', { type: 'button', className: 'bpw-button', onClick: () => requestRowAction(selectedSession) }, selectedSession.archived ? '恢复会话' : selectedSession.running ? '停止会话' : '归档会话'),
            selectedSession.running ? h('button', { type: 'button', className: 'bpw-button', onClick: () => { void archiveSession(selectedSession) } }, '停止并归档') : null))
      return h('div', { className: 'bpw-session-view', 'data-closing': sessionClosing ? 'true' : undefined, role: 'dialog', 'aria-modal': 'true', 'aria-label': selectedSession.title,
        onMouseDown: (event) => { if (event.target === event.currentTarget && !sessionClosing) closeDetails() } },
        h('section', { className: 'bpw-session-panel' },
          h('div', { className: 'bpw-session-head' },
            showConversation ? h('button', { type: 'button', className: 'bpw-button', onClick: () => setShowConversation(false) }, '返回详情') : h('span', null),
            h('strong', null, selectedSession.title),
            h('button', { type: 'button', className: 'bpw-button', onClick: closeDetails, 'aria-label': '关闭会话面板' }, '返回看板')),
          h('div', { className: 'bpw-session-body', 'data-view': showConversation ? 'conversation' : 'details' }, body)))
    }

    async function confirmAction() {
      const action = pendingAction
      if (!action || busySessionId) return
      const row = action.row
      setBusySessionId(row.sessionId)
      setNotice(null)
      try {
        if (action.kind === 'stop') {
          const sessions = context?.sessions
          if (typeof sessions?.using !== 'function') throw new Error('此 DSH 版本没有提供会话控制功能。')
          await sessions.using(row.sessionId, { source: PACKAGE_ID }, async (reference) => {
            const result = await reference.binding.session.cancel()
            if (result?.ok === false) {
              const detail = result.error?.message ?? result.error?.code
              throw new Error(detail || 'DSH 拒绝了停止请求。')
            }
          })
          setNotice({ tone: 'info', text: `已向「${row.title}」发送停止请求。` })
        } else {
          await workspaceSessionOperation(context, 'archiveSession', row.sessionId, { stopActivity: true })
          setNotice({ tone: 'info', text: `已停止并归档「${row.title}」。` })
        }
      } catch (error) {
        setNotice({ tone: 'error', text: error instanceof Error ? error.message : String(error) })
      } finally {
        setBusySessionId(null)
        setPendingAction(null)
      }
    }

    const total = visibleRows.length
    const isPending = listSnapshot?.phase === 'pending'
    const listFailed = listSnapshot?.phase === 'error'
    const searchStatus = !query.trim() ? null : searchSnapshot.status === 'loading'
      ? '正在搜索会话内容…'
      : searchSnapshot.status === 'error'
        ? '内容搜索暂不可用，仍可按标题、目录和会话 ID 搜索。'
        : searchSnapshot.status === 'ready' && searchSnapshot.items.length > 0
          ? `内容匹配 ${searchSnapshot.items.length} 个会话`
          : null
    const laneTabs = compact ? h('nav', { className: 'bpw-mobile-lanes', 'aria-label': '选择任务状态' },
      ...visibleLanes.map((lane) => h('button', {
        type: 'button',
        className: 'bpw-mobile-lane',
        key: lane.id,
        'aria-pressed': selectedMobileLane === lane.id,
        onClick: () => setMobileLane(lane.id),
      }, h('span', null, lane.label), h('strong', null, String(counts[lane.id] ?? 0))))) : null

    return h('main', { className: 'bpw-root', ref: rootRef },
      h('header', { className: 'bpw-toolbar', 'data-dsh-workbench-toolbar': '' },
        h('h1', { className: 'bpw-visually-hidden' }, '任务看板'),
        h('label', { className: 'bpw-search' },
          h('span', { className: 'bpw-search-icon', 'aria-hidden': 'true' }, icon('search')),
          h('input', {
            type: 'search',
            name: 'task-search',
            value: query,
            onChange: (event) => setQuery(event.target.value),
            placeholder: '搜索标题、路径或会话 ID',
            'aria-label': '搜索会话任务',
          })),
        h('div', { className: 'bpw-board-total', 'aria-live': 'polite' }, h('strong', null, String(total)), h('span', null, '个任务')),
        h('button', { type: 'button', className: 'bpw-sidebar-toggle', 'aria-expanded': sidebarOpen, 'aria-controls': sidebarOpen ? 'bpw-sidebar' : undefined, onClick: () => setSidebarOpen(!sidebarOpen) },
          h('span', { className: 'bpw-sidebar-toggle-icon', 'aria-hidden': 'true' }, icon('sidebar')),
          sidebarOpen ? '收起侧边栏' : '展开侧边栏')),
      h('div', { className: 'bpw-controls', role: 'group', 'aria-label': '看板筛选' },
        h('label', { className: 'bpw-control' }, 'Agent',
          h('select', { name: 'agent-filter', value: agentFilter.length > 1 ? '__multiple__' : agentFilter[0] ?? 'all', onChange: (event) => setAgentFilter(event.target.value === 'all' ? [] : [event.target.value]), 'aria-label': '按 Agent 筛选' },
            h('option', { value: 'all' }, '全部'), agentFilter.length > 1 ? h('option', { value: '__multiple__', disabled: true }, `已选 ${agentFilter.length} 项`) : null, ...agentOptions.map((agent) => h('option', { value: agent, key: agent }, agent)))),
        h('label', { className: 'bpw-control' }, '会话类型',
          h('select', { name: 'session-kind-filter', value: sessionKindFilter, onChange: (event) => setSessionKindFilter(event.target.value), 'aria-label': '按会话类型筛选' },
            h('option', { value: 'all' }, '全部'), h('option', { value: 'main' }, '主会话'), h('option', { value: 'subagent' }, '子会话'))),
        h('label', { className: 'bpw-control' }, '工作区',
          h('select', { name: 'workspace-filter', value: directoryFilter.length > 1 ? '__multiple__' : directoryFilter[0] ?? 'all', onChange: (event) => setDirectoryFilter(event.target.value === 'all' ? [] : [event.target.value]), 'aria-label': '按工作区筛选' },
            h('option', { value: 'all' }, '全部'), directoryFilter.length > 1 ? h('option', { value: '__multiple__', disabled: true }, `已选 ${directoryFilter.length} 项`) : null, ...directoryOptions.map(([id, title]) => h('option', { value: id, key: id }, title)))),
        h('div', { className: 'bpw-control', role: 'group', 'aria-label': '已完成任务时间范围' }, '范围',
          h('div', { className: 'bpw-segmented' },
            ...[['24h', '24h'], ['7d', '7d'], ['all', '∞']].map(([value, label]) => h('button', { type: 'button', key: value, 'aria-pressed': doneWindow === value, onClick: () => setDoneWindow(value), 'aria-label': value === 'all' ? '全部已完成任务' : value === '24h' ? '最近 24 小时' : '最近 7 天' }, label)))),
        h('button', { type: 'button', className: 'bpw-toggle', 'aria-pressed': showSubtasks, onClick: () => setShowSubtasks(!showSubtasks) }, showSubtasks ? '隐藏已完成子会话' : '显示子会话'),
        h('button', { type: 'button', className: 'bpw-toggle', 'aria-pressed': showArchived, onClick: () => setShowArchived(!showArchived) }, showArchived ? '隐藏已归档' : '显示已归档')),
      searchStatus ? h('div', { className: 'bpw-search-status', role: 'status', 'data-tone': searchSnapshot.status === 'error' ? 'error' : undefined }, searchStatus) : null,
      laneTabs,
      notice ? h('div', { className: 'bpw-notice', role: notice.tone === 'error' ? 'alert' : 'status', 'data-tone': notice.tone },
        h('span', null, notice.text),
        h('button', { type: 'button', onClick: () => setNotice(null), 'aria-label': '关闭提示' }, '×')) : null,
      h('div', { className: 'bpw-content' },
        h('section', { className: 'bpw-board-area', 'aria-label': '任务状态栏目' },
          isPending ? h('div', { className: 'bpw-load', role: 'status' }, '正在读取 DSH 会话…') :
            listFailed ? h('div', { className: 'bpw-load', role: 'alert' }, '无法读取 DSH 会话列表，请稍后重试。') :
            h('div', { className: 'bpw-board-scroll', ref: boardScrollRef, 'data-scroll-control': !compact && horizontalScroll.max > 0 ? 'true' : undefined, onTouchStart, onTouchEnd,
              onScroll: (event) => { const value = event.currentTarget.scrollLeft; setHorizontalScroll((previous) => ({ ...previous, value })) } },
              h('div', { className: 'bpw-board' }, ...renderedLanes.map(renderLane))),
          !compact && horizontalScroll.max > 0 ? h('div', { className: 'bpw-horizontal-scroll', ref: horizontalControlRef },
            h('input', { type: 'range', min: 0, max: horizontalScroll.max, value: Math.min(horizontalScroll.value, horizontalScroll.max), 'aria-label': '横向滚动任务栏目', onChange: (event) => {
              const value = Number(event.target.value)
              const scrollState = scrollControlRef.current
              if (scrollState.frame) cancelAnimationFrame(scrollState.frame)
              scrollState.frame = 0
              scrollState.target = value
              if (boardScrollRef.current) boardScrollRef.current.scrollLeft = value
              setHorizontalScroll((previous) => ({ ...previous, value }))
            } })) : null),
        compact || !sidebarMounted ? null : renderSidebar()),
      renderSessionPanel(),
      pendingAction ? h('div', { className: 'bpw-confirm-layer', role: 'presentation', onMouseDown: (event) => { if (event.target === event.currentTarget && !busySessionId) setPendingAction(null) } },
        h('section', { className: 'bpw-confirm', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'bpw-action-title', 'aria-describedby': 'bpw-action-description' },
          h('h2', { id: 'bpw-action-title' }, pendingAction.kind === 'stop' ? '停止正在运行的会话？' : '停止活动并归档会话？'),
          h('p', { id: 'bpw-action-description' }, pendingAction.kind === 'stop'
            ? `将向 DSH 发送停止请求：${pendingAction.row.title}。`
            : `会话「${pendingAction.row.title}」仍有活动任务。确认后，DSH 会停止这些活动并归档会话。`),
          h('div', { className: 'bpw-confirm-actions' },
            h('button', { type: 'button', className: 'bpw-button', onClick: () => setPendingAction(null), disabled: busySessionId !== null }, '取消'),
            h('button', { type: 'button', className: 'bpw-button bpw-button-primary', onClick: confirmAction, disabled: busySessionId !== null }, busySessionId ? '正在处理…' : '确认')))) : null)
  }

  class PanelBoundary extends React.Component {
    constructor(props) {
      super(props)
      this.state = { error: null }
    }

    static getDerivedStateFromError(error) {
      return { error }
    }

    componentDidCatch(error) {
      try {
        console.error('任务看板面板渲染失败', error)
      } catch {}
    }

    render() {
      if (!this.state.error) return this.props.children
      const detail = this.state.error?.stack ?? this.state.error?.message ?? String(this.state.error)
      return h('main', { className: 'bpw-root' },
        h('section', { className: 'bpw-notice', role: 'alert', 'data-tone': 'error' },
          h('span', null, `任务看板未能完成渲染。可以刷新工作台重试；以下为错误信息：${detail}`)),
        h('button', { type: 'button', className: 'bpw-button', onClick: () => this.setState({ error: null }) }, '重试'))
    }
  }

  function WorkbenchPanel(props) {
    return h(PanelBoundary, null, h(WorkbenchContent, props))
  }

  function SidebarIcon({ size }) {
    return h('span', {
      'aria-hidden': 'true',
      style: { display: 'grid', placeItems: 'center', width: '100%', height: '100%', fontSize: typeof size === 'number' ? size : 20, lineHeight: 1 },
    }, '▦')
  }

  return { WorkbenchPanel, SidebarIcon }
}

if (typeof window !== 'undefined' && window.__ModuleLoader__) {
  window.__ModuleLoader__.load({
    id: PACKAGE_ID,
    factory: (require) => {
      const React = require('react')
      function apply(ctx) {
        const { WorkbenchPanel, SidebarIcon } = createPanel(React)
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PACKAGE_ID }, () =>
          React.createElement('div', { id: 'bpw-page-root', style: { height: '100%', minHeight: 0, overflow: 'auto' } }, React.createElement(WorkbenchPanel, {
            service: {
              ctx,
              showSession: (sessionId) => {
                const uiWorkspace = safeRead(() => ctx.uiWorkspace, null)
                if (typeof uiWorkspace?.openSession === 'function') uiWorkspace.openSession(sessionId)
              },
            },
            conversation: null,
          })),
        ))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
          { name: 'sidebar.panellist', id: PACKAGE_ID, order: 45, label: () => '任务看板' },
          SidebarIcon,
        ))
      }
      return {
        apply,
        inject: ['slots', 'sessions', 'uiSession', 'workspaces', 'uiWorkspace', 'remote'],
        __test: { LANES, classifySession, projectSessions, attachWorkspaces, filterSessions, filterSessionScope, filterBoardSessions, laneCounts, sessionTitle, sessionModelLabel, sessionAgentLabel, createPanel, workspaceSessionOperation, activeArchiveRefusal },
      }
    },
  })
}
