// Shared by logger.mjs and credentials.mjs: sign in through the person's browser, keep the sign-in alive, and small file helpers.
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join, resolve } from 'node:path'

export class Refusal extends Error {
  constructor(code, message) { super(message); this.code = code }
}
export const refuse = (code, message) => { throw new Refusal(code, message) }

export const real = path => { try { return realpathSync(path) } catch { return resolve(path) } }
export const read = file => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null } }
export function put(file, text) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const next = `${file}.${process.pid}.tmp`
  writeFileSync(next, text, { mode: 0o600 })
  renameSync(next, file)
}
export const write = (file, value) => put(file, JSON.stringify(value, null, 2) + '\n')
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
