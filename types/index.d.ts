export type FactoryBoardState = 'your turn' | 'stuck' | 'moving' | 'waiting' | 'no news'
export type FactoryBoardStop = { name: string; kind: 'done' | 'here' | 'next'; isGate: boolean }
/** One open job as the pane draws it. An empty string draws nothing. */
export type FactoryBoardRow = {
  slug: string
  job: string
  state: FactoryBoardState
  /** The big line: the question, the reason, what it waits for or what it is doing. */
  text: string
  /** "By ..." or "Until ...". */
  due: string
  /** What the chat is doing while the job is your turn. */
  also: string
  /** "Last update 2 days ago", on a job 1 hour old or more. */
  last: string
  stages: FactoryBoardStop[]
  /** The name of a chat the desktop app can open. */
  chat: string
  /** What Claude is doing in the job's chat right now, on a row that moves. */
  now: string
}
export type FactoryBoardView = {
  projects: { name: string; rows: FactoryBoardRow[] }[]
  finished: number
  unread: number
  /** The time of the last good read; empty when there has been none. */
  asOf: string
  isLocked: boolean
}

/** What the header's "Checked 3 s ago" is told. Times are milliseconds. */
export type FactoryBoardLife = {
  readAt: number
  now: number
  /** The time of the last good read, in words; empty when there has been none since the add-on loaded. */
  at: string
  /** Older than this, the reads have stopped. */
  limit: number
  colors: { lit: string; dim: string; words: string; stopped: string }
}

declare module 'claude-code' {
  interface PluginState {
    'factory-board': { board: Shaped<FactoryBoardView | null> }
  }
}
