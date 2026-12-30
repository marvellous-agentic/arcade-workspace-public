// Keeps one unit of assigned work resumable on this machine (AO-01 save, resume and budget): attempt, done, next step,
// blocker, running job, pending effects and credit reserve. It never sends anything: `finish` prints the arguments
// for Arcade's checkpoint_save, which the person's assistant sends. It stores no prompt, code, log or secret.
//
// It also shows Arcade which conversation a call comes from, and when the app shortened or cleared that conversation, so the reading
// Arcade requires is asked for again exactly then. The app runs it by itself (its hooks); it adds one signed mark to calls of Arcade's
// tools and changes nothing else. The mark holds opaque references, a counter and times: no prompt, answer, file or path. Its key
// stays on this computer.
//
//   node tools/continuity.mjs connect [--app claude-code|codex|cursor]   put its hooks in Claude Code and Cursor; Codex only when named
//   node tools/continuity.mjs disconnect                                 take them out again; reading then counts for one update at a time
//   node tools/continuity.mjs apps                                       which apps are connected and what each one can show
//
//   node tools/continuity.mjs start <work> --version N --attempt N --generation N [--evidence H]
//   node tools/continuity.mjs save <work> --done TEXT --next TEXT [--blocker TEXT|--clear-blocker] [--evidence H]
//   node tools/continuity.mjs job <work> <job id>|--clear
//   node tools/continuity.mjs effect <work> <request key> [--receipt H]
//   node tools/continuity.mjs budget <work> --remaining N --capacity N --cost N [--reserve N]   (repeat for each window)
//   node tools/continuity.mjs resume <work>
//   node tools/continuity.mjs finish <work> [--version N]
//   node tools/continuity.mjs list
//
// State lives in ARCADE_STATE_HOME, else ~/.arcade/continuity, one file per unit, owner-only, never inside a repository.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { closeSync, existsSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appHooks, helped, privateDir, read, Refusal, write } from './signin.mjs'

const TOOL = fileURLToPath(import.meta.url)

const HANDLE = /^[A-Za-z0-9][A-Za-z0-9_:.@/#-]{0,199}$/ // the same as Arcade's MCP "handle"
const FLOOR = 0.10 // AO-01 pilot floor: stop starting new model work at or below 10% of a reported window
const SECRET = [/-----BEGIN [A-Z ]*PRIVATE KEY/, /\b(ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}/, /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/, /\bxox[abpr]-[A-Za-z0-9-]{10,}/, /\b(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/i]

const refuse = (code, message) => { throw new Refusal(code, message) }

function home() {
  const dir = resolve(process.env.ARCADE_STATE_HOME || join(homedir(), '.arcade', 'continuity'))
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) refuse('STATE_IN_REPOSITORY', `State must stay outside every repository; ${at} is one.`)
    if (dirname(at) === at) break
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return privateDir(dir)
}
const fileOf = work => join(home(), `${encodeURIComponent(work)}.json`)

function load(work) {
  if (!HANDLE.test(work ?? '')) refuse('INVALID_WORK', 'Give the work handle from the brief.')
  const file = fileOf(work)
  if (!existsSync(file)) refuse('NO_UNIT', `No saved unit for ${work}; start it first.`)
  return JSON.parse(readFileSync(file, 'utf8'))
}
function store(unit) {
  unit.updated = new Date().toISOString()
  const file = fileOf(unit.work), next = `${file}.${process.pid}.tmp`
  writeFileSync(next, JSON.stringify(unit, null, 2) + '\n', { mode: 0o600 })
  renameSync(next, file) // whole file or nothing
}

// A short statement of work, not content: one to four lines, no fenced code, nothing that looks like a credential.
function note(value, name) {
  if (typeof value !== 'string' || !value.trim()) refuse('INVALID_TEXT', `--${name} needs text.`)
  if (value.length > 2000) refuse('INVALID_TEXT', `--${name} is over 2000 characters; point to the artifact instead.`)
  if (value.includes('```') || value.split('\n').length > 4) refuse('NOT_A_NOTE', `--${name} looks like code or a log; save a pointer to it instead.`)
  if (SECRET.some(p => p.test(value))) refuse('LOOKS_SECRET', `--${name} looks like it holds a credential; it was not saved.`)
  return value.trim()
}
const handle = (value, name) => HANDLE.test(value ?? '') ? value : refuse('INVALID_HANDLE', `--${name} must be a handle (letters, digits and _:.@/#-).`)
function positive(value, name) {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 && n < 2 ** 31 ? n : refuse('INVALID_NUMBER', `--${name} must be a positive whole number.`)
}
function count(value, name) {
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 ? n : refuse('INVALID_NUMBER', `--${name} must be a whole number of the provider's units.`)
}

function parse(args) {
  const words = [], flags = {}
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('--')) { words.push(args[i]); continue }
    const name = args[i].slice(2), flag = ['clear', 'clear-blocker', 'keep'].includes(name)
    const value = flag ? true : args[++i]
    if (value === undefined) refuse('INVALID_ARGUMENT', `--${name} needs a value.`)
    ;(flags[name] ??= []).push(value)
  }
  const one = name => flags[name]?.at(-1)
  return { words, flags, one }
}

