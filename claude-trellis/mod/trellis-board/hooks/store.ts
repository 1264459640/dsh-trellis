import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { BoardPayload, TypeFilter } from '../types'
import { resolveBoard } from './board-client'

export const PANE = 'trellis-board'

// Change the shape tag when the payload contract changes: a reload whose code
// names another tag declines what an earlier version stored.
export const board = atom(
  { plugin: 'trellis-board', key: 'board' } as const,
  null as BoardPayload | null,
  { shape: 'board-2' },
)
export const selectedSlug = atom(
  { plugin: 'trellis-board', key: 'selectedSlug' } as const,
  null as string | null,
  { shape: 'selectedSlug-1' },
)
export const query = atom(
  { plugin: 'trellis-board', key: 'query' } as const,
  '',
  { shape: 'query-1' },
)
export const typeFilter = atom(
  { plugin: 'trellis-board', key: 'typeFilter' } as const,
  'all' as TypeFilter,
  { shape: 'typeFilter-1' },
)
export const doneOpen = atom(
  { plugin: 'trellis-board', key: 'doneOpen' } as const,
  false,
  { shape: 'doneOpen-1' },
)
export const lastError = atom(
  { plugin: 'trellis-board', key: 'lastError' } as const,
  null as string | null,
  { shape: 'lastError-1' },
)
export const isRefreshing = atom(
  { plugin: 'trellis-board', key: 'isRefreshing' } as const,
  false,
  { shape: 'isRefreshing-1' },
)
export const serverName = atom(
  { plugin: 'trellis-board', key: 'serverName' } as const,
  null as string | null,
  { shape: 'serverName-1' },
)

/**
 * Atomic reads for the pane's render hook. The state library only accepts an
 * atom written in the file that calls it, so the atoms stay here and the pane
 * takes one snapshot per draw.
 */
export type PaneState = {
  board: BoardPayload | null
  selectedSlug: string | null
  query: string
  typeFilter: TypeFilter
  doneOpen: boolean
  lastError: string | null
  isRefreshing: boolean
  serverName: string | null
}

export async function readPaneState($: EngineInterface): Promise<PaneState> {
  return {
    board: await read($, board),
    selectedSlug: await read($, selectedSlug),
    query: await read($, query),
    typeFilter: await read($, typeFilter),
    doneOpen: await read($, doneOpen),
    lastError: await read($, lastError),
    isRefreshing: await read($, isRefreshing),
    serverName: await read($, serverName),
  }
}

export async function readServerName($: EngineInterface): Promise<string | null> {
  return read($, serverName)
}

/** The chip's snapshot: the whole board or nothing. */
export async function readBoardState($: EngineInterface): Promise<BoardPayload | null> {
  return read($, board)
}

export function selectTask($: EngineInterface, slug: string): Promise<string | null> {
  return update($, selectedSlug, () => slug)
}

export function setSearchText($: EngineInterface, text: string): Promise<string> {
  return update($, query, () => text)
}

export function setTypeFilter($: EngineInterface, value: TypeFilter): Promise<TypeFilter> {
  return update($, typeFilter, () => value)
}

export function toggleDoneGroup($: EngineInterface): Promise<boolean> {
  return update($, doneOpen, value => !value)
}

let inFlight: Promise<boolean> | null = null

/**
 * One refresh at a time: a timer tick and a manual press share the call. A
 * failed refresh keeps the last good board and surfaces the error instead.
 */
export function refreshBoard($: EngineInterface): Promise<boolean> {
  if (inFlight) return inFlight
  // Callers fire and forget (a hook must not wait on another dispatch's
  // refresh), so the promise never rejects: a store that is gone mid-refresh
  // must not surface as an unhandled rejection.
  inFlight = runRefresh($)
    .catch(() => false)
    .finally(() => {
      inFlight = null
    })
  return inFlight
}

async function runRefresh($: EngineInterface): Promise<boolean> {
  await update($, isRefreshing, () => true)
  try {
    const resolved = await resolveBoard($)
    if (resolved.ok) {
      await update($, serverName, () => resolved.server)
      await update($, board, () => resolved.board)
      await update($, lastError, () => null)
      return true
    }
    await update($, lastError, () => resolved.error)
    $.ui.log(`trellis-board: ${resolved.error}`)
    return false
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await update($, lastError, () => message)
    $.ui.log(`trellis-board: ${message}`)
    return false
  } finally {
    await update($, isRefreshing, () => false)
  }
}

/** Open the board pane and bring its data up to date. */
export async function openBoard($: EngineInterface): Promise<boolean> {
  const opened = await $.ui.open({
    id: PANE,
    title: 'Trellis 看板',
    focus: true,
    columns: 60,
  })
  await refreshBoard($)
  return opened.isPlaced
}
