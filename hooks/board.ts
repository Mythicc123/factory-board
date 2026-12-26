// Pure logic for factory-board: parse, state, order, words. No `$` here.
import type { FactoryBoardRow, FactoryBoardState, FactoryBoardStop, FactoryBoardView } from '../types'

export const PANE = 'factory-board'
export const BOARD = { id: PANE, title: 'Factory board', backgroundColor: '#1d1b19' }

const HOUR = 3_600_000
/** An open job this old says when it was last updated. */
const SHOW_AGE = HOUR
/** A job this old that would be moving is "No news". */
const NO_NEWS = 3 * HOUR

/** A job file, read. Times are milliseconds, NaN when missing or not a date. */
export type Job = {
  project: string
  job: string
  doing: string
  stages: { name: string; done: boolean }[]
  isLive: boolean
  updated: number
  turn: string
  question: string
  by: string
  stuck: string
  waitingFor: string
  until: string
  gates: string[]
  chat: string
  /** The chat as the file names it, `null` when it names none; only for the "now" line. */
  ref: { id: string; name: string } | null
  /** "<project>: <job>", uncut: what a chat named after its job is called. */
  title: string
  closed: { at: number; why: 'done' | 'replaced' } | null
}

/** No emoji, wide or control characters, one space between words. */
export const clean = (s: string): string =>
  s
    .replace(/[\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60\u200d\ufe0f]/gu, '')
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim()

const cut = (s: string, max: number): string => {
  const chars = [...s]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : s
}

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const line = (v: unknown, max: number): string => (typeof v === 'string' ? cut(clean(v), max) : '')
/** Drawn text: one long word, a file path say, would push the button off the pane. */
export const text = (v: unknown, max: number): string =>
  typeof v === 'string' ? cut(clean(v).split(' ').map(word => cut(word, 24)).join(' '), max) : ''
const time = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) : NaN)

/** The job in a file's text, or `null` when it is not one. Never throws. */
export function parseJob(source: string): Job | null {
  let raw: unknown
  try {
    raw = JSON.parse(source)
  } catch {
    return null
  }
  if (!isObject(raw) || !Array.isArray(raw.stages) || raw.stages.length === 0) return null
  const project = typeof raw.project === 'string' ? clean(raw.project) : ''
  const job = text(raw.job, 60)
  if (!project || !job) return null
  const stages: Job['stages'] = []
  for (const s of raw.stages as unknown[]) {
    if (!isObject(s) || typeof s.name !== 'string' || typeof s.done !== 'boolean') return null
    stages.push({ name: s.name, done: s.done })
  }
  const chat = isObject(raw.chat) ? raw.chat : {}
  const word = (v: unknown) => (typeof v === 'string' ? clean(v) : '')
  const closed = isObject(raw.closed) ? raw.closed : {}
  const at = time(closed.at)
  const why = closed.why
  return {
    project,
    job,
    doing: text(raw.doing, 90),
    stages,
    isLive: raw.release === 'live',
    updated: time(raw.updatedAt),
    turn: typeof raw.turn === 'string' ? raw.turn : '',
    question: text(raw.question, 90),
    by: text(raw.by, 24),
    stuck: text(raw.stuck, 90),
    waitingFor: text(raw.waitingFor, 40),
    until: text(raw.until, 24),
    gates: Array.isArray(raw.gates) ? raw.gates.filter((g): g is string => typeof g === 'string') : [],
    chat: typeof chat.id === 'string' && chat.id.startsWith('local_') ? line(chat.name, 120) : '',
    ref: isObject(raw.chat) ? { id: word(chat.id), name: word(chat.name) } : null,
    title: `${project}: ${word(raw.job)}`,
    closed: !Number.isNaN(at) && (why === 'done' || why === 'replaced') ? { at, why } : null,
  }
}

/** Closed until a later write reopens it. */
const isClosed = (j: Job) => j.closed !== null && !(j.updated > j.closed.at)
const isFinished = (j: Job) => isClosed(j) || j.isLive || j.stages.every(s => s.done)

const NOUNS: Readonly<Record<string, string>> = {
  Built: 'Build', Planned: 'Plan', Tested: 'Test', Reviewed: 'Review', Released: 'Release', Designed: 'Design',
  Agreed: 'Agree', Merged: 'Merge', Shipped: 'Ship', Fixed: 'Fix', Checked: 'Check', Drafted: 'Draft',
}