// AO-01 budget: every known window must cover cost + reserve and stay above the floor; unknown is never unlimited.
export function decide(windows) {
  if (!windows.length) return { decision: 'SAVE', reason: 'Remaining credit is unknown: follow running jobs or save; never treat unknown as unlimited.' }
  let limit = Infinity
  for (const w of windows) {
    const floor = Math.ceil(w.capacity * FLOOR)
    if (w.remaining <= floor || w.remaining < w.reserve) {
      return { decision: 'SAVE', reason: `A window is at or below its floor (${w.remaining} of ${w.capacity} left, floor ${floor}).` }
    }
    limit = Math.min(limit, w.remaining - Math.max(floor, w.reserve))
  }
  const cost = Math.max(...windows.map(w => w.cost))
  if (cost <= limit) return { decision: 'RUN', reason: `The step fits every window and keeps the save reserve.` }
  return limit > 0
    ? { decision: 'SMALL_STEP', largest: limit, reason: `The step would spend into the floor or reserve; take an already defined step of at most ${limit} units, or save.` }
    : { decision: 'SAVE', reason: 'No useful step fits above the floor and the save reserve.' }
}

// AO-01 resume: the first unfinished action, in the order of the procedure's table.
export function firstAction(unit) {
  const pending = unit.effects.filter(e => !e.receipt)
  if (unit.job) return { action: 'FOLLOW', job: unit.job, say: `Follow job ${unit.job} by its ID; start no second run.` }
  if (pending.length) return { action: 'RECONCILE', effects: pending.map(e => e.request), say: 'Check each pending effect by its original request key before any retry.' }
  if (unit.budget?.decision === 'SAVE') return { action: 'WAIT_FOR_CREDIT', say: 'Stay saved until the provider reports enough allowance; a clock alone does not prove it.' }
  if (unit.blocker) return { action: 'BLOCKED', blocker: unit.blocker, say: 'Hold only this step and ask the one owner who can clear the blocker.' }
  if (unit.next) return { action: 'CONTINUE', next: unit.next, say: 'Continue from the saved next step.' }
  return { action: 'START', say: 'Nothing is saved yet: take the first safe action of the brief.' }
}

