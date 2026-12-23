// Keeps one unit of assigned work resumable on this machine (AO-01 save, resume and budget): attempt, done, next step,
// blocker, running job, pending effects and credit reserve. It never sends anything: `finish` prints the arguments
// for Arcade's checkpoint_save, which the person's assistant sends. It stores no prompt, code, log or secret.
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
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { helped, privateDir } from './signin.mjs'

const HANDLE = /^[A-Za-z0-9][A-Za-z0-9_:.@/#-]{0,199}$/ // the same as Arcade's MCP "handle"
const FLOOR = 0.10 // AO-01 pilot floor: stop starting new model work at or below 10% of a reported window
const SECRET = [/-----BEGIN [A-Z ]*PRIVATE KEY/, /\b(ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}/, /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/, /\bxox[abpr]-[A-Za-z0-9-]{10,}/, /\b(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/i]

class Refusal extends Error {
  constructor(code, message) { super(message); this.code = code }
}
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
    const name = args[i].slice(2), flag = ['clear', 'clear-blocker'].includes(name)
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
    default:
      refuse('USAGE', 'Commands: start, save, job, effect, budget, resume, finish, list.')
  }
}
function live(work) {
  const unit = load(work)
  if (unit.finished) refuse('FINISHED', `${work} is finished; start a new attempt to change it.`)
  return unit
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('continuity.mjs')) if (!helped(fileURLToPath(import.meta.url))) {
  try {
    console.log(JSON.stringify(run(process.argv.slice(2)), null, 2))
  } catch (e) {
    if (!(e instanceof Refusal)) throw e
    console.log(JSON.stringify({ status: 'REFUSED', code: e.code, message: e.message }, null, 2))
    process.exitCode = 2
  }
}
