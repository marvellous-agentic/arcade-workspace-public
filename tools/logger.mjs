// Records what a person asks their agent and the tokens it used, on this machine, and sends both to Arcade.
// It runs only after the person signs in and allows it in the browser, and only for agents working in this workspace.
//
//   node tools/logger.mjs install --arcade <https URL> [--folder DIR]   (repeat --folder for work kept elsewhere)
//   node tools/logger.mjs status
//   node tools/logger.mjs send
//   node tools/logger.mjs off
//
// Claude Code calls `hook` after each prompt and each answer. Kept: the prompt with code and credentials taken out,
// time, project folder name, work handle, model and token counts. Never kept: the agent's answers, files or full paths.
// Local records live in ARCADE_LOG_HOME, else ~/.arcade/logs, owner-only, for 30 days. Unknown token counts stay null.
//
// When the company switched the person on for some days (Agent logs in Arcade), it also sends what the agent did for each prompt of those
// days: tools/agentlog.mjs says what is kept. Cursor and Grok Build, Codex and Claude Code call `agent` after an answer. It asks Arcade
// first, and reads nothing while the person is not switched on. No copy stays here.
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, isAbsolute, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chatFile, turns } from './agentlog.mjs'
import { address, appHooks, call, helped, lock, outside, privateDir, read, real, Refusal, refuse, renewed, signIn, upIn, workingFolder, write } from './signin.mjs'

const TOOL = fileURLToPath(import.meta.url)
const DAY = 86_400_000, KEEP_DAYS = 30, MAX_PROMPT = 20_000, BATCH = 20
const EVENTS = ['UserPromptSubmit', 'Stop'], WAIT = Number(process.env.ARCADE_LOG_WAIT ?? 2000) // the app writes its last lines a moment later
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// ---- what may be kept

