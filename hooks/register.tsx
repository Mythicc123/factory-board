// The factory board: every job as a track, read from the goal files while the pane is open.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { FactoryBoardLife, FactoryBoardRow, FactoryBoardState, FactoryBoardStop, FactoryBoardView } from '../types'
import { BOARD, PANE, clock, parseJob, view } from './board'
import type { Job } from './board'
import { findSession, nowWords, parseSession, parseTail, parseTask } from './now'
import type { Session, Tail } from './now'

const POLL = 5000
/** Three reads missed: the header says the board has stopped. */
const STOPPED = 3 * POLL
const LIFE = 'life'
/** A chat's records older than this are not of now. */
const LIVE = 15 * 60_000
/** As much of a transcript's end as is read. */
const WINDOW = 512 * 1024
/** The same for the first look at a chat, whose step may be set far back: just under the most one read gives. */
const FIRST = 4 * 1024 * 1024 - 1024

const BG = BOARD.backgroundColor
const TEXT = '#fbf6ee'
const SOFT = '#bdb4a8'
const LINE = '#413c39'
const EDGE = '#867d73'

type Look = { word: string; color: string; glyph: string; mark: string }
const LOOKS: Record<FactoryBoardState | 'finished', Look> = {
  'your turn': {
    word: 'Your turn',
    color: '#e8d29a',
    glyph: '◆',
    mark: `<path fill="C" d="M8 0 16 8 8 16 0 8Z"/><path stroke="${BG}" stroke-width="1.8" d="M8 4.3v4.6m0 1.4v1.6"/>`,
  },
  stuck: {
    word: 'Stuck',
    color: '#f2b8a5',
    glyph: '■',
    mark: `<path fill="C" d="M5 1h6l4 4v6l-4 4H5l-4-4V5Z"/><path stroke="${BG}" stroke-width="2" d="M4 8h8"/>`,
  },
  moving: {
    word: 'Moving',
    color: '#a6bbdb',
    glyph: '»',
    mark: '<path d="m2 2 6 6-6 6m6-12 6 6-6 6" fill="none" stroke="C" stroke-width="2.6"/>',
  },
  waiting: {
    word: 'Waiting',
    color: '#dad6c2',
    glyph: '◔',
    mark: '<circle cx="8" cy="8" r="6.4" fill="none" stroke="C" stroke-width="1.6"/><path fill="none" stroke="C" stroke-width="1.6" d="M8 4v4l3 2"/>',
  },
  'no news': {
    word: 'No news',
    color: SOFT,
    glyph: '○',
    mark: '<circle cx="8" cy="8" r="6.4" fill="none" stroke="C" stroke-width="1.6"/>',
  },
  finished: {
    word: 'Finished',
    color: '#a8d39f',
    glyph: '✓',
    mark: '<path fill="none" stroke="C" stroke-width="2" d="m2 8 4 4 8-9"/>',
  },
}

const markSvg = (look: Look) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">${look.mark.replaceAll('"C"', `"${look.color}"`)}</svg>`

/** One stop on a track: a circle, or a diamond where you have to say yes. */
function stop({ kind, isGate }: FactoryBoardStop, color: string, isLively: boolean): string {
  const wide = 'stroke-width="1.5"'
  if (kind === 'here') {
    const core = isLively ? ' class="core"' : ''
    return isGate
      ? `<path d="M0 -10.5 10.5 0 0 10.5 -10.5 0Z" fill="${BG}" stroke="${color}" ${wide}/><path${core} d="M0 -7 7 0 0 7 -7 0Z" fill="${color}"/><circle r="2.3" fill="${BG}"/>`
      : `<circle r="9.5" fill="${BG}" stroke="${color}" ${wide}/><circle${core} r="6" fill="${color}"/><circle r="2.3" fill="${BG}"/>`
  }
  const paint = kind === 'done' ? `fill="${color}" stroke="${color}"` : `fill="${BG}" stroke="${EDGE}"`
  return isGate ? `<path d="M0 -5.5 5.5 0 0 5.5 -5.5 0Z" ${paint} ${wide}/>` : `<circle r="4.5" ${paint} ${wide}/>`
}