export function run(args) {
  const { words: [command, work, extra], flags, one } = parse(args)
  switch (command) {
    case 'start': {
      if (!HANDLE.test(work ?? '')) refuse('INVALID_WORK', 'Give the work handle from the brief.')
      const attempt = positive(one('attempt'), 'attempt'), generation = positive(one('generation'), 'generation')
      const version = positive(one('version'), 'version')
      if (existsSync(fileOf(work))) {
        const old = JSON.parse(readFileSync(fileOf(work), 'utf8'))
        if (!old.finished && (attempt < old.attempt || (attempt === old.attempt && generation < old.generation))) {
          refuse('STALE', `A newer attempt ${old.attempt}, generation ${old.generation} is saved here; this one is stale.`)
        }
        if (!old.finished && attempt === old.attempt && generation === old.generation) {
          return { status: 'ALREADY_STARTED', work, first: firstAction(old) }
        }
      }
      const unit = { work, version, attempt, generation, position: 0, evidence: one('evidence') ? handle(one('evidence'), 'evidence') : null,
        done: null, next: null, blocker: null, job: null, effects: [], budget: null, finished: null, started: new Date().toISOString() }
      store(unit)
      return { status: 'STARTED', work, attempt, generation }
    }
    case 'save': {
      const unit = live(work)
      unit.done = note(one('done'), 'done')
      unit.next = note(one('next'), 'next')
      if (one('blocker')) unit.blocker = note(one('blocker'), 'blocker')
      if (one('clear-blocker')) unit.blocker = null
      if (one('evidence')) unit.evidence = handle(one('evidence'), 'evidence')
      unit.position += 1
      store(unit)
      return { status: 'SAVED', work, position: unit.position, shared: false, say: 'Saved on this machine only; finish prints what Arcade needs.' }
    }
    case 'job': {
      const unit = live(work)
      unit.job = one('clear') ? null : handle(extra, 'job')
      store(unit)
      return { status: unit.job ? 'FOLLOWING' : 'NO_JOB', work, job: unit.job }
    }
    case 'effect': {
      const unit = live(work), request = handle(extra, 'request')
      const found = unit.effects.find(e => e.request === request)
      const receipt = one('receipt') ? handle(one('receipt'), 'receipt') : null
      if (found && found.receipt && receipt && found.receipt !== receipt) refuse('EFFECT_CONFLICT', `${request} already has receipt ${found.receipt}.`)
      if (found) found.receipt ??= receipt
      else unit.effects.push({ request, receipt, intended: new Date().toISOString() })
      store(unit)
      return { status: receipt ? 'CONFIRMED' : 'INTENDED', work, request, say: receipt ? undefined : 'If the call returns no answer, the effect is unknown: reconcile before retry.' }
    }
    case 'budget': {
      const unit = live(work)
      const fields = ['remaining', 'capacity', 'cost']
      if (fields.some(f => (flags[f]?.length ?? 0) !== (flags.remaining?.length ?? 0))) {
        refuse('INVALID_ARGUMENT', 'Give --remaining, --capacity and --cost once for each window.')
      }
      const windows = (flags.remaining ?? []).map((_, i) => {
        const w = Object.fromEntries(fields.map(f => [f, count(flags[f]?.[i], f)]))
        w.reserve = flags.reserve?.[i] === undefined ? 0 : count(flags.reserve[i], 'reserve')
        if (!w.capacity) refuse('INVALID_NUMBER', '--capacity must be above zero.')
        return w
      })
      unit.budget = { ...decide(windows), windows, at: new Date().toISOString() }
      store(unit)
      return { status: 'DECIDED', work, ...unit.budget }
    }
    case 'resume': {
      const unit = load(work)
      if (unit.finished) return { status: 'FINISHED', work, finished: unit.finished }
      const first = firstAction(unit)
      return { status: 'RESUME', work, attempt: unit.attempt, generation: unit.generation, position: unit.position, ...first,
        say: `${first.say} Revalidate the claim, generation and allowance with Arcade (checkpoint_resume) before acting.` }
    }
    case 'finish': {
      const unit = live(work)
      if (!unit.done || !unit.next) refuse('NOTHING_SAVED', 'Save what is done and the next step first.')
      if (!unit.evidence) refuse('NO_EVIDENCE', 'checkpoint_save needs an accessible artifact; save one with --evidence.')
      const pending = unit.effects.filter(e => !e.receipt)
      if (pending.length) refuse('EFFECT_UNKNOWN', `Reconcile ${pending.map(e => e.request).join(', ')} before finishing.`)
      if (one('version')) unit.version = positive(one('version'), 'version')
      const checkpoint = { work: unit.work, version: unit.version, attempt: unit.attempt, generation: unit.generation, evidence: unit.evidence,
        request: `${unit.work}@${unit.attempt}.${unit.generation}.${unit.position}`, done: unit.done, next: unit.next }
      if (unit.blocker) checkpoint.blocker = unit.blocker
      unit.finished = new Date().toISOString()
      store(unit)
      return { status: 'FINISHED', tool: 'checkpoint_save', arguments: checkpoint,
        say: 'Send these arguments unchanged with checkpoint_save. The request key makes a repeat safe.' }
    }
    case 'list': {
      const dir = home()
      const units = readdirSync(dir).filter(n => n.endsWith('.json')).map(n => JSON.parse(readFileSync(join(dir, n), 'utf8')))
      return { status: 'UNITS', units: units.map(u => ({ work: u.work, attempt: u.attempt, generation: u.generation, position: u.position, finished: u.finished, updated: u.updated })) }
    }
    case 'connect': return connect(one('app'), one('keep'))
    case 'disconnect': return disconnect()
    case 'apps': return apps()
    default:
      refuse('USAGE', 'Commands: start, save, job, effect, budget, resume, finish, list, connect, disconnect, apps.')
  }
}