function track(j: Job): FactoryBoardStop[] {
  const here = j.stages.findIndex(s => !s.done)
  return j.stages.map((s, i) => {
    const name = clean(s.name)
    return {
      name: cut(Object.hasOwn(NOUNS, name) ? (NOUNS[name] as string) : name, 24),
      kind: s.done ? 'done' : i === here ? 'here' : 'next',
      isGate: j.gates.includes(s.name),
    }
  })
}

/**
 * One project, however its chats spell it. Keys are lower case with a straight apostrophe.
 * The bakery is a made-up example. Any other project keeps the name its file gives.
 */
const SPELLINGS: Readonly<Record<string, string>> = {
  'nanas bakery': 'Nana’s Bakery website',
  "nana's bakery": 'Nana’s Bakery website',
  'nanas bakery site': 'Nana’s Bakery website',
  "nana's bakery site": 'Nana’s Bakery website',
  'nanas bakery website': 'Nana’s Bakery website',
  "nana's bakery website": 'Nana’s Bakery website',
  'nanas bakery stock list': 'Nana’s Bakery stock list',
  "nana's bakery stock list": 'Nana’s Bakery stock list',
}
const plain = (s: string) => s.toLowerCase().replaceAll('’', "'")

const state = (j: Job, isStale: boolean): FactoryBoardState =>
  j.question || j.turn === 'you' ? 'your turn'
  : j.stuck ? 'stuck'
  : j.waitingFor || j.turn === 'waiting' ? 'waiting'
  : isStale || Number.isNaN(j.updated) ? 'no news'
  : 'moving'

const RANK: Record<FactoryBoardState, number> = { 'your turn': 0, stuck: 1, moving: 2, waiting: 3, 'no news': 4 }

const after = (word: string, s: string) => (!s || s.toLowerCase().startsWith(`${word.toLowerCase()} `) ? s : `${word} ${s}`)

function ago(age: number): string {
  const hours = Math.floor(age / HOUR)
  const [n, unit] = hours < 24 ? [hours, 'hour'] : [Math.floor(hours / 24), 'day']
  return `Last update ${n} ${unit}${n === 1 ? '' : 's'} ago`
}

function row(slug: string, j: Job, now: number): FactoryBoardRow {
  const age = now - Math.min(j.updated, now)
  const s = state(j, age >= NO_NEWS)
  const doing = j.turn === 'codex' && j.doing ? `Codex: ${j.doing}` : j.doing
  return {
    slug,
    job: j.job,
    state: s,
    text:
      s === 'your turn' ? j.question
      : s === 'stuck' ? j.stuck
      : s === 'waiting' ? (j.waitingFor ? `Waiting for ${j.waitingFor}` : '')
      : doing,
    due: s === 'your turn' ? after('By', j.by) : s === 'stuck' || s === 'waiting' ? after('Until', j.until) : '',
    also: s === 'your turn' ? j.doing : '',
    last: age >= SHOW_AGE ? ago(age) : '',
    stages: track(j),
    chat: j.chat,
    now: '',
  }
}

/** "10:08 pm", in the Mac's local time. */
export function clock(ms: number): string {
  const d = new Date(ms)
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'am' : 'pm'}`
}

/** What the pane draws from the jobs read, by slug. */
export function view(jobs: readonly (readonly [slug: string, job: Job])[], unread: number, now: number): FactoryBoardView {
  const today = new Date(now).toDateString()
  const finished = jobs.filter(
    ([, j]) =>
      isFinished(j) &&
      !(isClosed(j) && j.closed?.why === 'replaced') &&
      new Date(Math.min(j.updated, now)).toDateString() === today,
  ).length
  const updated = (j: Job) => (Number.isNaN(j.updated) ? 0 : Math.min(j.updated, now))
  const open = jobs
    .filter(([, j]) => !isFinished(j))
    .map(([slug, j]) => ({ j, row: row(slug, j, now) }))
    .sort((a, b) => RANK[a.row.state] - RANK[b.row.state] || updated(b.j) - updated(a.j) || a.row.slug.localeCompare(b.row.slug))
  // The sort is over all jobs, so each project comes in where its most urgent one does.
  const projects = new Map<string, FactoryBoardView['projects'][number]>()
  for (const { j, row } of open) {
    const known = Object.hasOwn(SPELLINGS, plain(j.project)) ? SPELLINGS[plain(j.project)] : undefined
    const key = plain(known ?? j.project)
    const project = projects.get(key) ?? { name: cut(known ?? j.project, 40), rows: [] }
    project.rows.push(row)
    projects.set(key, project)
  }
  return { projects: [...projects.values()], finished, unread, asOf: clock(now), isLocked: false }
}