const TRACK = 348
const HEAD_LENGTH = 9
const TAIL_LENGTH = 24

/**
 * The motion on a job that is being worked on: the current stop breathes, and a light runs from it to the next.
 * It loops with a rest and never fills the line, because nobody knows how far through a stage is. Without the
 * animation (less motion asked for) the light is not there and the stop is whole: the drawing of any other job.
 */
function motion(from: number, to: number, color: string) {
  const length = to - from
  const hasLight = length > 0
  const run = (name: string, dash: number) =>
    `.${name}{animation:${name} 2s cubic-bezier(.4,0,.6,1) infinite}` +
    `@keyframes ${name}{0%{opacity:1;stroke-dashoffset:${dash}}75%,to{opacity:1;stroke-dashoffset:${dash - length - TAIL_LENGTH}}}`
  const line = (name: string, dash: number, opacity: number, paint: string) =>
    `<line class="${name}" x1="${from}" x2="${to}" y1="12" y2="12" stroke="${paint}" stroke-opacity="${opacity}" stroke-width="3" stroke-dasharray="${dash} 999" opacity="0"/>`
  return {
    style:
      '<style>.core{animation:core 2s ease-in-out infinite}@keyframes core{50%{opacity:.35}}' +
      (hasLight ? run('tail', TAIL_LENGTH) + run('head', HEAD_LENGTH) : '') +
      '@media (prefers-reduced-motion:reduce){.core,.tail,.head{animation:none}}</style>' +
      // The moving track is drawn in a frame of its own, whose empty page could be white.
      `<path fill="${BG}" d="M0 0h${TRACK}v24H0Z"/>`,
    light: hasLight ? line('tail', TAIL_LENGTH, 0.7, color) + line('head', HEAD_LENGTH, 1, TEXT) : '',
  }
}

function trackSvg(stages: readonly FactoryBoardStop[], color: string, isLively: boolean): string {
  const step = TRACK / stages.length
  const x = (i: number) => (i + 0.5) * step
  const rails = stages
    .slice(1)
    .map(({ kind }, i) =>
      `<line x1="${x(i)}" x2="${x(i + 1)}" y1="12" y2="12" stroke="${kind === 'next' ? LINE : color}" stroke-width="2"/>`)
    .join('')
  const stops = stages.map((s, i) => `<g transform="translate(${x(i)} 12)">${stop(s, color, isLively)}</g>`).join('')
  const at = stages.findIndex(s => s.kind === 'here')
  // From the rim of one stop to the rim of the next.
  const { style, light } = isLively ? motion(x(at) + 10, at + 1 < stages.length ? x(at + 1) - 5 : 0, color) : { style: '', light: '' }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${TRACK}" height="24" viewBox="0 0 ${TRACK} 24">${style}${rails}${light}${stops}</svg>`
}

function trackWords(stages: readonly FactoryBoardStop[]): string {
  const at = stages.findIndex(s => s.kind === 'here')
  const next = stages[at + 1]
  return `Stage ${at + 1} of ${stages.length}: ${stages[at]?.name ?? 'none'}.${next ? ` Next: ${next.name}.` : ''}`
}