const GONE = '[removed]'
const RULES = [
  [/<system-reminder>[\s\S]*?(<\/system-reminder>|$)/g, ''],
  [/<pasted_content[^>]*>[\s\S]*?(<\/pasted_content[^>]*>|$)/g, '[pasted text removed]'],
  [/(```|~~~)[\s\S]*?(\1|$)/g, '[code removed]'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, GONE],
  [/\b(gh[a-z]|github_pat|glpat|sk|pk|rk|whsec|arc|arc_at|arc_rt)[_-][A-Za-z0-9_-]{16,}/g, GONE],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, GONE],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, GONE],
  [/\bxox[a-z]-[A-Za-z0-9-]{10,}/g, GONE],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]*)?/g, GONE],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${GONE}`],
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, `$1${GONE}@`],
  [/((?:pass(?:word|wd|code|phrase)?|pwd|secret|token|credential|api[ _-]?key|access[ _-]?key|private[ _-]?key|client[ _-]?secret|pin|otp)["']?\s*(?:[:=]|\bis\b)\s*)("[^"\n]*"|'[^'\n]*'|\S+)/gi, `$1${GONE}`],
  [/\b(?:\d[ -]?){13,19}\b/g, GONE], // card and account numbers
  [/\b\d{3}-\d{2}-\d{4}\b/g, GONE],
  [/\b(?=[A-Za-z0-9+/_=-]*[A-Z])(?=[A-Za-z0-9+/_=-]*[a-z])(?=[A-Za-z0-9+/_=-]*\d)[A-Za-z0-9+/_=-]{32,}/g, GONE], // long random text
]
export function clean(prompt) {
  let text = String(prompt)
  for (const [pattern, to] of RULES) text = text.replace(pattern, to)
  text = text.trim()
  return text.length > MAX_PROMPT ? `${text.slice(0, MAX_PROMPT - 20)} [shortened]` : text
}

// ---- files on this machine

function home() {
  const dir = resolve(process.env.ARCADE_LOG_HOME || join(homedir(), '.arcade', 'logs'))
  outside(dir)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return privateDir(dir)
}
const accountFile = () => join(home(), 'account.json')
const noteFile = () => join(home(), 'note.json')
const sessionFile = id => join(home(), 'sessions', `${id}.json`)
const days = () => readdirSync(home()).filter(n => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort()
function* records() {
  for (const day of days()) {
    for (const name of readdirSync(join(home(), day)).filter(n => n.endsWith('.json'))) {
      const file = join(home(), day, name), record = read(file)
      if (record) yield { file, record }
    }
  }
}
export function prune(now = Date.now()) {
  for (const day of days()) if (Date.parse(day) + (KEEP_DAYS + 1) * DAY <= now) rmSync(join(home(), day), { recursive: true })
  for (const sessions of [join(home(), 'sessions'), join(home(), 'chats')]) if (existsSync(sessions)) {
    for (const n of readdirSync(sessions)) if (statSync(join(sessions, n)).mtimeMs + KEEP_DAYS * DAY < now) rmSync(join(sessions, n))
  }
}

// ---- the agent app's hook

const inside = (folder, path) => {
  const r = relative(real(folder), real(path))
  return r === '' || (!isAbsolute(r) && r !== '..' && !r.startsWith(`..${sep}`))
}
// Work here is the workspace, folders the person named, and the folder that holds the workspace when the agent is opened
// exactly there; other folders beside the workspace are not recorded.
const working = (account, cwd) => !!account.beside && real(cwd) === account.beside
const recorded = (account, cwd) => working(account, cwd) || account.folders.some(f => inside(f, cwd))
function project({ folders, beside }, cwd) {
  if (!folders.some(f => inside(f, cwd))) return basename(beside)
  const root = folders.filter(f => inside(f, cwd)).sort((a, b) => b.length - a.length)[0] // the closest one
  const parts = relative(real(root), real(cwd)).split(sep).filter(Boolean)
  return (parts[0] === 'development' ? parts[1] : parts[0]) ?? basename(real(root))
}
// The one unfinished unit of tools/continuity.mjs, when there is exactly one; never a guess between several.
function currentWork() {
  const dir = resolve(process.env.ARCADE_STATE_HOME || join(homedir(), '.arcade', 'continuity'))
  if (!existsSync(dir)) return null
  const open = readdirSync(dir).filter(n => n.endsWith('.json')).map(n => read(join(dir, n))).filter(u => u && !u.finished)
  return open.length === 1 ? open[0].work : null
}
const size = file => { try { return statSync(file).size } catch { return 0 } }

function hook(input) {
  const account = read(accountFile())
  if (!account || !input.cwd || !recorded(account, input.cwd)) return null
  if (!/^[\w-]{1,100}$/.test(input.session_id ?? '')) return null
  if (input.hook_event_name === 'UserPromptSubmit') {
    if (/^\s*<task-notification>/.test(input.prompt ?? '')) return null // the app speaking, not the person
    const now = new Date(), id = UUID.test(input.prompt_id ?? '') ? input.prompt_id.toLowerCase() : randomUUID()
    const file = join(home(), now.toISOString().slice(0, 10), `${id}.json`)
    if (existsSync(file)) return null
    const at = size(input.transcript_path), before = read(sessionFile(input.session_id))
    const previous = before && read(before.file)
    if (previous) write(before.file, { ...previous, local: { ...previous.local, end: at } })
    write(file, { id, app: 'claude-code', session: input.session_id, project: project(account, input.cwd).slice(0, 100), work: currentWork(),
      prompt: clean(input.prompt ?? '') || '[empty]', prompted_at: now.toISOString(), model: null, tokens: null,
      local: { transcript: input.transcript_path ?? null, start: at, end: null, answered: false, sent: null } })
    write(sessionFile(input.session_id), { file })
    prune()
    return null
  }
  if (input.hook_event_name === 'Stop') {
    // The transcript is written a moment later, so a separate process counts and sends; the agent never waits.
    spawn(process.execPath, [TOOL, 'settle', input.session_id], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
    const note = read(noteFile()), today = new Date().toISOString().slice(0, 10)
    if (note?.code === 'SIGN_IN_AGAIN' && note.shown !== today) {
      write(noteFile(), { ...note, shown: today })
      return { systemMessage: `Arcade prompt log: sign-in ended, so records stay on this machine. Run: node "${TOOL}" install --arcade ${account.arcade}` }
    }
  }
  return null
}

// Claude Code's transcript has no promised format. Anything unexpected leaves the counts unknown, never zero.
export function usage(file, start, end) {
  const length = (end ?? size(file)) - start
  if (!file || length <= 0) return null
  const buffer = Buffer.alloc(length), fd = openSync(file, 'r')
  let got = 0
  try { for (let n; got < length && (n = readSync(fd, buffer, got, length - got, start + got)) > 0;) got += n } finally { closeSync(fd) }
  const answers = new Map() // one answer is written on several lines, each with the same usage
  for (const line of buffer.toString('utf8', 0, got).split('\n')) {
    if (!line.includes('"usage"')) continue
    let m
    try { m = JSON.parse(line) } catch { continue }
    if (m.type === 'assistant' && m.message?.id && m.message.usage && m.message.model !== '<synthetic>') answers.set(m.message.id, m.message)
  }
  if (!answers.size) return null
  const tokens = { input: 0, output: 0, cache_write: 0, cache_read: 0 }, models = {}
  for (const { usage: u, model } of answers.values()) {
    const n = [u.input_tokens, u.output_tokens, u.cache_creation_input_tokens ?? 0, u.cache_read_input_tokens ?? 0]
    if (!n.every(Number.isSafeInteger)) return null
    ;['input', 'output', 'cache_write', 'cache_read'].forEach((k, i) => { tokens[k] += n[i] })
    models[model] = (models[model] ?? 0) + n[1] + 1
  }
  return { tokens, model: Object.entries(models).sort((a, b) => b[1] - a[1])[0][0] }
}
function count(file, record) {
  let found = null
  try { found = usage(record.local.transcript, record.local.start, record.local.end) } catch { /* unknown */ }
  const next = { ...record, ...(found ?? {}), local: { ...record.local, answered: true } }
  write(file, next)
  return next
}

// ---- sending

const payload = ({ local, ...record }) => record
const digest = record => createHash('sha256').update(JSON.stringify(payload(record))).digest('hex')
async function access(account, renew) {
  return renewed(account, renew, a => write(accountFile(), a))
}
async function post(account, batch) {
  const body = JSON.stringify({ records: batch.map(b => payload(b.record)) })
  for (const renew of [false, true]) {
    const r = await call(`${account.arcade}/v1/engineering/prompt-logs`, { method: 'POST', body,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await access(account, renew)}` } })
    if (r.status === 401 && !renew) continue
    if (r.status === 401 || r.status === 403) refuse('SIGN_IN_AGAIN', 'The sign-in ended; run install again.')
    return r.status
  }
}
/** The sign-in renews itself with a key that works once, so only one process sends at a time; another waits a moment. */
async function free() {
  for (let i = 0; i < 40; i++) {
    const release = lock(join(home(), 'send.lock'))
    if (release) return release
    await new Promise(done => setTimeout(done, 500))
  }
  return null
}
async function send() {
  const account = read(accountFile())
  if (!account) refuse('NOT_INSTALLED', 'Run install first.')
  const release = await free()
  if (!release) return { status: 'ALREADY_SENDING' }
  try {
    const waiting = []
    for (let { file, record } of records()) {
      const { answered, end, sent } = record.local
      if (!answered && (end !== null || Date.now() - Date.parse(record.prompted_at) > DAY)) record = count(file, record) // stopped by the person
      if (record.local.answered && sent !== digest(record) && sent !== 'refused') waiting.push({ file, record })
    }
    let sent = 0, refused = 0
    const mark = (b, value) => write(b.file, { ...b.record, local: { ...b.record.local, sent: value } })
    for (let i = 0; i < waiting.length; i += BATCH) {
      let groups = [waiting.slice(i, i + BATCH)]
      while (groups.length) {
        const group = groups.shift(), status = await post(account, group)
        if (status === 200) { group.forEach(b => mark(b, digest(b.record))); sent += group.length }
        else if ((status === 400 || status === 422) && group.length > 1) groups = group.map(b => [b]) // one bad record must not hold the rest
        else if (status === 400 || status === 422) { mark(group[0], 'refused'); refused++ }
        else refuse('NOT_SENT', `Arcade answered ${status}; the records stay here and go next time.`)
      }
    }
    rmSync(noteFile(), { force: true })
    return { status: 'SENT', sent, refused }
  } catch (e) {
    const code = e instanceof Refusal ? e.code : 'NOT_SENT'
    write(noteFile(), { ...(read(noteFile()) ?? {}), code, at: new Date().toISOString() })
    throw e instanceof Refusal ? e : new Refusal(code, 'Arcade could not be reached; the records stay here and go next time.')
  } finally { release() }
}
async function settle(session) {
  if (!/^[\w-]{1,100}$/.test(session ?? '')) return
  await new Promise(done => setTimeout(done, WAIT))
  const at = read(sessionFile(session)), record = at && read(at.file)
  if (record) count(at.file, record)
  return send()
}

// ---- what the agent did, for a person who is switched on

const SENDS = 'agent.log', CHATS = 10
const allowed = account => (account?.scope ?? '').split(' ').includes(SENDS)
const chatNote = (app, id) => join(home(), 'chats', `${createHash('sha256').update(`${app}\n${id}`).digest('hex').slice(0, 32)}.json`)
/** Where the agent was opened: Cursor gives the folders of its window with a slash before the drive letter on Windows */
const opened = input => String(input.cwd || input.workspace_roots?.[0] || '').replace(/^\/(?=[A-Za-z]:)/, '')

/** After an answer: hands over to a separate process, so the agent never waits. */
function agentHook(app, input) {
  const account = read(accountFile()), id = input.conversation_id ?? input.session_id, cwd = opened(input)
  if (!APPS[app] || !allowed(account) || !cwd || !recorded(account, cwd) || !/^[\w-]{1,100}$/.test(id ?? '')) return
  const job = Buffer.from(JSON.stringify({ app, id, cwd, file: input.transcript_path ?? null, at: new Date().toISOString() })).toString('base64url')
  spawn(process.execPath, [TOOL, 'chat', job], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
}
async function ask(account, path, options = {}) {
  for (const renew of [false, true]) {
    const r = await call(`${account.arcade}/v1/engineering/agent-logs${path}`, { ...options, headers: { 'content-type': 'application/json', authorization: `Bearer ${await access(account, renew)}` } })
    if (r.status !== 401 || renew) return r
  }
}
async function chat(job) {
  const { app, id, cwd, file, at } = JSON.parse(Buffer.from(job, 'base64url').toString('utf8'))
  await new Promise(done => setTimeout(done, WAIT))
  const account = read(accountFile())
  if (!allowed(account) || !recorded(account, cwd)) return { status: 'OFF' }
  const release = await free()
  if (!release) return { status: 'ALREADY_SENDING' }
  try {
    const r = await ask(account, '/setting')
    if (r.status === 401 || r.status === 403) refuse('SIGN_IN_AGAIN', 'The sign-in ended; run install again.')
    const on = r.ok ? await r.json() : null
    if (!on?.recorded) return { status: 'NOT_RECORDED' }
    const from = Math.max(Date.parse(on.from), Date.parse(account.since)) - 60_000, until = Date.parse(on.until) // the apps write whole minutes
    const at_ = chatFile(app, id, file)
    if (!at_) return { status: 'NO_CHAT_FILE' }
    const note = chatNote(app, id), known = read(note) ?? {}, mark = x => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16)
    const waiting = turns({ app, conversation: id, file: at_, project: project(account, cwd).slice(0, 100), clean, last: at })
      .map(x => known[x.id]?.at ? { ...x, prompted_at: known[x.id].at } : x) // a prompt keeps the time it was first sent with
      .filter(x => Date.parse(x.prompted_at) >= from && Date.parse(x.prompted_at) <= until && known[x.id]?.sent !== mark(x))
      .map(x => Date.parse(x.prompted_at) < Date.parse(on.from) ? { ...x, prompted_at: on.from } : x)
    let sent = 0
    for (let i = 0; i < waiting.length; i += CHATS) {
      for (let groups = [waiting.slice(i, i + CHATS)]; groups.length;) {
        const group = groups.shift(), a = await ask(account, '', { method: 'POST', body: JSON.stringify({ records: group }) })
        if (!a.ok && a.status < 500 && group.length > 1) { groups = group.map(x => [x]); continue } // one bad record must not hold the rest
        if (!a.ok && ![400, 422].includes(a.status)) return { status: 'NOT_SENT', sent }
        for (const x of group) known[x.id] = { at: x.prompted_at, sent: mark(x) }
        write(note, known)
        if (a.ok) sent += group.length
      }
    }
    return { status: 'SENT', sent }
  } finally { release() }
}

// The end of an answer in each app; Claude Code and Codex keep their entries in the same form.
const APPS = {
  'claude-code': { dir: () => dirname(settingsFile()), file: 'settings.json', event: 'Stop' },
  codex: { dir: () => resolve(process.env.CODEX_HOME || join(homedir(), '.codex')), file: 'hooks.json', event: 'Stop' },
  cursor: { dir: () => resolve(process.env.ARCADE_CURSOR_HOME || join(homedir(), '.cursor')), file: 'hooks.json', event: 'stop' },
}
const chatOurs = h => Array.isArray(h.args) ? h.args[1] === 'agent' && /[\\/]logger\.mjs$/.test(h.args[0] ?? '') : /[\\/]logger\.mjs" agent /.test(h.command ?? '')
const chatLine = app => `${process.platform === 'win32' ? 'node' : `"${process.execPath}"`} "${TOOL}" agent ${app}`
function chatHooks(on) {
  for (const [app, { dir, file, event }] of Object.entries(APPS)) {
    const path = join(dir(), file)
    if (on ? !existsSync(dir()) : !existsSync(path)) continue
    if (app !== 'cursor') { appHooks(path, [event], chatOurs, on && (() => ({ hooks: [app === 'codex' ? { type: 'command', command: chatLine(app), timeout: 10 } : { type: 'command', command: process.execPath, args: [TOOL, 'agent', app], timeout: 10 }] }))); continue }
    const all = existsSync(path) ? read(path) : { version: 1 }
    if (!all || typeof all !== 'object') refuse('SETTINGS_UNREADABLE', `${path} is not valid JSON; nothing was changed.`)
    const hooks = { ...(all.hooks ?? {}) }, rest = (hooks[event] ?? []).filter(h => !chatOurs(h))
    if (on) rest.push({ command: chatLine(app) })
    if (rest.length) hooks[event] = rest
    else delete hooks[event]
    const next = { ...all, hooks }
    if (JSON.stringify(next) !== JSON.stringify(all)) write(path, next)
  }
}

// ---- install, status, off

const settingsFile = () => join(resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')), 'settings.json')
const ours = h => Array.isArray(h.args) && h.args.length === 2 && h.args[1] === 'hook' && /[\\/]logger\.mjs$/.test(h.args[0])
const settings = on => appHooks(settingsFile(), EVENTS, ours, on && (() => ({ hooks: [{ type: 'command', command: process.execPath, args: [TOOL, 'hook'], timeout: 10 }] })))
const hooked = () => EVENTS.every(e => (read(settingsFile())?.hooks?.[e] ?? []).some(g => (g.hooks ?? []).some(h => ours(h) && existsSync(h.args[0]))))

// In the person's folder: its development, and the folder itself when the agent is opened there; their other folders are not recorded.
const HOME = dirname(dirname(TOOL))
const place = () => upIn(HOME) ? join(HOME, 'development') : HOME
/** After the workspace moved up into the person's folder: the same coverage and permission, at the new place. */
function moved(from) {
  const account = read(accountFile())
  if (!account || !upIn(HOME)) return { status: account ? 'NOT_NEEDED' : 'OFF' }
  const was = join(real(dirname(resolve(from ?? HOME))), basename(from ?? HOME)) // the old folder itself may be gone
  const folders = account.folders.filter(f => f !== was)
  if (folders.length === account.folders.length) return { status: 'NOT_NEEDED' } // it records another workspace
  write(accountFile(), { ...account, folders: [...new Set([real(place()), ...folders])], beside: workingFolder(HOME) })
  if (EVENTS.some(e => (read(settingsFile())?.hooks?.[e] ?? []).some(g => (g.hooks ?? []).some(ours)))) settings(true)
  if (allowed(account)) chatHooks(true)
  return { status: 'MOVED' }
}

async function install(arcade, extra) {
  address(arcade)
  const folders = [place(), ...extra].map(f => existsSync(f) ? realpathSync(f) : refuse('NO_FOLDER', `${f} does not exist.`))
  const beside = workingFolder(HOME)
  if (beside) console.error(`Also recorded: prompts typed in an agent opened in ${beside}.`)
  home()
  const account = await signIn({ arcade, scope: `prompt.write ${SENDS}`, name: 'Arcade prompt log', stays: 'The prompt log stays off.' })
  write(accountFile(), { ...account, scope: `prompt.write ${SENDS}`, folders: [...new Set(folders)], beside, since: new Date().toISOString() })
  settings(true)
  chatHooks(true)
  rmSync(noteFile(), { force: true })
  return { status: 'INSTALLED', folders, beside, say: 'New conversations are recorded; one that is already open may start only after a restart. Only prompts typed in these folders are recorded, and in the folder named beside when the agent is opened there. What the agent does is sent only on the days the company switched this person on; Arcade shows them. In Codex the person allows the new hook once: it shows it for review, or type /hooks. Run off to stop.' }
}
function status() {
  const account = read(accountFile())
  let waiting = 0, kept = 0
  for (const { record } of records()) { kept++; if (record.local.sent !== digest(record)) waiting++ }
  return { status: account && hooked() ? 'ON' : 'OFF', arcade: account?.arcade ?? null, folders: account?.folders ?? [], beside: account?.beside ?? null, kept, waiting, agent: allowed(account) ? 'WHEN_SWITCHED_ON' : 'OFF', problem: read(noteFile())?.code ?? null }
}
function off() {
  settings(false)
  chatHooks(false)
  for (const name of [...days(), 'sessions', 'chats', 'account.json', 'note.json', 'send.lock']) rmSync(join(home(), name), { recursive: true, force: true })
  return { status: 'OFF', say: 'Recording stopped and the local records are deleted. To end its access too, revoke "MCP: Arcade prompt log" under your delegations in Arcade.' }
}

async function main([command, ...rest]) {
  if (command === 'hook') { // must never disturb the agent: no output on problems, always success
    try {
      const out = hook(JSON.parse(readFileSync(0, 'utf8')))
      if (out) console.log(JSON.stringify(out))
    } catch (e) { try { write(noteFile(), { code: 'HOOK_FAILED', detail: e.code ?? e.name, at: new Date().toISOString() }) } catch { /* nothing left to do */ } }
    return
  }
  if (command === 'agent') { // the same: always success, and Cursor expects an answer
    try { agentHook(rest[0], JSON.parse(readFileSync(0, 'utf8'))) } catch { /* the agent goes on */ }
    if (rest[0] === 'cursor') console.log('{}')
    return
  }
  if (command === 'chat') { try { const done = await chat(rest[0]); if (process.env.ARCADE_LOG_SAY) console.log(JSON.stringify(done)) } catch (e) { if (e.code === 'SIGN_IN_AGAIN') write(noteFile(), { code: e.code, at: new Date().toISOString() }) } return }
  if (command === 'settle') { try { await settle(rest[0]) } catch { /* kept in note.json */ } return }
  const flags = { arcade: [], folder: [] }
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i].replace(/^--/, '')
    if (!flags[name] || rest[i + 1] === undefined) refuse('INVALID_ARGUMENT', `Unknown or empty argument ${rest[i]}.`)
    flags[name].push(rest[i + 1])
  }
  const run = { install: () => install(flags.arcade.at(-1), flags.folder), moved: () => moved(flags.folder[0]), status, send, off }[command]
  console.log(JSON.stringify(await (run ?? (() => refuse('USAGE', 'Commands: install, status, send, off.')))(), null, 2))
}
if (process.argv[1] && real(process.argv[1]) === real(TOOL) && !helped(TOOL)) {
  main(process.argv.slice(2)).catch(e => {
    if (!(e instanceof Refusal)) throw e
    console.log(JSON.stringify({ status: 'REFUSED', code: e.code, message: e.message }, null, 2))
    process.exitCode = 2
  })
}