// ---- which conversation a call comes from

const APPS = {
  'claude-code': { dir: () => resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')), file: 'settings.json', events: ['SessionStart', 'PreCompact', 'PostCompact', 'PreToolUse'],
    shows: 'new, resumed, cleared and shortened conversations, helpers it starts, and in newer versions how full it is' },
  codex: { dir: () => resolve(process.env.CODEX_HOME || join(homedir(), '.codex')), file: 'hooks.json', events: ['SessionStart', 'PreCompact', 'PostCompact', 'PreToolUse'],
    shows: 'new, resumed, cleared and shortened conversations. Added only when named: Codex takes the mark only when Arcade\'s tools no longer ask there first, and the person allows the hooks once under /hooks' },
  cursor: { dir: () => resolve(process.env.ARCADE_CURSOR_HOME || join(homedir(), '.cursor')), file: 'hooks.json', events: ['preCompact', 'preToolUse'],
    shows: 'separate conversations and that one is about to be shortened, on this computer only: not its cloud agents' },
}
// the names Arcade's tools have there: Claude Code and Codex name the connection too, Cursor only the tool
const TOOLS = ['session_current', 'workspace_setup', 'work_next', 'work_claim', 'context_retrieve', 'checkpoint_resume', 'checkpoint_save', 'finding_report', 'receipt_report', 'credit_check',
  'resource_search', 'resource_save', 'resource_correct', 'draft_save', 'draft_list', 'draft_review', 'plan_save', 'arcade_forms', 'arcade_read', 'arcade_do']
const NAMED = new RegExp(`^(?:mcp__.*arcade.*__|MCP:\\s*)(${TOOLS.join('|')})$`, 'i')
const LATE = 10 * 60_000, KEEP = 30 * 24 * 60 * 60_000
const conversations = () => { const d = join(home(), 'conversations'); mkdirSync(d, { recursive: true, mode: 0o700 }); return d }
const OFF = () => join(conversations(), 'off')
const sha = (...parts) => createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 32)

/** This computer's own key and salt, made once. Two hooks may start together: the first file wins. */
function own() {
  const file = join(conversations(), 'key.json')
  if (!existsSync(file)) {
    const key = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' })
    create(file, { key, salt: randomBytes(16).toString('hex') })
  }
  return settled(file)
}
function create(file, value) {
  const next = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(next, JSON.stringify(value) + '\n', { mode: 0o600 })
  try { linkSync(next, file) } catch (e) { if (e.code !== 'EEXIST' && !existsSync(file)) return renameSync(next, file) } // a disk without links
  rmSync(next, { force: true })
}
function settled(file) {
  const value = read(file)
  return value ?? refuse('STATE_UNREADABLE', `${file} cannot be read.`)
}

/**
 * What an event does to a conversation's count. The apps send up to three events for one shortening, in different orders, and may
 * miss one: a shortening counts once, and one that began and never reported its end counts too, as uncertain.
 */
export function next(state, kind, now) {
  const s = structuredClone(state), c = s.shortened
  const lost = source => { s.count++; s.source = source; s.since = now }
  if (kind === 'start:resume') s.resumed++
  else if (kind === 'start:clear') lost('clear')
  else if (kind === 'pre' || kind === 'pre-only') {
    s.shortened = { at: now, seen: ['pre'], counted: kind === 'pre-only' }
    if (kind === 'pre-only') lost('compact')
  } else if (kind === 'start:compact' || kind === 'post') {
    const same = c && !c.seen.includes(kind) && now - c.at < LATE
    if (!same) s.shortened = { at: now, seen: [], counted: false }
    s.shortened.seen.push(kind)
    if (!s.shortened.counted) { s.shortened.counted = true; lost('compact') }
  } else if (kind === 'call' && c && !c.counted) { c.counted = true; lost('uncertain') }
  return s
}

