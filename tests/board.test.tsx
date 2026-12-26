import { expect, mock, test } from 'claude-code/testing'

const HOME = '/home/m'
const DIR = `${HOME}/.claude/work/goals`
const NOW = new Date(2026, 11, 25, 22, 8).getTime()
const HOUR = 3_600_000
const EMPTY = 'No jobs yet. A job shows here when a chat starts one.'
const PANE = {
  plugin: 'factory-board',
  component: 'Pane',
  requestId: 'factory-board',
  surface: 'desktop',
  props: { title: 'Factory board', isFocused: false, bodyColumns: 50, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const
const SURFACES = ['desktop', 'terminal'] as const

const iso = (ago = 0) => new Date(NOW - ago).toISOString()
const job = (extra: Record<string, unknown> = {}) => ({
  project: 'Factory board',
  job: 'Live board',
  doing: 'Writing tests',
  stages: [{ name: 'Planned', weight: 1, done: true }, { name: 'Built', weight: 2, done: false }, { name: 'Reviewed', weight: 1, done: false }],
  release: null,
  ledger: '',
  startedAt: iso(HOUR),
  updatedAt: iso(),
  ...extra,
})
const chat = (name = 'Board home chat', id = 'local_abc') => ({ chat: { id, name } })

type File = { text: string; mtimeMs: number }

/** A fake disk, clock and app beneath the mod. */
function world(on: any, jobs: Record<string, unknown> = {}) {
  mock.env(on, { HOME })
  const clock = mock.clock(on, { now: NOW })
  const files = new Map<string, File>()
  let stamp = 0
  const w = {
    clock,
    files,
    hasFolder: true,
    isLocked: false,
    reads: [] as string[],
    paths: [] as string[],
    lists: 0,
    writes: 0,
    /** Asks for the open panes: one at each timer tick, and one at each start of the polling. */
    ticks: 0,
    open: new Set<string>(),
    /** Where the chat is drawn: nowhere in a `claude -p` run. */
    surfaces: ['desktop'] as string[],
    delay: 0,
    /** Listed, then not there to read. */
    gone: new Set<string>(),
    /** Every file outside the goals folder, by full path: chat records and transcripts. */
    others: new Map<string, File>(),
    otherReads: [] as { path: string; offset?: number; length?: number }[],
    /** The last board written to the session's state. */
    stored: '',
    set(path: string, body: unknown, mtimeMs = clock.now()) {
      const text = typeof body === 'string' ? body : JSON.stringify(body)
      w.others.set(path, { text, mtimeMs })
    },
    put(name: string, body: unknown, mtimeMs = ++stamp) {
      files.set(name, { text: typeof body === 'string' ? body : JSON.stringify(body), mtimeMs })
    },
  }
  for (const [name, body] of Object.entries(jobs)) w.put(name, body)
  on('fs.list', (_: unknown, e: { path: string }) => {
    w.paths.push(e.path)
    if (e.path !== DIR) {
      const found = new Map<string, unknown>()
      for (const [path, f] of w.others) {
        if (!path.startsWith(`${e.path}/`)) continue
        const [name = '', ...deeper] = path.slice(e.path.length + 1).split('/')
        found.set(name, deeper.length
          ? { name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false }
          : { name, kind: 'file', size: f.text.length, mtimeMs: f.mtimeMs, isLink: false })
      }
      return found.size ? { value: [...found.values()] } : { deny: 'no such folder' }
    }
    w.lists += 1
    if (!w.hasFolder || w.isLocked) return { deny: 'refused' }
    return { value: [...files].map(([name, f]) => ({ name, kind: 'file', size: f.text.length, mtimeMs: f.mtimeMs, isLink: false })) }
  })
  on('fs.exists', (_: unknown, e: { path: string }) => {
    w.paths.push(e.path)
    return { value: e.path === DIR ? w.hasFolder : files.has(e.path.slice(DIR.length + 1)) && !w.gone.has(e.path.slice(DIR.length + 1)) }
  })
  on('fs.stat', (_: unknown, e: { path: string }) => {
    w.paths.push(e.path)
    const f = w.others.get(e.path)
    return f ? { value: { kind: 'file', size: f.text.length, mtimeMs: f.mtimeMs, isLink: false } } : { deny: 'missing' }
  })
  on('fs.read', async (_: unknown, e: { path: string; offset?: number; length?: number }) => {
    w.paths.push(e.path)
    if (!e.path.startsWith(`${DIR}/`)) {
      w.otherReads.push({ path: e.path, offset: e.offset, length: e.length })
      const f = w.others.get(e.path)
      if (!f) return { deny: 'gone' }
      // The range is cut here, as the engine asks of a hook answering in its place. The fixtures are ASCII.
      const from = e.offset ?? 0
      return { value: f.text.slice(from, e.length === undefined ? undefined : from + e.length) }
    }
    w.reads.push(e.path.slice(DIR.length + 1))
    if (w.delay) await clock.sleep(w.delay)
    const file = files.get(e.path.slice(DIR.length + 1))
    return file && !w.gone.has(e.path.slice(DIR.length + 1)) ? { value: file.text } : { deny: 'gone' }
  })
  on('ui.open', (_: unknown, e: { id: string }) => {
    w.open.add(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_: unknown, e: { id: string }) => {
    w.open.delete(e.id)
    return { value: undefined }
  })
  on('ui.panes', () => {
    w.ticks += 1
    return { value: [...w.open].map(id => ({ id, title: 'Factory board', isPlaced: true, isFocused: false })) }
  })
  on('session.surfaces', () => ({ value: w.surfaces }))
  on('session.attach', (_: unknown, e: { clientId: string }) => ({ clientId: e.clientId }))
  on('command.register', () => ({ value: { command: 'board' } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('state.set', (_: unknown, e: unknown, next: (e: unknown) => unknown) => {
    w.writes += 1
    w.stored = JSON.stringify(e)
    return next(e)
  })
  return w
}

const board = ($: any) =>
  $.command.run({ command: 'board', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 100 } })

const textsOf = async (ui: any): Promise<string[]> => (await ui.findAll({ type: 'Text' })).map((t: any) => t.text)

/** The words the pane shows on one surface. */
async function words($: any, surface: 'desktop' | 'terminal' = 'desktop') {
  const ui = await $.ui.mount({ ...PANE, surface })
  const texts = await textsOf(ui)
  await ui.unmount()
  return texts
}

async function drawn($: any) {
  const ui = await $.ui.mount(PANE)
  const out = {
    texts: await textsOf(ui),
    buttons: await ui.findAll({ type: 'Button' }),
    svgs: (await ui.findAll({ type: 'Svg' })) as any[],
  }
  await ui.unmount()
  return out
}

// ---------------------------------------------------------------- files

test('a job is drawn on the desktop and in the terminal', async ($, on) => {
  world(on, { 'board--live.json': job() })
  expect((await board($)).text).toBe('Factory board is in the side pane.')
  for (const surface of SURFACES) {
    const texts = await words($, surface)
    for (const word of ['Factory board', 'Live board', 'Moving', 'Writing tests', 'Build', '→ Next · Review']) {
      expect(texts.some(t => t.includes(word))).toBe(true)
    }
  }
})

test('one bad file does not take the others with it, and is counted', async ($, on) => {
  const w = world(on, { 'a--1.json': job(), 'b--empty.json': '', 'c--object.json': '{}', 'd--half.json': '{"project":"X","jo' })
  await board($)
  for (const surface of SURFACES) {
    const texts = await words($, surface)
    expect(texts.includes('Live board')).toBe(true)
    expect(texts.includes("3 job files can't be read")).toBe(true)
  }
  expect(w.files.size).toBe(4)
})

test('a single bad file says so in the singular, with no blank board', async ($, on) => {
  world(on, { 'a--1.json': '' })
  await board($)
  const texts = await words($)
  expect(texts.includes("1 job file can't be read")).toBe(true)
  expect(texts.includes(EMPTY)).toBe(false)
})

test('a half-written file keeps the good copy once, then is counted, then comes back', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  await board($)
  w.put('a--1.json', '{"proj')
  await w.clock.advance(5000)
  expect((await words($)).includes('Live board')).toBe(true)
  expect((await words($)).some(t => t.includes("can't be read"))).toBe(false)
  await w.clock.advance(5000)
  expect((await words($)).includes('Live board')).toBe(false)
  expect((await words($)).includes("1 job file can't be read")).toBe(true)
  const reads = w.reads.length
  await w.clock.advance(5000)
  expect(w.reads.length).toBe(reads)
  w.put('a--1.json', job({ job: 'Mended' }))
  await w.clock.advance(5000)
  expect((await words($)).includes('Mended')).toBe(true)
  expect((await words($)).some(t => t.includes("can't be read"))).toBe(false)
})

test('only job files are read, and only inside the goals folder', async ($, on) => {
  const w = world(on, { 'a--1.json': job(), 'notes.json': job(), 'a--1.tmp': 'x' })
  await board($)
  expect(w.reads).toEqual(['a--1.json'])
  // The chats' records are looked for too, for the "now" line; with none there, nothing in that folder is read.
  const allowed = (p: string) => p === DIR || p.startsWith(`${DIR}/`) || p === `${HOME}/.claude/sessions`
  expect(w.paths.every(allowed)).toBe(true)
  expect(w.otherReads).toEqual([])
})

test('only changed files are read again, and nothing is written while nothing changes', async ($, on) => {
  const w = world(on, { 'a--1.json': job(), 'b--2.json': job({ job: 'Second' }) })
  await board($)
  const writes = w.writes
  await w.clock.advance(5000)
  expect(w.lists).toBe(2)
  expect(w.reads.length).toBe(2)
  expect(w.writes).toBe(writes)
  w.put('b--2.json', job({ job: 'Second again' }))
  await w.clock.advance(5000)
  expect(w.reads.slice(2)).toEqual(['b--2.json'])
  expect((await words($)).includes('Second again')).toBe(true)
  expect(w.writes).toBe(writes + 1)
})

test('a file gone between the list and the read is skipped quietly', async ($, on) => {
  const w = world(on, { 'a--1.json': job(), 'b--gone.json': job() })
  w.gone.add('b--gone.json')
  await board($)
  const texts = await words($)
  expect(texts.includes('Live board')).toBe(true)
  expect(texts.some(t => t.includes("can't be read"))).toBe(false)
})

test('no folder says there are no jobs yet', async ($, on) => {
  const w = world(on)
  w.hasFolder = false
  await board($)
  for (const surface of SURFACES) {
    const texts = await words($, surface)
    expect(texts.includes(EMPTY)).toBe(true)
    expect(texts.some(t => t.includes("can't be read"))).toBe(false)
  }
})

test('an empty folder says there are no jobs yet, with no finished row', async ($, on) => {
  world(on)
  await board($)
  const texts = await words($)
  expect(texts.includes(EMPTY)).toBe(true)
  expect(texts.some(t => t.includes('finished'))).toBe(false)
})

test('a folder that cannot be read says so, with the last time it could', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  await board($)
  w.isLocked = true
  await w.clock.advance(120_000)
  const texts = await words($)
  expect(texts.includes("The jobs can't be read. Last read at 10:08 pm.")).toBe(true)
  expect(texts.includes('Live board')).toBe(true)
  expect(texts.includes(EMPTY)).toBe(false)
})

test('a folder never read says only that the jobs cannot be read', async ($, on) => {
  const w = world(on)
  w.isLocked = true
  await board($)
  const texts = await words($)
  expect(texts.includes("The jobs can't be read.")).toBe(true)
  expect(texts.includes(EMPTY)).toBe(false)
})

test('a job file with none of the new fields is drawn as moving, with no button', async ($, on) => {
  world(on, { 'a--1.json': job() })
  await board($)
  const ui = await drawn($)
  expect(ui.texts.includes('Moving')).toBe(true)
  expect(ui.buttons.length).toBe(0)
  expect(ui.texts.some(t => t.includes('undefined'))).toBe(false)
})

test('bad new fields are ignored one by one', async ($, on) => {
  world(on, {
    'a--1.json': job({ turn: 'nobody', turnSince: 4, question: 7, by: {}, stuck: ['x'], waitingFor: '   ', until: null, gates: 'Built', chat: 'local_x', closed: { at: 'soon', why: 'done' } }),
  })
  await board($)
  const ui = await drawn($)
  expect(ui.texts.includes('Live board')).toBe(true)
  expect(ui.texts.includes('Moving')).toBe(true)
  expect(ui.buttons.length).toBe(0)
  expect(ui.texts.some(t => t.includes('undefined') || t.includes('object') || t.includes("can't"))).toBe(false)
})

test('no text at all draws no line', async ($, on) => {
  world(on, { 'a--1.json': job({ doing: undefined, turn: 'codex' }) })
  await board($)
  const texts = await words($)
  expect(texts.some(t => t === '' || t.includes('undefined') || t.startsWith('Codex'))).toBe(false)
})

test('the example job in the README is drawn', async ($, on) => {
  const stages = [{ name: 'Planned', done: true }, { name: 'Built', done: false }, { name: 'Live', done: false }]
  world(on, { 'website--new-menu.json': { project: 'Website', job: 'New menu page', doing: 'Adding the photos', stages, updatedAt: iso(0) } })
  await board($)
  const texts = await words($)
  for (const s of ['Website', 'New menu page', 'Adding the photos', 'Moving', 'Build', '→ Next · Live']) expect(texts.includes(s)).toBe(true)
})

// ---------------------------------------------------------------- states

test('the states and their words', async ($, on) => {
  world(on, {
    'a--turn.json': job({ project: 'A', job: 'Turn', question: 'Pick one', by: 'Tue 29 Dec', doing: 'Adding pictures', stuck: 'x' }),
    'b--stuck.json': job({ project: 'B', job: 'Stuck one', stuck: 'Codex hit its limit', until: 'Sun 27 Dec', waitingFor: 'x' }),
    'c--moving.json': job({ project: 'C', job: 'Moving one', turn: 'codex', doing: 'waiting on a stuck question' }),
    'd--wait.json': job({ project: 'D', job: 'Wait one', waitingFor: 'Sam', until: 'Until Sat' }),
    'e--old.json': job({ project: 'E', job: 'Old one', updatedAt: iso(50 * HOUR) }),
    'f--you.json': job({ project: 'F', job: 'Set turn', turn: 'you', doing: '' }),
    'g--waiting.json': job({ project: 'G', job: 'Waiting turn', turn: 'waiting' }),
  })
  await board($)
  for (const surface of SURFACES) {
    const texts = await words($, surface)
    const has = (s: string) => texts.some(t => t.includes(s))
    for (const s of ['Your turn', 'Stuck', 'Moving', 'Waiting', 'No news', 'Pick one', 'By Tue 29 Dec', 'Adding pictures', 'Codex hit its limit', 'Until Sun 27 Dec', 'Codex: waiting on a stuck question', 'Waiting for Sam', 'Until Sat', 'Last update 2 days ago']) {
      expect(has(s)).toBe(true)
    }
    expect(has('Until Until')).toBe(false)
    expect(texts.filter(t => t.includes('Your turn')).length).toBe(2)
    expect(texts.filter(t => t.includes('No news')).length).toBe(1)
  }
  const ui = await drawn($)
  const alts = ui.svgs.map(s => s.props.alt)
  for (const mark of ['Your turn mark', 'Stuck mark', 'Moving mark', 'Waiting mark', 'No news mark']) expect(alts.includes(mark)).toBe(true)
})

const MIN = 60_000

test('1 hour old shows its age, 59 minutes does not', async ($, on) => {
  world(on, {
    'a--fresh.json': job({ job: 'Fresh', updatedAt: iso(59 * MIN) }),
    'b--hour.json': job({ job: 'Hour', updatedAt: iso(HOUR) }),
  })
  await board($)
  const texts = await words($)
  expect(texts.filter(t => t === 'Moving').length).toBe(2)
  expect(texts.filter(t => t.startsWith('Last update'))).toEqual(['Last update 1 hour ago'])
})

test('3 hours old is no news, 2 h 59 is still moving', async ($, on) => {
  world(on, {
    'a--fresh.json': job({ job: 'Fresh', updatedAt: iso(3 * HOUR - MIN) }),
    'b--old.json': job({ job: 'Old', updatedAt: iso(3 * HOUR) }),
  })
  await board($)
  const ui = await drawn($)
  expect(ui.texts.filter(t => t === 'Moving').length).toBe(1)
  expect(ui.texts.filter(t => t === 'No news').length).toBe(1)
  expect(ui.texts.includes('Last update 2 hours ago')).toBe(true)
  expect(ui.texts.includes('Last update 3 hours ago')).toBe(true)
  const mark = ui.svgs.find(s => s.props.alt === 'No news mark')
  expect(mark?.props.source.includes('<circle')).toBe(true)
  expect(mark?.props.source.includes('fill="none"')).toBe(true)
})

test('your turn, stuck and waiting show their age from 1 hour and keep their state', async ($, on) => {
  const old = { updatedAt: iso(4 * HOUR) }
  world(on, { 'a--1.json': job({ ...old, question: 'Q' }), 'b--2.json': job({ ...old, stuck: 'S' }), 'c--3.json': job({ ...old, waitingFor: 'W' }) })
  await board($)
  const texts = await words($)
  expect(texts.filter(t => t === 'Last update 4 hours ago').length).toBe(3)
  expect(texts.includes('No news')).toBe(false)
})

test('no date is no news with no age line, and a future time counts as now', async ($, on) => {
  world(on, {
    'a--nodate.json': job({ job: 'No date', updatedAt: 'yesterday' }),
    'b--future.json': job({ job: 'Future', updatedAt: iso(-48 * HOUR) }),
  })
  await board($)
  const texts = await words($)
  expect(texts.filter(t => t === 'No news').length).toBe(1)
  expect(texts.filter(t => t === 'Moving').length).toBe(1)
  expect(texts.some(t => t.startsWith('Last update'))).toBe(false)
})

test('old your-turn, stuck and waiting jobs keep their state and show their age', async ($, on) => {
  const old = { updatedAt: iso(30 * HOUR) }
  world(on, { 'a--1.json': job({ ...old, question: 'Q' }), 'b--2.json': job({ ...old, stuck: 'S' }), 'c--3.json': job({ ...old, waitingFor: 'W' }) })
  await board($)
  const texts = await words($)
  expect(texts.filter(t => t === 'Last update 1 day ago').length).toBe(3)
  expect(texts.includes('No news')).toBe(false)
  for (const s of ['Your turn', 'Stuck', 'Waiting']) expect(texts.includes(s)).toBe(true)
})

// ---------------------------------------------------------------- finished

test('finished today counts done, live and closed, not replaced or older', async ($, on) => {
  const done = [{ name: 'Built', weight: 1, done: true }]
  const at = { at: iso(), why: 'done' }
  world(on, {
    'a--stages.json': job({ job: 'All done', stages: done }),
    'b--live.json': job({ job: 'Gone live', release: 'live' }),
    'c--closed.json': job({ job: 'Closed', closed: at }),
    'd--replaced.json': job({ job: 'Replaced', closed: { ...at, why: 'replaced' } }),
    'e--older.json': job({ job: 'Older', release: 'live', updatedAt: iso(48 * HOUR) }),
    'f--open.json': job({ job: 'Open one', chat: { id: 'local_1', name: 'n' } }),
  })
  await board($)
  for (const surface of SURFACES) {
    const texts = await words($, surface)
    expect(texts.some(t => t.includes('3 finished today'))).toBe(true)
    for (const s of ['All done', 'Gone live', 'Closed', 'Replaced', 'Older']) expect(texts.includes(s)).toBe(false)
  }
  expect((await drawn($)).buttons.length).toBe(1)
})

test('a later write reopens a closed job', async ($, on) => {
  const closed = { at: iso(HOUR), why: 'done' }
  const w = world(on, { 'a--1.json': job({ updatedAt: iso(2 * HOUR), closed }) })
  await board($)
  expect((await words($)).includes('Live board')).toBe(false)
  w.put('a--1.json', job({ closed }))
  await w.clock.advance(5000)
  expect((await words($)).includes('Live board')).toBe(true)
})

// ---------------------------------------------------------------- order, names, tracks

test('one project under three spellings is grouped once', async ($, on) => {
  world(on, {
    'a--1.json': job({ project: 'nanas bakery', job: 'One' }),
    'b--2.json': job({ project: "Nana's Bakery Website", job: 'Two' }),
    'c--3.json': job({ project: 'nana’s bakery site', job: 'Three' }),
    'd--4.json': job({ project: 'nanas bakery stock list', job: 'Four' }),
    'e--5.json': job({ project: 'Portfolio website', job: 'Five' }),
    'f--6.json': job({ project: 'Learning page', job: 'Six' }),
  })
  await board($)
  const texts = await words($)
  expect(texts.filter(t => t === 'Nana’s Bakery website').length).toBe(1)
  for (const s of ['Nana’s Bakery stock list', 'Portfolio website', 'Learning page']) expect(texts.includes(s)).toBe(true)
})

test('projects go by their most urgent job, then by newest update', async ($, on) => {
  world(on, {
    'a--1.json': job({ project: 'Quiet', job: 'q', updatedAt: iso(13 * HOUR) }),
    'b--2.json': job({ project: 'Waits', job: 'w', waitingFor: 'x' }),
    'c--3.json': job({ project: 'Older move', job: 'm2', updatedAt: iso(HOUR) }),
    'd--4.json': job({ project: 'Newer move', job: 'm1' }),
    'e--5.json': job({ project: 'Stuck', job: 's', stuck: 'x' }),
    'f--6.json': job({ project: 'Mine', job: 'mine-moving' }),
    'g--7.json': job({ project: 'Mine', job: 'mine-turn', question: 'x', updatedAt: iso(5 * HOUR) }),
  })
  await board($)
  const texts = await words($)
  const names = ['Mine', 'mine-turn', 'mine-moving', 'Stuck', 's', 'Newer move', 'Older move', 'Waits', 'Quiet']
  // "Stuck" is a state word too: the first of each is the project or job itself.
  const at = names.map(n => texts.indexOf(n))
  expect(at).toEqual([...at].sort((a, b) => a - b))
  expect(at.every(i => i >= 0)).toBe(true)
})

const stagesOf = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Step ${i + 1}`, weight: 1, done: i < n / 2 - 1 }))

test('a track of one stage and of twelve, gates as diamonds', async ($, on) => {
  world(on, {
    'a--one.json': job({ project: 'A', stages: [{ name: 'Your OK', weight: 1, done: false }], gates: ['Your OK'] }),
    'b--twelve.json': job({ project: 'B', stages: stagesOf(12) }),
  })
  await board($)
  const ui = await drawn($)
  const tracks = ui.svgs.filter(s => s.props.alt.startsWith('Stage '))
  expect(tracks.map(s => s.props.alt)).toEqual(['Stage 1 of 1: Your OK.', 'Stage 6 of 12: Step 6. Next: Step 7.'])
  expect(tracks[0]?.props.source.includes('M0 -10.5')).toBe(true)
  expect(tracks[1]?.props.source.match(/<g /g)?.length).toBe(12)
  expect(tracks[1]?.props.source.includes('M0 -')).toBe(false)
  expect(ui.texts.filter(t => t.startsWith('Step ')).length).toBe(1)
})

test('stage names become plain nouns only on an exact match', async ($, on) => {
  const stages = ['Built', 'Tested', 'Not Built yet'].map(name => ({ name, weight: 1, done: false }))
  world(on, { 'a--1.json': job({ stages }), 'b--2.json': job({ stages: [{ name: 'Not Built yet', weight: 1, done: false }] }) })
  await board($)
  const texts = await words($)
  expect(texts.includes('Build')).toBe(true)
  expect(texts.includes('→ Next · Test')).toBe(true)
  expect(texts.includes('Not Built yet')).toBe(true)
})

test('a job with no stages is not drawn and does not crash the board', async ($, on) => {
  world(on, { 'a--1.json': job(), 'b--none.json': job({ job: 'Stageless', stages: [] }) })
  await board($)
  for (const surface of SURFACES) {
    const texts = await words($, surface)
    expect(texts.includes('Live board')).toBe(true)
    expect(texts.includes('Stageless')).toBe(false)
    expect(texts.includes("1 job file can't be read")).toBe(true)
    expect(texts.some(t => t.includes('finished today'))).toBe(false)
  }
})

test('45 jobs are all drawn', async ($, on) => {
  const many = Object.fromEntries(
    Array.from({ length: 45 }, (_, i) => [`p--${i}.json`, job({ job: `Job number ${i}`, project: `Project ${i % 9}`, ...chat() })]),
  )
  world(on, many)
  await board($)
  for (const surface of SURFACES) {
    const texts = await words($, surface)
    expect(texts.filter(t => t.startsWith('Job number ')).length).toBe(45)
  }
  expect((await drawn($)).buttons.length).toBe(45)
})

test('very long names are cut, and the button does not shrink', async ($, on) => {
  const long = 'x'.repeat(300)
  world(on, { 'a--1.json': job({ project: long, job: long, doing: long, stages: [{ name: long, weight: 1, done: false }], ...chat() }) })
  await board($)
  for (const surface of SURFACES) {
    const texts = await words($, surface)
    expect(Math.max(...texts.map(t => t.length)) <= 100).toBe(true)
  }
  const ui = await $.ui.mount(PANE)
  const holders = (await ui.findAll({ type: 'Box' })).filter(b => b.props.flexShrink === 0 && b.children.some((c: any) => c.type === 'Button'))
  expect(holders.length).toBe(1)
})

test('a long unbroken word is cut, and the words around it are not', async ($, on) => {
  const path = 'p'.repeat(90)
  const shown = `${'p'.repeat(23)}…`
  const edge = 'e'.repeat(24)
  world(on, {
    'a--1.json': job({ job: 'Doing', doing: `${path}` }),
    'b--2.json': job({ job: 'Asking', question: `Open ${path} then say ${edge} please` }),
  })
  await board($)
  const texts = await words($)
  expect(texts.includes(shown)).toBe(true)
  expect(texts.includes(`Open ${shown} then say ${edge} please`)).toBe(true)
})

// ---------------------------------------------------------------- the button

test('the button is the app\'s own, on open rows with a local_ chat and a name only', async ($, on) => {
  world(on, {
    'a--yes.json': job({ ...chat() }),
    'b--noid.json': job({ ...chat('n', '') }),
    'c--other.json': job({ ...chat('n', 'cli_1') }),
    'd--noname.json': job({ ...chat('', 'local_2') }),
    'e--done.json': job({ release: 'live', ...chat() }),
  })
  await board($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const buttons = await ui.findAll({ type: 'Button' })
    expect(buttons.map((b: any) => b.key)).toEqual(['open-a--yes'])
    expect(buttons[0]?.props.label).toBe('Open chat')
    expect(buttons[0]?.props.variant).toBe('secondary')
    expect(buttons[0]?.props.dimColor).toBe(true)
    expect(buttons[0]?.props.plain).toBe(undefined)
    await ui.unmount()
  }
})

const box = (on: any, text: string, isFilled = true) => {
  const seen = { filled: [] as string[], toasts: [] as string[] }
  on('prompt.read', () => ({ value: { text, cursor: text.length } }))
  on('prompt.fill', (_: unknown, e: { text: string }) => {
    seen.filled.push(e.text)
    return { isFilled }
  })
  on('ui.toast', (_: unknown, e: { text: string }) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  return seen
}

test('the button puts the exact request in an empty box and does nothing else', async ($, on) => {
  world(on, { 'a--yes.json': job(chat('Daily lessons: home chat')) })
  const seen = box(on, '')
  await board($)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'open-a--yes' })
  expect(seen.filled).toEqual(['Open the chat "Daily lessons: home chat" beside this one.'])
  expect(seen.toasts).toEqual([])
})

test('a long word in a chat name still goes into the box whole', async ($, on) => {
  const name = `Fix ${'n'.repeat(40)} chat`
  world(on, { 'a--yes.json': job(chat(name)) })
  const seen = box(on, '')
  await board($)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'open-a--yes' })
  expect(seen.filled).toEqual([`Open the chat "${name}" beside this one.`])
})

test('text already in the box is left alone', async ($, on) => {
  world(on, { 'a--yes.json': job(chat()) })
  const seen = box(on, 'half a sentence')
  await board($)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'open-a--yes' })
  expect(seen.filled).toEqual([])
  expect(seen.toasts).toEqual(['Your message box has text in it. Send or clear it, then press again.'])
})

test('a box the app will not fill is said so', async ($, on) => {
  world(on, { 'a--yes.json': job(chat('Home')) })
  const seen = box(on, '', false)
  await board($)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'open-a--yes' })
  expect(seen.toasts).toEqual(['Could not fill the message box. Open "Home" from the sidebar.'])
})

// ---------------------------------------------------------------- opening and polling

// The desktop app starts its chats through the SDK, so the engine says of them what it says of a `claude -p` run:
// not interactive, drawn nowhere yet. Only `session.surfaces` tells the two apart.
const start = ($: any) => $.session.start({ cwd: '/', surface: null, isInteractive: false })
const attach = ($: any) => $.session.attach({ surface: 'desktop', clientId: 'desktop:default' })

test('nothing opens or reads at session start', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  await start($)
  await w.clock.advance(60_000)
  expect(w.open.size).toBe(0)
  expect(w.lists).toBe(0)
})

test('a pane still open after a reload is polled again from session start', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  w.open.add('factory-board')
  await start($)
  expect(w.lists).toBe(1)
  await w.clock.advance(5000)
  expect(w.lists).toBe(2)
})

/** A second mod, so a test can open and close the pane without going through /board. */
const hand = {
  name: 'hand',
  register: (on: any) => {
    on('command.run', { command: 'hand' }, async ($: any, e: { args: string }) => {
      await (e.args === 'open' ? $.ui.open({ id: 'factory-board', title: 'Factory board' }) : $.ui.close({ id: 'factory-board' }))
      return { text: '' }
    })
  },
}
const byHand = ($: any, args: 'open' | 'close') =>
  $.command.run({ command: 'hand', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 100 } })

test('any way of opening the pane starts the polling, and closing stops it', { plugins: [hand] }, async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  await start($)
  await byHand($, 'open')
  expect(w.lists).toBe(1)
  await w.clock.advance(5000)
  expect(w.lists).toBe(2)
  await byHand($, 'close')
  // Were the timer still running, its tick would find a pane again and read.
  w.open.add('factory-board')
  await w.clock.advance(60_000)
  expect(w.lists).toBe(2)
})

test('a pane that went away without a close stops the polling', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  await board($)
  w.open.clear()
  await w.clock.advance(5000)
  w.open.add('factory-board')
  await w.clock.advance(60_000)
  expect(w.lists).toBe(1)
})

test('opening twice makes one timer', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  await board($)
  await board($)
  const { lists, ticks } = w
  await w.clock.advance(5000)
  expect(w.ticks).toBe(ticks + 1)
  expect(w.lists).toBe(lists + 1)
})

test('a headless run has no timer', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  w.surfaces = []
  w.open.add('factory-board')
  await start($)
  await board($)
  await w.clock.advance(60_000)
  expect(w.lists).toBe(0)
})

test('/board in a desktop chat shows the jobs and keeps them fresh', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  await start($)
  await board($)
  expect((await words($)).includes('Live board')).toBe(true)
  w.put('a--1.json', job({ job: 'Renamed' }))
  await w.clock.advance(5000)
  expect((await words($)).includes('Renamed')).toBe(true)
})

test('a pane opened before the app has joined the chat is filled when it joins', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  w.surfaces = []
  await start($)
  await board($)
  expect(w.lists).toBe(0)
  w.surfaces = ['desktop']
  await attach($)
  expect((await words($)).includes('Live board')).toBe(true)
  const lists = w.lists
  await w.clock.advance(5000)
  expect(w.lists).toBe(lists + 1)
})

test('the join is enough, even while the list of surfaces is still empty', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  w.surfaces = []
  await start($)
  await board($)
  await attach($)
  expect((await words($)).includes('Live board')).toBe(true)
  w.surfaces = ['desktop']
  const lists = w.lists
  await w.clock.advance(5000)
  expect(w.lists).toBe(lists + 1)
})

test('the app joining a chat with no board open reads nothing', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  await start($)
  await attach($)
  await w.clock.advance(60_000)
  expect(w.lists).toBe(0)
})

test('the app leaving stops the polling, and coming back starts it again', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  await start($)
  await board($)
  w.surfaces = []
  await w.clock.advance(60_000)
  const lists = w.lists
  await w.clock.advance(60_000)
  expect(w.lists).toBe(lists)
  w.surfaces = ['desktop']
  await attach($)
  await w.clock.advance(5000)
  expect(w.lists).toBe(lists + 2)
})

test('reads never overlap', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  w.delay = 12_000
  const running = board($)
  await w.clock.advance(10_000)
  expect(w.lists).toBe(1)
  await w.clock.advance(5000)
  await running
  expect((await words($)).includes('Live board')).toBe(true)
})

// ---------------------------------------------------------------- motion

const tracksOf = async ($: any) => (await drawn($)).svgs.filter(s => s.props.alt.startsWith('Stage '))

test('only a moving job with fresh news has motion on its track', async ($, on) => {
  world(on, {
    'a--moving.json': job({ project: 'A', job: 'Fresh' }),
    'b--turn.json': job({ project: 'B', question: 'Pick one' }),
    'c--stuck.json': job({ project: 'C', stuck: 'No usage' }),
    'd--waiting.json': job({ project: 'D', waitingFor: 'Sam' }),
    'e--quiet.json': job({ project: 'E', updatedAt: iso(4 * HOUR) }),
    'f--aging.json': job({ project: 'F', updatedAt: iso(2 * HOUR) }),
  })
  await board($)
  const tracks = await tracksOf($)
  expect(tracks.length).toBe(6)
  const lively = tracks.filter(s => s.props.isInteractive)
  expect(lively.length).toBe(1)
  expect(lively[0].props.source.includes('@keyframes')).toBe(true)
  for (const s of tracks.filter(s => !s.props.isInteractive)) {
    expect(s.props.source.includes('<style')).toBe(false)
    expect(s.props.source.includes('class=')).toBe(false)
  }
})

test('the light runs from the current stop to the next, and the last stop still breathes', async ($, on) => {
  const stages = (done: number, n: number) => Array.from({ length: n }, (_, i) => ({ name: `S${i}`, weight: 1, done: i < done }))
  world(on, {
    'a--middle.json': job({ project: 'A', stages: stages(1, 3) }),
    'b--last.json': job({ project: 'B', stages: stages(2, 3) }),
    'c--gate.json': job({ project: 'C', stages: stages(0, 1), gates: ['S0'] }),
    'd--many.json': job({ project: 'D', stages: stages(3, 40) }),
  })
  await board($)
  const [middle, last, gate, many] = (await tracksOf($)).map(s => s.props.source as string)
  const light = [...(middle ?? '').matchAll(/<line class="(?:head|tail)" x1="([\d.]+)" x2="([\d.]+)"/g)].map(m => [Number(m[1]), Number(m[2])])
  // Three stops, 116 apart: the second is at 174 and the third at 290. The light stays between their rims.
  expect(light.length).toBe(2)
  // The front of the light is brighter than the finished line.
  expect(/<line class="head"[^>]*stroke="#fbf6ee"/.test(middle!)).toBe(true)
  for (const [from, to] of light) {
    expect(from! >= 174 + 9 && from! < to!).toBe(true)
    expect(to! <= 290 - 4).toBe(true)
  }
  for (const source of [last, gate, many]) expect(source?.includes('<line class=')).toBe(false)
  for (const source of [middle, last, gate, many]) expect(source?.match(/class="core"/g)?.length).toBe(1)
})

test('with less motion asked for, a moving track rests as the finished drawing', async ($, on) => {
  world(on, { 'a--1.json': job() })
  await board($)
  const source = (await tracksOf($))[0]?.props.source as string
  expect(source.includes('@media (prefers-reduced-motion:reduce)')).toBe(true)
  // At rest the light is not there and the stop is whole.
  for (const line of source.match(/<line class="[^>]*>/g) ?? ['none']) expect(line.includes('opacity="0"')).toBe(true)
  expect(source.match(/<circle class="core"[^>]*>/)?.[0].includes('opacity')).toBe(false)
})

const LIFE = 'life'
const life = async (ui: any) => (await ui.findAll({ type: 'Text', in: LIFE })).map((t: any) => t.text).join(' ')
const dot = async (ui: any) => (await ui.find({ type: 'Text', in: LIFE }))?.props?.color
/** Real time passing: the module's clock and the drawing's, a second at a time. */
async function pass(w: { clock: { advance: (ms: number) => Promise<void> } }, ui: any, seconds: number) {
  for (let i = 0; i < seconds; i++) {
    await w.clock.advance(1000)
    await ui.advance(1000)
  }
}

test('the header counts the seconds since the last real read', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  await board($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const seen = new Set<string>()
    for (let i = 0; i < 12; i++) {
      seen.add(await life(ui))
      await pass(w, ui, 1)
    }
    expect([...seen].sort()).toEqual(['● Checked 0 s ago', '● Checked 1 s ago', '● Checked 2 s ago', '● Checked 3 s ago', '● Checked 4 s ago'])
    expect((await textsOf(ui)).some(t => t.startsWith('As of'))).toBe(false)
    await ui.unmount()
  }
})

test('the count writes nothing, so the pane and its motion are left alone', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  await board($)
  const ui = await $.ui.mount(PANE)
  const writes = w.writes
  const tree = await ui.drawn()
  await pass(w, ui, 20)
  expect(w.writes).toBe(writes)
  expect(await ui.drawn()).toEqual(tree)
  await ui.unmount()
})

test('when reads stop the header says so, stands still, and comes back with them', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  await board($)
  const ui = await $.ui.mount(PANE)
  await pass(w, ui, 2)
  w.isLocked = true
  await pass(w, ui, 13)
  expect((await life(ui)).startsWith('● Checked')).toBe(true)
  await pass(w, ui, 6)
  expect(await life(ui)).toBe('■ Not updating since 10:08 pm')
  const still = new Set<string>()
  for (let i = 0; i < 4; i++) {
    still.add(await dot(ui))
    await pass(w, ui, 1)
  }
  expect(still.size).toBe(1)
  w.isLocked = false
  await pass(w, ui, 6)
  expect((await life(ui)).startsWith('● Checked')).toBe(true)
  await ui.unmount()
})

test('the header does not trust an add-on that has stopped answering', async ($, on) => {
  world(on, { 'a--1.json': job() })
  await board($)
  const ui = await $.ui.mount(PANE)
  // Only the drawing's own clock moves: no read, and no new time from the add-on.
  await ui.advance(30_000)
  expect(await life(ui)).toBe('■ Not updating since 10:08 pm')
  await ui.unmount()
})

test('a board drawn long after its last read is checking first, and only then not updating', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  await board($)
  w.surfaces = []
  await w.clock.advance(3_600_000)
  const ui = await $.ui.mount(PANE)
  expect(await life(ui)).toBe('● Checking')
  await pass(w, ui, 2)
  expect(await life(ui)).toBe('● Checking')
  await pass(w, ui, 1)
  expect(await life(ui)).toBe('■ Not updating since 10:08 pm')
  await ui.unmount()
})

test('after a reload with no read yet, the header does not make up a time', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  // The board of before the reload, still in the session's state; the module itself starts over.
  const kept = { asOf: '9:15 pm', isLocked: false, unread: 0, finished: 0, projects: [] }
  on('state.get', () => ({ value: { value: { shape: 'board-2', value: kept }, version: 1 } }))
  w.surfaces = []
  const ui = await $.ui.mount(PANE)
  await pass(w, ui, 4)
  expect(await life(ui)).toBe('■ Not updating')
  await ui.unmount()
})

test('the dot blinks a second at a time, and rests when less motion is asked for', async ($, on) => {
  const w = world(on, { 'a--1.json': job() })
  await board($)
  const ui = await $.ui.mount(PANE)
  const colors = async () => {
    const out: string[] = []
    for (let i = 0; i < 6; i++) {
      out.push(await dot(ui))
      await pass(w, ui, 1)
    }
    return out
  }
  const lively = await colors()
  expect(new Set(lively).size).toBe(2)
  expect(lively.slice(1).every((c, i) => c !== lively[i])).toBe(true)
  await ui.setMotionReduced(true)
  expect(new Set(await colors()).size).toBe(1)
  expect((await life(ui)).startsWith('● Checked')).toBe(true)
  await ui.unmount()
})

test('where nothing can tick, the header shows the time as before', async ($, on) => {
  world(on, { 'a--1.json': job() })
  await board($)
  for (const surface of ['mobile', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await textsOf(ui)).includes('As of 10:08 pm')).toBe(true)
    await ui.unmount()
  }
})

// ---------------------------------------------------------------- the "now" line

const SESSIONS = `${HOME}/.claude/sessions`
const uuid = (n = 1) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const CWD = '/Users/m/dev/my mod_1.0'
const PROJECT = `${HOME}/.claude/projects/-Users-m-dev-my-mod-1-0`
const transcript = (n = 1) => `${PROJECT}/${uuid(n)}.jsonl`
const helperFile = (id = 'a1', n = 1) => `${PROJECT}/${uuid(n)}/subagents/agent-${id}.jsonl`
const helperMeta = (id = 'a1', n = 1) => `${PROJECT}/${uuid(n)}/subagents/agent-${id}.meta.json`
const rec = (extra: Record<string, unknown> = {}, n = 1) => ({
  pid: 100 + n, sessionId: uuid(n), hostSessionId: 'local_abc', entrypoint: 'claude-desktop',
  name: 'Board home chat', cwd: CWD, status: 'busy', ...extra,
})
const call = (id: string, name: string, input: Record<string, unknown> = {}) =>
  ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })
const result = (id: string, content: unknown = 'ok') =>
  ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } })
const bash = (id: string, description: string) => call(id, 'Bash', { command: 'ls', description })
const jsonl = (...lines: unknown[]) => lines.map(l => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n'
const items = (names: string[], at: number) =>
  names.map((content, i) => ({ content, status: i + 1 === at ? 'in_progress' : i + 1 < at ? 'completed' : 'pending' }))
const plan = (id: string, names: string[], at: number) => call(id, 'mcp__goal-band__update_plan', { items: items(names, at) })

const NOW_LINE = /^(Step \d+ of \d+($| · )|Now: |Just did: |Helper: |Working$)/
const nowLines = async ($: any, surface: 'desktop' | 'terminal' = 'desktop') => (await words($, surface)).filter(t => NOW_LINE.test(t))

/** One moving job whose chat is busy and has written these lines. */
function live(on: any, lines: unknown[] | null, extra: { rec?: Record<string, unknown>; job?: Record<string, unknown> } = {}) {
  const w = world(on, { 'a--1.json': job({ ...chat(), ...extra.job }) })
  w.set(`${SESSIONS}/101.json`, rec(extra.rec))
  if (lines) w.set(transcript(), jsonl(...lines))
  return w
}

test('now: a running step says what it is doing, on the desktop and in the terminal', async ($, on) => {
  live(on, [bash('t1', 'Run the board tests')])
  await board($)
  for (const surface of SURFACES) expect(await nowLines($, surface)).toEqual(['Now: Run the board tests'])
})

test('now: the line is one soft caption line, right under the text row', async ($, on) => {
  live(on, [bash('t1', 'Run the board tests')])
  await board($)
  const ui = await $.ui.mount(PANE)
  const all = (await ui.findAll({ type: 'Text' })) as any[]
  const at = all.findIndex(t => t.text === 'Now: Run the board tests')
  expect(all[at]?.props).toEqual({ size: 'caption', color: '#bdb4a8', wrap: 'truncate-end' })
  expect(all[at - 1]?.text).toBe('Writing tests')
  await ui.unmount()
})

test('now: a finished step is what it just did', async ($, on) => {
  live(on, [bash('t1', 'Run the board tests'), result('t1')])
  await board($)
  expect(await nowLines($)).toEqual(['Just did: Run the board tests'])
})

test('now: of several calls the last still running wins, and bookkeeping is passed over', async ($, on) => {
  live(on, [
    bash('t1', 'First'), bash('t2', 'Second'), result('t2'),
    call('t3', 'ToolSearch'), call('t4', 'mcp__goal-band__progress'), call('t5', 'mcp__goal-band__wrap_up'),
  ])
  await board($)
  expect(await nowLines($)).toEqual(['Now: First'])
})

/** A line as the app writes it: which message it is part of, and when. */
const said = (line: any, id: string, at: number) =>
  ({ ...line, timestamp: new Date(at).toISOString(), message: { ...line.message, id } })

test('now: a call that never got its answer is not running once a later message has moved on', async ($, on) => {
  const w = live(on, [said(bash('t1', 'Cut short'), 'm1', NOW), said(bash('t2', 'Newer step'), 'm2', NOW), result('t2')])
  await board($)
  expect(await nowLines($)).toEqual(['Just did: Newer step'])
  // Calls sent together share one message, and the one left is running.
  w.set(transcript(), jsonl(said(bash('t1', 'Slow one'), 'm1', NOW), said(bash('t2', 'Quick one'), 'm1', NOW), result('t2')), NOW + 1)
  await w.clock.advance(5000)
  expect(await nowLines($)).toEqual(['Now: Slow one'])
})

test('now: a step from before a long break is not what it just did', async ($, on) => {
  const old = [said(plan('p', ['Prices', 'Sums'], 2), 'm0', NOW - 3 * HOUR), said(bash('t1', 'Old step'), 'm1', NOW - 3 * HOUR), result('t1')]
  // Written to just now, with nothing done since.
  const w = live(on, [...old, { type: 'user', message: { content: 'carry on' } }])
  await board($)
  expect(await nowLines($)).toEqual(['Step 2 of 2 · Sums'])
  w.set(transcript(), jsonl(...old, said(bash('t2', 'New step'), 'm2', NOW)), NOW + 1)
  await w.clock.advance(5000)
  expect(await nowLines($)).toEqual(['Step 2 of 2 · Now: New step'])
})

test('now: with no description and no plan, a fixed phrase for the tool', async ($, on) => {
  const phrases: [string, string][] = [
    ['Bash', 'Running a command'], ['Read', 'Reading a file'], ['Edit', 'Editing a file'], ['Write', 'Editing a file'],
    ['NotebookEdit', 'Editing a file'], ['Grep', 'Searching the files'], ['Glob', 'Searching the files'],
    ['WebSearch', 'Looking something up online'], ['WebFetch', 'Looking something up online'], ['Agent', 'Starting a helper'],
    ['Task', 'Starting a helper'], ['SendMessage', 'Messaging another chat'], ['Skill', 'Loading a guide'],
    ['mcp__plugin_playwright_playwright__browser_click', 'Checking a page in the browser'],
    ['mcp__claude-in-chrome__navigate', 'Checking a page in the browser'],
    ['mcp__square__get_type_info', 'Using a connected app'], ['Monitor', 'Working'],
  ]
  const w = live(on, [])
  await board($)
  for (const [name, phrase] of phrases) {
    // A description on anything but Bash, Agent and Task is never shown.
    w.set(transcript(), jsonl(call(name, name, ['Bash', 'Agent', 'Task'].includes(name) ? {} : { description: 'SECRET' })))
    await w.clock.advance(5000)
    expect(await nowLines($)).toEqual([`Now: ${phrase}`])
  }
})

test('now: a helper written later gives the words, and the count stays the main chat\'s', async ($, on) => {
  const w = live(on, [plan('p', ['One', 'Two'], 2), result('p'), bash('t1', 'Main step')])
  w.set(helperFile('old'), jsonl(bash('h0', 'Old helper step')), NOW - 30_000)
  w.set(helperFile('a1'), jsonl(plan('hp', ['x', 'y', 'z'], 1), bash('h1', 'Helper step')), NOW + 1)
  w.set(`${PROJECT}/${uuid()}/subagents/notes.txt`, 'x', NOW + 2)
  w.set(transcript(), w.others.get(transcript())!.text, NOW - 1000)
  await board($)
  expect(await nowLines($)).toEqual(['Step 2 of 2 · Now: Helper step'])
})

test('now: a main record written later than the helper gives the words', async ($, on) => {
  const w = live(on, [bash('t1', 'Main step')])
  w.set(helperFile(), jsonl(bash('h1', 'Helper step')), NOW - 1000)
  await board($)
  expect(await nowLines($)).toEqual(['Now: Main step'])
})

test('now: a helper step with no description says the helper\'s task', async ($, on) => {
  const w = live(on, [plan('p', ['One', 'Two'], 1)])
  w.set(transcript(), w.others.get(transcript())!.text, NOW - 1000)
  w.set(helperFile(), jsonl(call('h1', 'Read', { file_path: '/x' })))
  w.set(helperMeta(), { agentType: 'implementer', description: 'Build the now line' })
  await board($)
  expect(await nowLines($)).toEqual(['Step 1 of 2 · Helper: Build the now line'])
})

test('now: a helper with no task described falls to the plan name, then the phrase', async ($, on) => {
  const w = live(on, [bash('t1', 'Main step')])
  w.set(transcript(), w.others.get(transcript())!.text, NOW - 1000)
  w.set(helperFile(), jsonl(call('h1', 'Read', { file_path: '/x' })))
  w.set(helperMeta(), { agentType: 'implementer' })
  await board($)
  expect(await nowLines($)).toEqual(['Now: Reading a file'])
  w.set(transcript(), jsonl(plan('p', ['Prices', 'Sums'], 2)), NOW - 1000)
  await w.clock.advance(5000)
  expect(await nowLines($)).toEqual(['Step 2 of 2 · Sums'])
})

test('now: the step count comes from the plan\'s items, with its name when a step has no description', async ($, on) => {
  const w = live(on, [plan('p', ['Read it', 'Prices, sums and saves', 'Ship'], 2), result('p'), call('t', 'Edit')])
  await board($)
  expect(await nowLines($)).toEqual(['Step 2 of 3 · Prices, sums and saves'])
  w.set(transcript(), jsonl(plan('p', ['Read it'], 0), call('t', 'Edit')), NOW + 1)
  await w.clock.advance(5000)
  expect(await nowLines($)).toEqual(['Now: Editing a file'])
})

test('now: a later "Plan updated" wins over the items, and only from the plan tool', async ($, on) => {
  const w = live(on, [
    plan('p', ['A', 'B', 'C'], 1), result('p'),
    call('q', 'update_plan', { updates: [] }), result('q', [{ type: 'text', text: 'Plan updated: step 3 of 3 is in progress.' }]),
    call('r', 'Read'), result('r', 'Plan updated: step 9 of 9 is in progress.'),
  ])
  await board($)
  expect(await nowLines($)).toEqual(['Step 3 of 3 · C'])
  w.set(transcript(), jsonl(plan('p', ['A', 'B', 'C'], 1), result('p', 'Plan updated: step 6 of 7 is in progress.'), bash('t', 'Go')), NOW + 1)
  await w.clock.advance(5000)
  // The list in the window has not 7 items, so no name is taken from it.
  expect(await nowLines($)).toEqual(['Step 6 of 7 · Now: Go'])
})

test('now: wrap_up clears the count', async ($, on) => {
  live(on, [plan('p', ['A', 'B'], 1), result('p'), call('w', 'mcp__goal-band__wrap_up'), bash('t', 'Tidy up')])
  await board($)
  expect(await nowLines($)).toEqual(['Now: Tidy up'])
})

test('now: the line is cleaned and at most 90 characters', async ($, on) => {
  live(on, [plan('p', ['A', 'B'], 1), bash('t', `Fix\n\tthe 🚀 ${'long words '.repeat(20)}`)])
  await board($)
  const [shown = ''] = await nowLines($)
  expect(shown.startsWith('Step 1 of 2 · Now: Fix the long words')).toBe(true)
  expect([...shown].length).toBe(90)
})

test('now: a terminal chat is found by name, and only a terminal chat', async ($, on) => {
  const w = live(on, [bash('t', 'Go')], { job: chat('My  terminal chat', ''), rec: { hostSessionId: undefined, entrypoint: 'cli', name: 'My terminal chat' } })
  await board($)
  expect(await nowLines($)).toEqual(['Now: Go'])
  w.set(`${SESSIONS}/101.json`, rec({ hostSessionId: undefined, entrypoint: 'claude-desktop', name: 'My terminal chat' }), NOW + 1)
  await w.clock.advance(5000)
  expect(await nowLines($)).toEqual([])
})

test('now: a job with no chat is found by the exact "<project>: <job>" name', async ($, on) => {
  const long = 'Make the factoryboardsnowlinework today'
  live(on, [bash('t', 'Go')], { job: { chat: undefined, job: long }, rec: { name: `factory  BOARD: ${long.toUpperCase()}` } })
  await board($)
  expect(await nowLines($)).toEqual(['Now: Go'])
})

test('now: a near miss of that name does not match', async ($, on) => {
  const w = live(on, [bash('t', 'Go')], { job: { chat: undefined }, rec: { name: 'Factory board: Live board 2' } })
  await board($)
  for (const name of ['Factory board:Live board', 'Factory board - Live board', 'Live board', 'Re: Factory board: Live board']) {
    w.set(`${SESSIONS}/101.json`, rec({ name }), NOW + name.length)
    await w.clock.advance(5000)
    expect(await nowLines($)).toEqual([])
  }
})

test('now: a chat id of neither kind is not joined', async ($, on) => {
  live(on, [bash('t', 'Go')], { job: chat('Board home chat', 'cli_1'), rec: { entrypoint: 'cli', name: 'Board home chat' } })
  await board($)
  expect(await nowLines($)).toEqual([])
})

test('now: of two records the busy one is taken, and two busy ones are neither', async ($, on) => {
  const w = live(on, [bash('t', 'Go')])
  w.set(`${SESSIONS}/102.json`, rec({ status: 'idle' }, 2))
  w.set(transcript(2), jsonl(bash('t', 'Other')))
  await board($)
  expect(await nowLines($)).toEqual(['Now: Go'])
  w.set(`${SESSIONS}/102.json`, rec({}, 2), NOW + 1)
  await w.clock.advance(5000)
  expect(await nowLines($)).toEqual([])
})

test('now: an idle chat has no line, and gets one when it is busy again', async ($, on) => {
  const w = live(on, [bash('t', 'Go')], { rec: { status: 'idle' } })
  await board($)
  expect(await nowLines($)).toEqual([])
  w.set(`${SESSIONS}/101.json`, rec(), NOW + 1)
  await w.clock.advance(5000)
  expect(await nowLines($)).toEqual(['Now: Go'])
})

test('now: a record not written for 15 minutes gives no line, though nothing is read again', async ($, on) => {
  const w = live(on, [bash('t', 'Go')])
  w.set(transcript(), jsonl(bash('t', 'Go')), NOW - 14 * MIN)
  await board($)
  expect(await nowLines($)).toEqual(['Now: Go'])
  const reads = w.otherReads.length
  await w.clock.advance(2 * MIN)
  expect(await nowLines($)).toEqual([])
  expect(w.otherReads.length).toBe(reads)
})

test('now: a helper still writing keeps the line alive', async ($, on) => {
  const w = live(on, [bash('t', 'Go')])
  w.set(transcript(), jsonl(bash('t', 'Go')), NOW - 40 * MIN)
  w.set(helperFile(), jsonl(bash('h', 'Helping')), NOW - MIN)
  await board($)
  expect(await nowLines($)).toEqual(['Now: Helping'])
})

test('now: no chat, no record or no transcript gives no line and harms nothing', async ($, on) => {
  const w = world(on, {
    'a--none.json': job({ project: 'A', job: 'No chat' }),
    'b--norecord.json': job({ project: 'B', job: 'No record', ...chat('n', 'local_gone') }),
    'c--notranscript.json': job({ project: 'C', job: 'No transcript', ...chat() }),
    'd--badid.json': job({ project: 'D', job: 'Bad id', ...chat('n', 'local_bad') }),
  })
  w.set(`${SESSIONS}/101.json`, rec())
  w.set(`${SESSIONS}/102.json`, rec({ sessionId: '../../../secrets', hostSessionId: 'local_bad' }, 2))
  w.set(`${SESSIONS}/103.json`, '{"sessionId":"half', NOW)
  await board($)
  expect(await nowLines($)).toEqual([])
  const texts = await words($)
  for (const s of ['No chat', 'No record', 'No transcript', 'Bad id']) expect(texts.includes(s)).toBe(true)
  expect((await life(await $.ui.mount(PANE))).startsWith('● Checked')).toBe(true)
  expect(w.paths.some(p => p.includes('secrets'))).toBe(false)
})

test('now: one record that breaks its job\'s line leaves the other lines and the read time alone', async ($, on) => {
  // The one with no transcript is the newer, so it is looked at first.
  const w = world(on, {
    'a--1.json': job({ project: 'A', updatedAt: iso(MIN), ...chat() }),
    'b--2.json': job({ project: 'B', job: 'Second', ...chat('n', 'local_two') }),
  })
  w.set(`${SESSIONS}/101.json`, rec())
  w.set(`${SESSIONS}/102.json`, rec({ hostSessionId: 'local_two' }, 2))
  w.set(transcript(), jsonl(bash('t', 'Go')))
  await board($)
  expect(await nowLines($)).toEqual(['Now: Go'])
  expect((await words($)).includes('Second')).toBe(true)
  expect((await life(await $.ui.mount(PANE))).startsWith('● Checked')).toBe(true)
})

test('now: a half-written last line and odd lines are skipped', async ($, on) => {
  live(on, [bash('t', 'Go'), 'null', '[1]', '{"type":"user","message":{"content":"Plain words"}}', '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"z","na'])
  await board($)
  expect(await nowLines($)).toEqual(['Now: Go'])
})

test('now: replayed calls in other line types are ignored', async ($, on) => {
  live(on, [bash('t', 'Real'), result('t'), { ...bash('old', 'Replayed'), type: 'api-request-blob' }])
  await board($)
  expect(await nowLines($)).toEqual(['Just did: Real'])
})

/** What a later look reads, and what the first one does. */
const NEAR = 512 * 1024
const BIG = 4 * 1024 * 1024 - 1024

test('now: the first look at a chat reads its last 4 MB at most, and drops the cut first line', async ($, on) => {
  const w = live(on, [plan('p', ['A', 'B'], 1), result('p', 'x'.repeat(BIG + 100)), bash('t', 'After the big one')])
  const size = w.others.get(transcript())!.text.length
  await board($)
  expect(await nowLines($)).toEqual(['Now: After the big one'])
  expect(w.otherReads.filter(r => r.path === transcript())).toEqual([{ path: transcript(), offset: size - BIG, length: BIG }])
})

test('now: a window that begins inside a line that would parse does not use that piece', async ($, on) => {
  const first = JSON.stringify(bash('old', 'Cut off'))
  // Padding before the line, so the window starts just at its first character: whole, but not known to be.
  const rest = `\n${JSON.stringify({ type: 'x', pad: '' })}`
  const pad = BIG - first.length - rest.length - 1
  const w = live(on, [])
  w.set(transcript(), `yy${first}${rest.replace('""', `"${'p'.repeat(pad)}"`)}\n`)
  await board($)
  expect(await nowLines($)).toEqual([])
})

test('now: a step set far back is found at the first look and remembered, while later looks read little', async ($, on) => {
  const w = live(on, [])
  const body = [jsonl(plan('p', ['Prices', 'Sums'], 1), result('p', 'x'.repeat(NEAR * 2)), bash('t1', 'One'))]
  const add = (...lines: unknown[]) => {
    body.push(jsonl(...lines))
    w.set(transcript(), body.join(''), w.clock.now())
  }
  add(result('t1'))
  await board($)
  expect(await nowLines($)).toEqual(['Step 1 of 2 · Just did: One'])
  add(bash('t2', 'Two'))
  await w.clock.advance(5000)
  expect(await nowLines($)).toEqual(['Step 1 of 2 · Now: Two'])
  const looks = w.otherReads.filter(e => e.path === transcript())
  expect(looks.map(e => e.length! <= NEAR)).toEqual([false, true])
  // The step moves on with no list in sight: the names seen at the first look still serve.
  add(call('a', 'mcp__ccd_turn__update_plan', { advance: true }), result('a', 'Plan updated: step 2 of 2 is in progress.'), call('t3', 'Edit'))
  await w.clock.advance(5000)
  expect(await nowLines($)).toEqual(['Step 2 of 2 · Sums'])
  add(call('u', 'mcp__ccd_turn__wrap_up'), bash('t4', 'Four'))
  await w.clock.advance(5000)
  expect(await nowLines($)).toEqual(['Now: Four'])
})

test('now: more written between two looks than a later look reads is read far back again', async ($, on) => {
  const w = live(on, [plan('p', ['Prices', 'Sums'], 1), bash('t1', 'One')])
  await board($)
  expect(await nowLines($)).toEqual(['Step 1 of 2 · Now: One'])
  // The task list ended inside what was missed, so its old step must not be remembered.
  w.set(transcript(), w.others.get(transcript())!.text + jsonl(call('u', 'mcp__ccd_turn__wrap_up'), result('u', 'x'.repeat(NEAR * 2)), bash('t2', 'Two')), NOW + 1)
  await w.clock.advance(5000)
  expect(await nowLines($)).toEqual(['Now: Two'])
})

test('now: one line bigger than the window shows nothing made up', async ($, on) => {
  live(on, [bash('t', 'Before'), result('t', 'x'.repeat(BIG + 100))])
  await board($)
  expect(await nowLines($)).toEqual([])
  expect((await words($)).includes('Live board')).toBe(true)
})

const KEY = 'sk-live-FAKE0000PLANTED'

test('now: nothing from a command, a path, a prompt or a result is drawn, stored or in a path', async ($, on) => {
  const w = live(on, [
    { type: 'user', message: { content: `my key is ${KEY}` } },
    plan('p', ['A', 'B'], 1), result('p', KEY),
    call('r', 'Read', { file_path: `/tmp/${KEY}`, description: KEY }), result('r', [{ type: 'text', text: KEY }]),
    { type: 'assistant', message: { content: [{ type: 'text', text: KEY }, { type: 'thinking', thinking: KEY }] } },
    call('m', `mcp__x__${KEY}`, { prompt: KEY, message: KEY }),
    // Last, so it is the step spoken of: with no description of its own, nothing of it is shown.
    call('b', 'Bash', { command: `export KEY=${KEY}` }),
  ])
  w.set(helperFile(), jsonl(call('h', 'Write', { file_path: KEY, content: KEY })), NOW - 1000)
  w.set(helperMeta(), { description: 'Helping', prompt: KEY })
  await board($)
  expect(await nowLines($)).toEqual(['Step 1 of 2 · A'])
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(JSON.stringify(await ui.drawn()).includes(KEY)).toBe(false)
    await ui.unmount()
  }
  expect(w.stored.includes('Step 1 of 2')).toBe(true)
  expect(w.stored.includes(KEY)).toBe(false)
  expect(w.paths.some(p => p.includes(KEY))).toBe(false)
})

test('now: only the numbered records in the sessions folder are read, never the keys', async ($, on) => {
  const w = live(on, [bash('t', 'Go')])
  for (const name of ['101.key', 'abc.json', '101.json.bak', 'x101.json']) w.set(`${SESSIONS}/${name}`, rec({ sessionId: uuid(9) }))
  await board($)
  await w.clock.advance(5000)
  expect(w.otherReads.filter(r => r.path.startsWith(SESSIONS)).map(r => r.path)).toEqual([`${SESSIONS}/101.json`])
  expect(await nowLines($)).toEqual(['Now: Go'])
})

test('now: two jobs on one chat draw one line, on the newest job that moves', async ($, on) => {
  const w = world(on, {
    'a--older.json': job({ project: 'A', job: 'Older', updatedAt: iso(20 * MIN), ...chat() }),
    'b--newer.json': job({ project: 'B', job: 'Newer', updatedAt: iso(MIN), chat: undefined }),
    'c--turn.json': job({ project: 'C', job: 'Asking', question: 'Pick', ...chat() }),
  })
  w.set(`${SESSIONS}/101.json`, rec({ name: 'B: Newer' }))
  w.set(transcript(), jsonl(bash('t', 'Go')))
  await board($)
  const texts = await words($)
  expect(texts.filter(t => NOW_LINE.test(t))).toEqual(['Now: Go'])
  const at = texts.indexOf('Now: Go')
  expect(at > texts.indexOf('Newer') && at < texts.indexOf('Older')).toBe(true)
})

test('now: a job not updated for over an hour, whose chat is working, says so and still looks its age', async ($, on) => {
  live(on, [bash('t', 'Go')], { job: { updatedAt: iso(2 * HOUR) } })
  await board($)
  expect(await nowLines($)).toEqual(['Now: Go'])
  expect((await words($)).includes('Last update 2 hours ago')).toBe(true)
  const [track] = await tracksOf($)
  expect(track.props.isInteractive).toBe(undefined)
  expect(track.props.source.includes('<style')).toBe(false)
})

test('now: a row that waits, is stuck, has no news or is your turn gets no line', async ($, on) => {
  const w = world(on, {
    'a--old.json': job({ project: 'A', updatedAt: iso(3 * HOUR), ...chat('n', 'local_1') }),
    'b--turn.json': job({ project: 'B', question: 'Pick', ...chat('n', 'local_2') }),
    'c--quiet.json': job({ project: 'C', updatedAt: iso(4 * HOUR), ...chat('n', 'local_3') }),
    'd--stuck.json': job({ project: 'D', stuck: 'x', ...chat('n', 'local_4') }),
    'e--wait.json': job({ project: 'E', waitingFor: 'x', ...chat('n', 'local_5') }),
  })
  for (let n = 1; n <= 5; n++) {
    w.set(`${SESSIONS}/${100 + n}.json`, rec({ hostSessionId: `local_${n}` }, n))
    w.set(transcript(n), jsonl(bash('t', 'Go')))
  }
  await board($)
  expect(await nowLines($)).toEqual([])
})

test('now: an unchanged record is not read again, and nothing is redrawn', async ($, on) => {
  const w = live(on, [bash('t', 'Go')])
  w.set(helperFile(), jsonl(bash('h', 'Older')), NOW - 1000)
  w.set(helperMeta(), { description: 'Task' })
  await board($)
  const reads = w.otherReads.length
  const writes = w.writes
  expect(reads > 1).toBe(true)
  await w.clock.advance(20_000)
  expect(w.otherReads.length).toBe(reads)
  expect(w.writes).toBe(writes)
  w.set(transcript(), jsonl(bash('t', 'Go'), result('t')), NOW + 1)
  await w.clock.advance(5000)
  expect(w.otherReads.slice(reads).map(r => r.path)).toEqual([transcript()])
  expect(await nowLines($)).toEqual(['Just did: Go'])
})

test('now: a folder that cannot be read keeps no line as if it were live', async ($, on) => {
  const w = live(on, [bash('t', 'Go')])
  await board($)
  w.isLocked = true
  await w.clock.advance(5000)
  expect((await words($)).includes('Live board')).toBe(true)
  expect(await nowLines($)).toEqual([])
})

test('now: 45 jobs each get their own chat\'s line', async ($, on) => {
  const many = Object.fromEntries(
    Array.from({ length: 45 }, (_, i) => [`p--${i}.json`, job({ job: `Job number ${i}`, project: `Project ${i % 9}`, ...chat('n', `local_${i}`) })]),
  )
  const w = world(on, many)
  for (let i = 0; i < 45; i++) {
    w.set(`${SESSIONS}/${200 + i}.json`, rec({ hostSessionId: `local_${i}` }, i))
    w.set(transcript(i), jsonl(bash('t', `Step for ${i}`)))
  }
  await board($)
  for (const surface of SURFACES) expect(new Set(await nowLines($, surface)).size).toBe(45)
})
