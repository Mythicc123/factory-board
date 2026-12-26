// Pure logic for the "now" line: which chat a job is, and what that chat is doing. No `$` here.
// A chat's records hold commands, paths, prompts and keys. Only what is returned from here is kept:
// a Bash or helper call's own description, a plan step's name, a count and fixed phrases.
import { clean, isObject, text } from './board'
import type { Job } from './board'

/** The record the app keeps for a running chat. */
export type Session = {
  sessionId: string
  hostSessionId: string
  entrypoint: string
  name: string
  cwd: string
  status: string
}

/** What one transcript's end says. */
export type Tail = {
  /** `at`: when it began, in milliseconds; NaN when the line does not say. */
  step: { description: string; phrase: string; isRunning: boolean; at: number } | null
  count: { n: number; m: number } | null
  /** The names on the task list, when it has been seen. */
  plan: string[]
}

const string = (v: unknown): string => (typeof v === 'string' ? v : '')

function parse(source: string): Record<string, unknown> | null {
  try {
    const raw: unknown = JSON.parse(source)
    return isObject(raw) ? raw : null
  } catch {
    return null
  }
}

export function parseSession(source: string): Session | null {
  const raw = parse(source)
  if (!raw) return null
  return {
    // It goes into a path, so nothing but an id's own characters.
    sessionId: /^[0-9a-f-]{36}$/.test(string(raw.sessionId)) ? string(raw.sessionId) : '',
    hostSessionId: string(raw.hostSessionId),
    entrypoint: string(raw.entrypoint),
    name: clean(string(raw.name)),
    cwd: string(raw.cwd),
    status: string(raw.status),
  }
}

/** The chat a job belongs to, or `null` when there is none or it is unsure. */
export function findSession(job: Job, sessions: readonly Session[]): Session | null {
  const { ref, title } = job
  const found = sessions.filter(s =>
    !ref ? s.name.toLowerCase() === title.toLowerCase()
    : ref.id.startsWith('local_') ? s.hostSessionId === ref.id
    : ref.id === '' && ref.name !== '' && s.entrypoint === 'cli' && s.name === ref.name)
  const busy = found.filter(s => s.status === 'busy')
  const [only] = busy
  return busy.length === 1 && only?.sessionId && only.cwd ? only : null
}

const PHRASES: Readonly<Record<string, string>> = {
  Bash: 'Running a command',
  Read: 'Reading a file',
  Edit: 'Editing a file',
  Write: 'Editing a file',
  NotebookEdit: 'Editing a file',
  Grep: 'Searching the files',
  Glob: 'Searching the files',
  WebSearch: 'Looking something up online',
  WebFetch: 'Looking something up online',
  Agent: 'Starting a helper',
  Task: 'Starting a helper',
  SendMessage: 'Messaging another chat',
  Skill: 'Loading a guide',
}
const phrase = (name: string): string =>
  Object.hasOwn(PHRASES, name) ? (PHRASES[name] as string)
  : /playwright|browser|chrome/i.test(name) ? 'Checking a page in the browser'
  : name.startsWith('mcp__') ? 'Using a connected app'
  : 'Working'

/** Calls whose description was written to be read. */
const DESCRIBED = new Set(['Bash', 'Agent', 'Task'])
/** Calls about the work, not the work. */
const BOOKKEEPING = /(update_plan|wrap_up|goal-band__progress)$|^ToolSearch$/

const resultText = (content: unknown): string =>
  Array.isArray(content) ? content.map(part => (isObject(part) ? string(part.text) : '')).join(' ') : string(content)

/**
 * The end of a transcript. `isWhole`: it starts at the file's start, so its first line is not a cut one.
 * `before`: what the last look found. Its step stands until a newer one is read, for it may be set far back.
 */
export function parseTail(source: string, isWhole: boolean, before?: Tail): Tail {
  const calls: { id: string; message: string; at: number; description: string; phrase: string }[] = []
  const answered = new Set<string>()
  const planCalls = new Set<string>()
  let count = before?.count ?? null
  let plan = before?.plan ?? []
  for (const line of source.split('\n').slice(isWhole ? 0 : 1)) {
    const raw = parse(line)
    // Other lines replay old calls.
    if (!raw || (raw.type !== 'assistant' && raw.type !== 'user')) continue
    const message = isObject(raw.message) ? raw.message : {}
    const { content } = message
    if (!Array.isArray(content)) continue
    for (const part of content as unknown[]) {
      if (!isObject(part)) continue
      if (part.type === 'tool_use') {
        const id = string(part.id)
        const name = string(part.name)
        const input = isObject(part.input) ? part.input : {}
        if (name.endsWith('update_plan')) {
          planCalls.add(id)
          if (Array.isArray(input.items)) {
            const items = (input.items as unknown[]).map(item => (isObject(item) ? item : {}))
            const at = items.findIndex(item => item.status === 'in_progress')
            plan = items.map(item => text(item.content, 90))
            count = at < 0 ? null : { n: at + 1, m: items.length }
          }
        } else if (name.endsWith('wrap_up')) {
          planCalls.clear()
          count = null
          plan = []
        } else if (!BOOKKEEPING.test(name)) {
          calls.push({
            id,
            message: string(message.id),
            at: Date.parse(string(raw.timestamp)),
            description: DESCRIBED.has(name) ? text(input.description, 90) : '',
            phrase: phrase(name),
          })
        }
      } else if (part.type === 'tool_result') {
        const id = string(part.tool_use_id)
        answered.add(id)
        // Only the plan tool's answer: any file read may hold the same words.
        const said = planCalls.has(id) ? /Plan updated: step (\d+) of (\d+) is in progress\./.exec(resultText(part.content)) : null
        if (said) count = { n: Number(said[1]), m: Number(said[2]) }
      }
    }
  }
  // Only the newest message's calls can still be running: an older one with no answer was cut short.
  const running = calls.findLast(c => !answered.has(c.id) && c.message === calls.at(-1)?.message)
  const last = running ?? calls.at(-1)
  return {
    step: last ? { description: last.description, phrase: last.phrase, isRunning: running !== undefined, at: last.at } : null,
    count,
    plan,
  }
}

/** A helper's task, from the record beside its transcript. */
export const parseTask = (source: string): string => text(parse(source)?.description, 90)

/**
 * The line. `helper` is given when its record was written after the chat's own.
 * A step begun before `since` is left out: a chat back from a break did not just do it.
 */
export function nowWords(main: Tail, helper: { tail: Tail; task: string } | null, since: number): string {
  const { step: last } = helper ? helper.tail : main
  const step = last && last.at < since ? null : last
  const { count, plan } = main
  // Only a list of the length counted is the list counted.
  const planName = count && plan.length === count.m ? plan[count.n - 1] : ''
  const front = step?.isRunning ? 'Now: ' : 'Just did: '
  const said =
    step?.description ? `${front}${step.description}`
    : helper?.task ? `Helper: ${helper.task}`
    : planName || (step ? `${front}${step.phrase}` : '')
  return text([count ? `Step ${count.n} of ${count.m}` : '', said].filter(Boolean).join(' · '), 90)
}
