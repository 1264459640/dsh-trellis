/**
 * The path-free board payload the Trellis MCP server returns for
 * `trellis_task_list`. Field names mirror lib/board.js; optional values are
 * null rather than undefined, matching the MCP server's lossless-JSON output.
 */
export type TaskStep = {
  id: string
  title: string
  status: string
  verification?: string
  verify?: boolean
  verified?: boolean
  blockedReason?: string | null
  acceptance?: string[]
}

export type ActiveStep = {
  id: string | null
  title: string | null
  status: string | null
  index: number
  total: number
  blockedReason: string | null
}

export type BoardTask = {
  slug: string
  title: string
  status: string
  workType: string | null
  stage: string | null
  /** Optional single-parent pointer. On the wire always `string | null`, never `undefined`. */
  parentSlug?: string | null
  phase: string
  month: string | null
  archived: boolean
  artifacts: string[]
  totalSteps: number
  completedSteps: number
  hasBlocked: boolean
  blockedReason: string | null
  hasPendingVerification: boolean
  activeStep: ActiveStep | null
  steps: TaskStep[]
}

export type Track = {
  stages: string[]
  completed: string
}

export type BoardTracks = Record<string, Track>

export type BoardPayload = {
  currentTask: string | null
  tasks: BoardTask[]
  tracks: BoardTracks
}

export type TypeFilter = 'all' | 'feat' | 'issue' | 'refactor'

declare module 'claude-code' {
  interface PluginState {
    'trellis-board': {
      board: Shaped<BoardPayload | null>
      selectedSlug: Shaped<string | null>
      query: Shaped<string>
      typeFilter: Shaped<TypeFilter>
      doneOpen: Shaped<boolean>
      lastError: Shaped<string | null>
      isRefreshing: Shaped<boolean>
      serverName: Shaped<string | null>
    }
  }
}
