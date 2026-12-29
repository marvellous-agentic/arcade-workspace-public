// Shared by logger.mjs and credentials.mjs: sign in through the person's browser, keep the sign-in alive, and small file helpers.
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'

export class Refusal extends Error {
  constructor(code, message) { super(message); this.code = code }
}
export const refuse = (code, message) => { throw new Refusal(code, message) }

export const real = path => { try { return realpathSync(path) } catch { return resolve(path) } }
/** Answers `help` with the comment at the top of the tool, so nobody has to read its code. */
export function helped(tool) {
  if (!['help', '--help', '-h'].includes(process.argv[2])) return false
  const lines = readFileSync(tool, 'utf8').split(/\r?\n/)
  console.log(lines.slice(0, lines.findIndex(l => !l.startsWith('//'))).map(l => l.replace(/^\/\/ ?/, '')).join('\n'))
  return true
}
export const read = file => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null } }
/** Whether the workspace's files sit directly in the person's folder, with Git's data in .arcade/git. */
export const upIn = folder => existsSync(join(folder, '.arcade', 'git', 'HEAD'))
/**
 * The folder the person opened for this work: the workspace itself when its files sit there, else the one that holds it. Null when that is a folder for
 * everything, such as the home folder, Desktop or Documents, where Arcade's instructions and prompt log do not belong.
 */
export function workingFolder(workspace) {
  if (upIn(workspace)) return real(workspace)
  const folder = dirname(real(workspace)), home = real(homedir())
  const everything = dirname(folder) === folder || home === folder || home.startsWith(folder.endsWith(sep) ? folder : folder + sep)
    || /^(desktop|documents|downloads|public|onedrive.*|dropbox|google ?drive|my drive|icloud drive|com~apple~clouddocs)$/i.test(basename(folder))
  return everything ? null : folder
}
export function put(file, text) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const next = `${file}.${process.pid}.tmp`
  writeFileSync(next, text, { mode: 0o600 })
  again(() => renameSync(next, file))
}

// ---- Windows: modes mean nothing there, programs may be .cmd files, and antivirus may hold a file for a moment

const WINDOWS = process.platform === 'win32'
export const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
/** Runs `work` again a few times when Windows reports the file busy (antivirus, indexing, an open editor). */
export function again(work, tries = 5) {
  for (let i = 1; ; i++) {
    try { return work() } catch (e) {
      if (i >= tries || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code) || !WINDOWS) throw e
      pause(300 * i)
    }
  }
}
// Windows' own programs by full path: Git Bash puts its own whoami first on PATH
export const system32 = name => join(process.env.SystemRoot || 'C:\\Windows', 'System32', `${name}.exe`)
let sid
/** The signed-in person's security id (S-1-5-...), which works whatever letters their user name has; null off Windows. */
export function personSid() {
  if (!WINDOWS) return null
  if (sid === undefined) sid = /"(S-1-[\d-]+)"/.exec(spawnSync(system32('whoami'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }).stdout ?? '')?.[1] ?? null
  return sid
}
const owned = new Set()
/**
 * On Windows, keeps a folder of private files to the person (and the operating system, which needs it for backup and
 * scanning): inherited access is removed and files made inside it inherit the same. Elsewhere mode 700 does this.
 */
export function privateDir(dir) {
  if (!WINDOWS || owned.has(dir) || !personSid()) return dir
  owned.add(dir)
  const icacls = (...args) => spawnSync(system32('icacls'), [dir, ...args, '/q'], { windowsHide: true })
  icacls('/inheritance:r', '/grant:r', `*${personSid()}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F')
  // an administrator's new folders are owned by, and grant, the Administrators group: make them the person's alone
  icacls('/setowner', `*${personSid()}`)
  icacls('/remove:g', '*S-1-5-32-544')
  return dir
}
/**
 * How to start a program by name on this computer: unchanged off Windows. On Windows it is found through PATH and
 * PATHEXT, and a .cmd or .bat file (npm, mvn, gradle) runs through cmd.exe, which Node does not do by itself.
 */
export function startable(command, args) {
  if (!WINDOWS) return { file: command, args, options: {} }
  const exts = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
  const names = extname(command) && exts.some(e => e.toLowerCase() === extname(command).toLowerCase()) ? [command] : exts.map(e => command + e)
  const places = isAbsolute(command) || /[\\/]/.test(command) ? [''] : (process.env.PATH || process.env.Path || '').split(delimiter).filter(Boolean)
  const found = places.flatMap(p => names.map(n => p ? join(p, n) : n)).find(f => existsSync(f)) ?? command
  if (!/\.(cmd|bat)$/i.test(found)) return { file: found, args, options: {} }
  const quote = a => /^[\w./:=@+,-]+$/.test(String(a)) ? String(a) : `"${String(a).replace(/"/g, '""')}"`
  return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${[found, ...args].map(quote).join(' ')}"`], options: { windowsVerbatimArguments: true } }
}
export const write = (file, value) => put(file, JSON.stringify(value, null, 2) + '\n')
/**
 * Puts this workspace's hooks for some events in an app's settings file ({hooks: {Event: [{matcher?, hooks: [...]}]}}, as Claude Code
 * and Codex read it), or takes them out. `ours` tells them from the person's own, which stay as they are.
 */