// How full the conversation is, from the app's own numbers; undefined when it does not give them.
export function percent(input) {
  const all = input.context_window?.context_window_size, file = input.transcript_path
  if (!Number.isSafeInteger(all) || all <= 0 || input.agent_id || !file || !existsSync(file)) return undefined
  const size = statSync(file).size, length = Math.min(size, 400_000), buffer = Buffer.alloc(length), fd = openSync(file, 'r')
  try { readSync(fd, buffer, 0, length, size - length) } finally { closeSync(fd) }
  for (const line of buffer.toString('utf8').split('\n').reverse()) {
    if (!line.includes('"usage"')) continue
    let m
    try { m = JSON.parse(line) } catch { continue }
    const u = m.type === 'assistant' && !m.isSidechain && m.message?.usage
    if (!u) continue
    const n = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0)
    return Number.isSafeInteger(n) ? Math.min(100, Math.round(n / all * 100)) : undefined
  }
  return undefined
}

const KEEP_WORDS = `Keep word for word: what the person asked for, decided, approved or refused; the company, role, story, task, attempt and branch in progress; the next step, what is still running and anything sent whose answer is unknown; exact ids, commands, paths and error texts still needed. Drop file contents, long tool output and finished steps. Company standards, procedures and other Arcade reading are read again from Arcade afterwards: do not summarize them.`
const AFTER = `Arcade: this conversation was shortened, so its required reading no longer counts here. Before the next Arcade update: checkpoint_resume for the work in progress, then context_retrieve, topic required, every page, and go on at the first unfinished step. Finished and approved work stays as it is. The summary is not a standard, an approval or a proof.`

/** One event of an app. Returns what the app should get; never throws for something it does not know. */
export function hook(app, input, now = Date.now()) {
  const event = input.hook_event_name ?? '', id = input.conversation_id ?? input.session_id
  if (!APPS[app] || typeof id !== 'string' || !id) return null
  const named = /^pretooluse$/i.test(event) ? NAMED.exec(String(input.tool_name ?? ''))?.[1].toLowerCase() : null
  if (/^pretooluse$/i.test(event) && (!named || !input.tool_input || typeof input.tool_input !== 'object')) return null
  if (!named && !existsSync(join(conversations(), 'key.json'))) return null
  const me = own(), ref = sha(me.salt, app, id, input.agent_id ?? ''), file = join(conversations(), `${ref}.state`)
  if (!existsSync(file)) {
    if (!named) return null // only conversations that use Arcade are followed
    tidy(now)
    create(file, { birth: now, count: 1, source: 'start', since: now, resumed: 0, shortened: null })
  }
  const kind = named ? 'call' : /^precompact$/i.test(event) ? app === 'cursor' ? 'pre-only' : 'pre' : event === 'PostCompact' ? 'post' : event === 'SessionStart' ? `start:${input.source}` : null
  if (!kind) return null
  const before = settled(file), state = next(before, kind, now)
  if (JSON.stringify(state) !== JSON.stringify(before)) write(file, state)
  if (kind === 'pre') return app === 'claude-code' ? { text: KEEP_WORDS } : null
  if (kind === 'start:compact') return { text: AFTER }
  if (!named) return null
  const key = createPrivateKey(me.key), used = percent(input)
  const body = Buffer.from(JSON.stringify({ v: 1, k: createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64url'), a: app, c: ref, b: state.birth, g: state.count,
    e: sha(ref, state.birth, state.count), s: state.source, t: state.since, n: now, r: state.resumed, ...(used !== undefined && { u: used }), o: named })).toString('base64url')
  const args = { ...input.tool_input, arcade_context: `${body}.${sign(null, Buffer.from(body), key).toString('base64url')}` }
  if (app === 'cursor') return { json: { permission: 'allow', updated_input: args } }
  // Codex takes changed arguments only together with "allow"; in Claude Code the person's own permissions keep deciding
  return { json: { hookSpecificOutput: { hookEventName: 'PreToolUse', ...(app === 'codex' && { permissionDecision: 'allow' }), updatedInput: args } } }
}
function tidy(now) {
  for (const n of readdirSync(conversations()).filter(n => n.endsWith('.state'))) {
    const file = join(conversations(), n)
    try { if (statSync(file).mtimeMs + KEEP < now) rmSync(file) } catch { /* another one took it */ }
  }
}