const HEAD = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="24" viewBox="0 0 28 24"><path d="M1 6h26M1 18h26" stroke="${EDGE}" stroke-width="2"/><path d="M9 1 14 6 9 11 4 6Z" fill="#e8d29a"/><circle cx="19" cy="18" r="4" fill="#a6bbdb"/></svg>`

const board = atom({ plugin: 'factory-board', key: 'board' } as const, null, { shape: 'board-2' })

// What each file held when last read. A hot reload empties it, and the next read fills it again.
const cache = new Map<string, { stamp: string; job: Job | null; fails: number }>()
let timer: Timer | null = null
let reading: Promise<void> | null = null
// The last good read. Not in the board's state: a new value each time would redraw the pane and restart its motion.
let readAt = 0
// Where the header's ticking part failed; there it shows the time of the last read instead.
const broken = new Set<string>()

const life = async ($: EngineInterface): Promise<FactoryBoardLife> => ({
  readAt,
  now: await $.clock.now(),
  at: readAt ? clock(readAt) : '',
  limit: STOPPED,
  colors: { lit: LOOKS.moving.color, dim: EDGE, words: SOFT, stopped: LOOKS.stuck.color },
})

async function publish($: EngineInterface, next: FactoryBoardView) {
  if (JSON.stringify(await read($, board)) !== JSON.stringify(next)) await update($, board, () => next)
}

// What was taken from each chat record, by path. Never the record itself.
const kept = new Map<string, { stamp: string; size: number; value: unknown }>()

type Stamp = { mtimeMs: number; size: number }

/** `make`'s answer for a file, made again only when the file has changed. */
async function held<T>(path: string, { mtimeMs, size }: Stamp, used: Set<string>, make: () => Promise<T>): Promise<T> {
  const stamp = `${mtimeMs}:${size}`
  used.add(path)
  const last = kept.get(path)
  if (last?.stamp === stamp) return last.value as T
  const value = await make()
  kept.set(path, { stamp, size, value })
  return value
}

function tailOf($: EngineInterface, path: string, file: Stamp, used: Set<string>, first: number): Promise<Tail> {
  const last = kept.get(path)
  // Remembered only when nothing between the two looks goes unread.
  const isNear = last !== undefined && file.size >= last.size && file.size - last.size < WINDOW
  const offset = Math.max(0, file.size - (isNear ? WINDOW : first))
  return held(path, file, used, async () =>
    parseTail(await $.fs.read(path, { offset, length: file.size - offset }), offset === 0, isNear ? (last.value as Tail) : undefined))
}

async function readSessions($: EngineInterface, home: string, used: Set<string>): Promise<Session[]> {
  const folder = `${home}/.claude/sessions`
  const sessions: Session[] = []
  for (const entry of await $.fs.list(folder)) {
    // Numbered records only: the folder also holds keys, which are never read.
    if (entry.kind !== 'file' || !/^\d+\.json$/.test(entry.name)) continue
    const path = `${folder}/${entry.name}`
    // One gone since the list is left out.
    const session = await held(path, entry, used, async () => parseSession(await $.fs.read(path))).catch(() => null)
    if (session) sessions.push(session)
  }
  return sessions
}

/** What a chat is doing, from its transcript and its helpers'; empty when nothing was written lately. */
async function nowOf($: EngineInterface, home: string, session: Session, now: number, used: Set<string>): Promise<string> {
  const project = `${home}/.claude/projects/${session.cwd.replace(/[^A-Za-z0-9]/g, '-')}`
  const path = `${project}/${session.sessionId}.jsonl`
  const main = await $.fs.stat(path)
  const folder = `${project}/${session.sessionId}/subagents`
  // Most chats have no helpers, and so no folder.
  const entries = await $.fs.list(folder).catch(() => [])
  const [helper] = entries
    .filter(e => e.kind === 'file' && e.name.startsWith('agent-') && e.name.endsWith('.jsonl'))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
  if (now - Math.max(main.mtimeMs, helper?.mtimeMs ?? 0) > LIVE) {
    // Still held, so an old record is not read again when it was only quiet.
    used.add(path)
    return ''
  }
  const tail = await tailOf($, path, main, used, FIRST)
  if (!helper || helper.mtimeMs <= main.mtimeMs) return nowWords(tail, null, now - LIVE)
  const helperPath = `${folder}/${helper.name}`
  const metaName = helper.name.replace(/jsonl$/, 'meta.json')
  const meta = entries.find(e => e.name === metaName)
  const metaPath = `${folder}/${metaName}`
  const task = meta ? await held(metaPath, meta, used, async () => parseTask(await $.fs.read(metaPath))) : ''
  return nowWords(tail, { tail: await tailOf($, helperPath, helper, used, WINDOW), task }, now - LIVE)
}

/** Gives each moving job's row its chat's line: one row to a chat, the most recently updated. */
async function addNow($: EngineInterface, next: FactoryBoardView, jobs: readonly [string, Job][], now: number) {
  const bySlug = new Map(jobs)
  const movers = next.projects
    .flatMap(p => p.rows)
    // Not by the job file's age: a chat can work for hours between two saves. The row still shows that age.
    .filter(row => row.state === 'moving')
    .map(row => ({ row, job: bySlug.get(row.slug)! }))
    .sort((a, b) => Math.min(b.job.updated, now) - Math.min(a.job.updated, now))
  if (!movers.length) return
  const home = `${await $.env.get('HOME')}`
  const used = new Set<string>()
  const sessions = await readSessions($, home, used)
  const taken = new Set<string>()
  for (const { row, job } of movers) {
    const session = findSession(job, sessions)
    if (!session || taken.has(session.sessionId)) continue
    taken.add(session.sessionId)
    // A record that is missing or cannot be read costs this job its line and nothing else.
    row.now = await nowOf($, home, session, now, used).catch(() => '')
  }
  for (const path of kept.keys()) if (!used.has(path)) kept.delete(path)
}

async function readJobs($: EngineInterface) {
  const folder = `${await $.env.get('HOME')}/.claude/work/goals`
  const entries = await $.fs.list(folder).catch(async () => ((await $.fs.exists(folder)) ? null : []))
  if (entries === null) {
    const last = (await read($, board)) ?? { projects: [], finished: 0, unread: 0, asOf: '', isLocked: false }
    // No "now" line is left standing: it would be an old step shown as live.
    const projects = last.projects.map(p => ({ ...p, rows: p.rows.map(row => ({ ...row, now: '' })) }))
    await publish($, { ...last, projects, isLocked: true })
    return
  }
  const names = new Set<string>()
  for (const { name, kind, mtimeMs, size } of entries) {
    if (kind !== 'file' || !name.includes('--') || !name.endsWith('.json')) continue
    const stamp = `${mtimeMs}:${size}`
    const held = cache.get(name)
    if (held?.stamp !== stamp) {
      const path = `${folder}/${name}`
      let source = ''
      try {
        source = await $.fs.read(path)
      } catch {
        if (!(await $.fs.exists(path))) continue
      }
      const job = parseJob(source)
      const fails = job ? 0 : (held?.fails ?? 0) + 1
      // The first failure keeps the last good copy and no stamp, so the next tick reads it again.
      cache.set(name, fails === 1 ? { stamp: '', job: held?.job ?? null, fails } : { stamp, job, fails })
    }
    names.add(name)
  }
  for (const name of cache.keys()) if (!names.has(name)) cache.delete(name)
  const jobs: [string, Job][] = []
  for (const [name, { job }] of cache) if (job) jobs.push([name.slice(0, -'.json'.length), job])
  const now = await $.clock.now()
  const next = view(jobs, cache.size - jobs.length, now)
  // The line is extra: whatever goes wrong with it, the jobs are still drawn.
  await addNow($, next, jobs, now).catch(() => undefined)
  await publish($, next)
  readAt = now
}

/** One read at a time, so an older one can never land after a newer one. */
function refresh($: EngineInterface) {
  reading ??= readJobs($)
    .catch(() => undefined)
    .finally(() => { reading = null })
  return reading
}

function stopPolling() {
  timer?.cancel()
  timer = null
}

const isOpen = async ($: EngineInterface) => (await $.ui.panes()).some(pane => pane.id === PANE)

/**
 * The pane is open and something draws this chat. `isInteractive` can't stand in for the second:
 * it is false in the desktop app, whose chats start through the SDK, as in a `claude -p` run.
 */
const isShowing = async ($: EngineInterface) => (await isOpen($)) && (await $.session.surfaces()).length > 0

async function tick($: EngineInterface) {
  // A pane whose drawing threw is dropped without telling this plugin's close hook.
  if (await isShowing($)) await refresh($)
  else stopPolling()
}

/** `hasJoined`: the app has just joined the chat, which its list of surfaces may not say yet. */
async function startPolling($: EngineInterface, hasJoined = false) {
  if (!(await (hasJoined ? isOpen($) : isShowing($)))) return
  timer ??= $.clock.every(POLL, () => void tick($))
  await refresh($)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'board', description: 'Show the factory board in the side pane' })
    // Still open after a hot reload.
    await startPolling($)
    return started
  })

  // The app joins a chat after it has started, and again each time it comes back.
  on('session.attach', async ($, e, next) => {
    const attached = await next(e)
    await startPolling($, true)
    return attached
  }).catch((_, e, next) => next(e))

  on('ui.open', { id: PANE }, async ($, e, next) => {
    const opened = await next(e)
    await startPolling($)
    return opened
  }).catch((_, e, next) => next(e))

  on('ui.close', { id: PANE }, async ($, e, next) => {
    const closed = await next(e)
    stopPolling()
    return closed
  }).catch((_, e, next) => next(e))

  // The header asks when the jobs were last read. The answer redraws that part alone.
  on('ui.message', { element: LIFE }, async $ => ({ props: await life($) })).catch((_, e, next) => next(e))

  // The engine draws the pane again after this.
  on('ui.fault', { element: LIFE }, (_, e, next) => {
    broken.add(e.surface)
    return next(e)
  }).catch((_, e, next) => next(e))

  on('command.run', { command: 'board' }, async $ => {
    const answer = await $.ui.open(BOARD)
    return { text: answer.isPlaced ? 'Factory board is in the side pane.' : `The app has not drawn it yet: ${answer.reason}` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const data = await read($, board)
    const projects = data?.projects ?? []
    const rows = projects.flatMap(p => p.rows)
    const { Box, Text, Button } = $.ui.resolve(e)
    // The terminal has no pictures: it gets the words, with a character for each mark.
    const Svg = e.surface === 'terminal' ? null : $.ui.resolve(e).Svg
    // Elsewhere a Client is in the table and draws an empty box.
    const ticking = (e.surface === 'terminal' || e.surface === 'desktop') && !broken.has(e.surface) ? $.ui.resolve(e) : null

    if (e.props.placement === 'widget') {
      const n = rows.filter(r => r.state === 'your turn').length
      return <Text color={TEXT}>{n === 1 ? '1 job needs you' : `${n} jobs need you`}</Text>
    }

    const flag = (state: FactoryBoardState | 'finished', word = LOOKS[state].word, color = LOOKS[state].color) => (
      <Box alignItems="center" gap="xs" flexShrink={0}>
        {Svg ? (
          <Svg source={markSvg({ ...LOOKS[state], color })} alt={`${LOOKS[state].word} mark`} width={12} height={12} />
        ) : (
          <Text color={color}>{LOOKS[state].glyph}</Text>
        )}
        <Text size="caption" weight="semibold" color={color}>{word}</Text>
      </Box>
    )

    // Puts the request in the message box; the person sends it. Text already there is left alone.
    const ask = async (chat: string) => {
      const draft = await $.prompt.read()
      if (draft.text.trim()) {
        $.ui.toast('Your message box has text in it. Send or clear it, then press again.')
        return
      }
      const { isFilled } = await $.prompt.fill({ text: `Open the chat "${chat}" beside this one.` })
      if (!isFilled) $.ui.toast(`Could not fill the message box. Open "${chat}" from the sidebar.`)
    }

    // The app's own button: 91 x 28 in the app.
    const button = (slug: string, chat: string) => (
      <Box flexShrink={0}>
        <Button key={`open-${slug}`} label="Open chat" variant="secondary" dimColor onPress={() => ask(chat)} />
      </Box>
    )

    const row = (job: FactoryBoardRow) => {
      const { color } = LOOKS[job.state]
      const isQuiet = job.state === 'no news'
      const isCalm = isQuiet || job.state === 'moving' || job.state === 'waiting'
      // Motion means work is going on now, so a job with an age line stands still.
      const isLively = job.state === 'moving' && !job.last
      const at = job.stages.findIndex(s => s.kind === 'here')
      const after = job.stages[at + 1]
      return (
        <Box flexDirection="column">
          <Box justifyContent="space-between" alignItems="center" gap="sm">
            <Text weight="semibold" color={isQuiet ? SOFT : TEXT} wrap="truncate-end">{job.job}</Text>
            {flag(job.state)}
          </Box>
          {job.text || job.chat ? (
            <Box justifyContent="space-between" alignItems="center" gap="sm">
              <Text size={isCalm ? 'caption' : 'body'} weight={isCalm ? 'regular' : 'semibold'} color={isQuiet ? SOFT : isCalm ? TEXT : color}>
                {job.text}
              </Text>
              {job.chat ? button(job.slug, job.chat) : null}
            </Box>
          ) : null}
          {job.now ? <Text size="caption" color={SOFT} wrap="truncate-end">{job.now}</Text> : null}
          {job.due || job.also ? (
            <Box justifyContent="space-between" alignItems="center" gap="sm">
              <Text size="caption" color={LOOKS.waiting.color}>{job.due}</Text>
              {job.also ? flag('moving', job.also) : null}
            </Box>
          ) : null}
          {job.last ? <Text size="caption" color={isQuiet ? SOFT : LOOKS.waiting.color}>{job.last}</Text> : null}
          {Svg && isLively ? <Svg source={trackSvg(job.stages, color, true)} alt={trackWords(job.stages)} isInteractive /> : null}
          {Svg && !isLively ? <Svg source={trackSvg(job.stages, color, false)} alt={trackWords(job.stages)} /> : null}
          <Box justifyContent="space-between" gap="sm">
            <Text size="caption" weight="semibold" color={color}>{job.stages[at]?.name ?? ''}</Text>
            {after ? <Text size="caption" color={SOFT}>→ Next · {after.name}</Text> : null}
          </Box>
        </Box>
      )
    }

    const rule = () => <Box height={0.06} backgroundColor={LINE} />
    const note = (words: string) => <Text size="caption" color={SOFT}>{words}</Text>
    const isEmpty = data !== null && !data.isLocked && rows.length === 0 && data.finished === 0 && data.unread === 0

    const checked =
      !data?.asOf ? null
      : ticking ? <ticking.Client key={LIFE} module="./life.tsx" props={await life($)} />
      : note(`As of ${data.asOf}`)

    return (
      <Box flexDirection="column" gap="sm" backgroundColor={BG} paddingX="sm" paddingY="sm">
        <Box justifyContent="space-between" alignItems="center" gap="sm">
          <Box alignItems="center" gap="xs">
            {Svg ? <Svg source={HEAD} alt="Factory board mark" width={28} height={24} /> : null}
            <Text size="heading" weight="semibold" color={TEXT}>Factory board</Text>
          </Box>
          {checked}
        </Box>
        {data?.isLocked ? note(data.asOf ? `The jobs can't be read. Last read at ${data.asOf}.` : "The jobs can't be read.") : null}
        {data?.unread ? note(`${data.unread} job ${data.unread === 1 ? 'file' : 'files'} can't be read`) : null}
        {isEmpty ? note('No jobs yet. A job shows here when a chat starts one.') : null}
        {projects.map(project => (
          <Box flexDirection="column" gap="xs">
            {rule()}
            <Text size="caption" color={SOFT} wrap="truncate-end">{project.name}</Text>
            {project.rows.map(row)}
          </Box>
        ))}
        {data?.finished ? rule() : null}
        {data?.finished ? flag('finished', `${data.finished} finished today`) : null}
      </Box>
    )
  })
}