export function appHooks(path, events, ours, entries) {
  let file = path
  if (existsSync(file)) file = realpathSync(file)
  else if (!entries) return
  const all = existsSync(file) ? read(file) : {}
  if (!all || typeof all !== 'object' || Array.isArray(all)) refuse('SETTINGS_UNREADABLE', `${file} is not valid JSON; nothing was changed.`)
  const hooks = { ...(all.hooks ?? {}) }
  for (const event of events) {
    const rest = (hooks[event] ?? []).map(g => ({ ...g, hooks: (g.hooks ?? []).filter(h => !ours(h)) })).filter(g => g.hooks.length)
    if (entries) rest.push(entries(event))
    if (rest.length) hooks[event] = rest
    else delete hooks[event]
  }
  const { hooks: _, ...others } = all
  const next = Object.keys(hooks).length ? { ...others, hooks } : others
  if (JSON.stringify(next) !== JSON.stringify(all)) write(file, next)
}
// Private state never lives where Git could pick it up.
export function outside(dir) {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) refuse('STATE_IN_REPOSITORY', `This must stay outside every repository; ${at} is one.`)
    if (dirname(at) === at) return
  }
}
// One process at a time. Returns the release, or null when another one is working.
export function lock(file) {
  if (existsSync(file) && Date.now() - statSync(file).mtimeMs > 10 * 60_000) rmSync(file, { force: true })
  try { closeSync(openSync(file, 'wx', 0o600)) } catch { return null }
  return () => rmSync(file, { force: true })
}

export const call = (url, options) => fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(20_000) })
const form = values => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values) })

export function browse(url) {
  if (process.env.ARCADE_NO_BROWSER) return
  const [program, ...args] = process.platform === 'darwin' ? ['open', url] : process.platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler', url] : ['xdg-open', url]
  spawn(program, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref()
}

const tokens = t => ({ access: t.access_token, refresh: t.refresh_token, until: Date.now() + t.expires_in * 1000 })
// A refresh token works once and a second use ends the sign-in, so callers hold a lock.
export async function renewed(account, renew, save) {
  if (!renew && account.access && account.until > Date.now() + 60_000) return account.access
  const r = await call(`${account.arcade}/v1/oauth/token`, form({ grant_type: 'refresh_token', refresh_token: account.refresh, client_id: account.client }))
  if (r.status === 400 || r.status === 401) refuse('SIGN_IN_AGAIN', 'The sign-in ended; run it again.')
  if (!r.ok) refuse('NOT_SENT', `Arcade answered ${r.status}; try again later.`)
  Object.assign(account, tokens(await r.json()))
  save(account)
  return account.access
}

// The origin of an Arcade address: https, or http on this computer only.
export function address(arcade) {
  let url
  try { url = new URL(arcade) } catch { refuse('INVALID_ADDRESS', 'Give --arcade with the address of your Arcade.') }
  if (url.protocol !== 'https:' && !(['localhost', '127.0.0.1'].includes(url.hostname) && url.protocol === 'http:')) refuse('INVALID_ADDRESS', 'Arcade must be reached over https.')
  return url.origin
}

// Asks for exactly one scope. The person answers in the browser; `stays` says what a refusal leaves unchanged.
export async function signIn({ arcade, scope, name, stays }) {
  const base = address(arcade), state = randomBytes(24).toString('base64url'), verifier = randomBytes(48).toString('base64url')
  let answer
  const answered = new Promise(done => { answer = done })
  const server = createServer((request, response) => {
    const q = new URL(request.url, 'http://127.0.0.1')
    if (q.pathname !== '/callback' || q.searchParams.get('state') !== state) { response.writeHead(404).end(); return }
    const code = q.searchParams.get('code')
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' })
      .end(code ? 'Thank you. You can close this page and return to your agent.' : `${stays} You can close this page.`)
    answer(code)
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const timer = setTimeout(() => answer(undefined), 5 * 60_000)
  try {
    const redirect = `http://127.0.0.1:${server.address().port}/callback`
    const made = await call(`${base}/v1/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: name, redirect_uris: [redirect] }) }).catch(() => refuse('NOT_REACHED', 'Arcade could not be reached.'))
    if (made.status !== 201) refuse('NOT_AVAILABLE', `This Arcade does not offer sign-in for tools (${made.status}).`)
    const client = (await made.json()).client_id
    const ask = `${base}/v1/oauth/authorize?` + new URLSearchParams({ response_type: 'code', client_id: client, redirect_uri: redirect, state,
      scope, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') })
    console.error(`Read and answer the question in your browser:\n${ask}`)
    browse(ask)
    const code = await answered
    if (code === undefined) refuse('NO_ANSWER', `Nobody answered within 5 minutes. ${stays}`)
    if (!code) refuse('DECLINED', `The person declined. ${stays} Continue the setup without it.`)
    const t = await call(`${base}/v1/oauth/token`, form({ grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: client, code_verifier: verifier }))
    if (!t.ok) refuse('SIGN_IN_FAILED', `Arcade refused the sign-in (${t.status}).`)
    return { arcade: base, client, ...tokens(await t.json()) }
  } finally { clearTimeout(timer); server.close(); server.closeAllConnections() }
}