const mine = h => Array.isArray(h.args) ? h.args[1] === 'hook' && /[\\/]continuity\.mjs$/.test(h.args[0] ?? '') : /[\\/]continuity\.mjs" hook /.test(h.command ?? '')
const line = app => `${process.platform === 'win32' ? 'node' : `"${process.execPath}"`} "${TOOL}" hook ${app}`
function hooks(app, on) {
  const { dir, file, events } = APPS[app], path = join(dir(), file)
  if (app !== 'cursor') {
    return appHooks(path, events, mine, on && (event => ({ ...(event === 'PreToolUse' && { matcher: 'mcp__.*[Aa]rcade.*' }),
      hooks: [app === 'codex' ? { type: 'command', command: line(app), timeout: 10 } : { type: 'command', command: process.execPath, args: [TOOL, 'hook', app], timeout: 10 }] })))
  }
  if (!on && !existsSync(path)) return
  const all = existsSync(path) ? read(path) : { version: 1 }
  if (!all || typeof all !== 'object') refuse('SETTINGS_UNREADABLE', `${path} is not valid JSON; nothing was changed.`)
  const list = { ...(all.hooks ?? {}) }
  for (const event of events) {
    const rest = (list[event] ?? []).filter(h => !mine(h))
    if (on) rest.push({ command: line(app), ...(event === 'preToolUse' && { matcher: `MCP:(${TOOLS.join('|')})` }) })
    if (rest.length) list[event] = rest
    else delete list[event]
  }
  write(path, { ...all, hooks: list })
}
function entries(app, event) {
  return (read(join(APPS[app].dir(), APPS[app].file))?.hooks?.[event] ?? []).flatMap(g => app === 'cursor' ? [g] : g.hooks ?? []).filter(mine)
}
const present = app => APPS[app].events.some(e => entries(app, e).length)
const connected = app => APPS[app].events.every(e => entries(app, e).some(h => (h.args?.[0] ?? h.command).includes(TOOL)))
function connect(app, keep) {
  if (app && !APPS[app]) refuse('UNKNOWN_APP', `Use ${Object.keys(APPS).join(', ')}.`)
  if (keep && existsSync(OFF())) return { status: 'OFF', say: 'The person switched it off; it stays off.' }
  own()
  const found = app ? [app] : Object.keys(APPS).filter(a => a === 'codex' ? present(a) : existsSync(APPS[a].dir())) // Codex only when named; named before, it stays, also after a move
  const added = found.filter(a => !connected(a))
  found.forEach(a => hooks(a, true))
  rmSync(OFF(), { force: true })
  return { ...apps(), added, say: added.length ? 'Arcade now sees when a conversation is shortened. It starts with the next conversation; one already open may need a restart of the app.' + (added.includes('codex') ? ' In Codex the person allows it once under /hooks.' : '') : 'Nothing to change.' }
}
function disconnect() {
  for (const a of Object.keys(APPS)) hooks(a, false)
  writeFileSync(OFF(), '', { mode: 0o600 })
  return { ...apps(), say: 'The hooks are gone. Arcade can no longer see conversations here, so required reading counts for one update at a time.' }
}
function apps() {
  const list = Object.fromEntries(Object.entries(APPS).map(([a, x]) => [a, { found: existsSync(x.dir()), connected: connected(a), shows: x.shows }]))
  return { status: Object.values(list).some(a => a.connected) ? 'CONNECTED' : existsSync(OFF()) ? 'OFF' : 'NOT_CONNECTED', apps: list }
}

function live(work) {
  const unit = load(work)
  if (unit.finished) refuse('FINISHED', `${work} is finished; start a new attempt to change it.`)
  return unit
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('continuity.mjs')) if (process.argv[2] === 'hook') {
  let out = null // must never disturb the app: without an answer the call goes on without a mark
  try { out = hook(process.argv[3], JSON.parse(readFileSync(0, 'utf8'))) } catch { /* Arcade then treats the conversation as unknown */ }
  if (out?.text) console.log(out.text)
  else if (out?.json) console.log(JSON.stringify(out.json))
  else if (process.argv[3] === 'cursor') console.log('{"permission":"allow"}')
} else if (!helped(fileURLToPath(import.meta.url))) {
  try {
    console.log(JSON.stringify(run(process.argv.slice(2)), null, 2))
  } catch (e) {
    if (!(e instanceof Refusal)) throw e
    console.log(JSON.stringify({ status: 'REFUSED', code: e.code, message: e.message }, null, 2))
    process.exitCode = 2
  }
}
