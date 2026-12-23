// The team's credentials on this computer. An agent names what is needed; the person types the value in a window this
// program opens, never in the chat. Files hold values encrypted for this computer only; a program gets them when it runs.
//
//   node tools/credentials.mjs connect --arcade <https URL>
//   node tools/credentials.mjs sync | status | off
//   node tools/credentials.mjs define --env local|staging|prod KEY --for "what it is for" [--how "how to get it"]
//        KEY in small letters, such as kpay.test-password
//   node tools/credentials.mjs fill --env ENV [KEY ...]           opens the window; without keys, everything still empty
//   node tools/credentials.mjs run --env ENV NAME=KEY ... -- command [arguments]
//   node tools/credentials.mjs share                              gives production values to people named later
//   node tools/credentials.mjs recovery | recover                 the offline key for when every production computer is lost
//
// credentials/<env>.yaml: names, purposes and encrypted values. The private key is in ~/.arcade/credentials, owner-only.
// Production values are sealed here for each allowed computer, so Arcade cannot read them, and every use is approved in
// the window. This keeps values out of chats, files and Git. A program that receives a value can still misuse it.
import { spawn } from 'node:child_process'
import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir, hostname } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { address, browse, call, helped, lock, outside, privateDir, put, read, real, Refusal, refuse, renewed, signIn, startable, write } from './signin.mjs'

const TOOL = fileURLToPath(import.meta.url), ROOT = dirname(dirname(TOOL)), FOLDER = join(ROOT, 'credentials')
const ENVIRONMENTS = ['LOCAL', 'STAGING', 'PROD']
const KEY = /^[a-z][a-z0-9]*([._-][a-z0-9]+)*$/
const PREFIX = 'enc:'

// ---- sealing: a one-time X25519 key, HKDF-SHA256 and AES-256-GCM. SealedBox.java in Arcade uses the same format.

const INFO = 'arcade-credential-v1', HEAD = 44
const spki = bytes => createPublicKey({ key: bytes, format: 'der', type: 'spki' })
const secretOf = text => createPrivateKey({ key: Buffer.from(text, 'base64'), format: 'der', type: 'pkcs8' })
const publicOf = key => createPublicKey(key).export({ format: 'der', type: 'spki' })
const pair = () => {
  const { privateKey } = generateKeyPairSync('x25519')
  return { secret: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'), public: publicOf(privateKey).toString('base64') }
}
const aes = (privateKey, publicKey, from, to) => Buffer.from(hkdfSync('sha256', diffieHellman({ privateKey, publicKey }), Buffer.concat([from, to]), INFO, 32))
export function seal(publicKey, context, value) {
  const to = Buffer.from(publicKey, 'base64'), once = generateKeyPairSync('x25519').privateKey, from = publicOf(once), nonce = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', aes(once, spki(to), from, to), nonce).setAAD(Buffer.from(context))
  return Buffer.concat([from, nonce, c.update(value, 'utf8'), c.final(), c.getAuthTag()]).toString('base64')
}
export function unseal(secret, context, sealed) {
  const all = Buffer.from(sealed, 'base64'), key = secretOf(secret), from = all.subarray(0, HEAD)
  const d = createDecipheriv('aes-256-gcm', aes(key, spki(from), from, publicOf(key)), all.subarray(HEAD, HEAD + 12)).setAAD(Buffer.from(context)).setAuthTag(all.subarray(-16))
  return Buffer.concat([d.update(all.subarray(HEAD + 12, -16)), d.final()]).toString('utf8')
}
const contextOf = (state, env, item) => `${state.company}|${env}|${item.key}|${item.version}`
function reveal(state, env, item) {
  try { return unseal(state.secret, contextOf(state, env, item), item.value) } catch { refuse('UNREADABLE', `${item.key} cannot be opened on this computer; run sync.`) }
}

// ---- this computer

function home() {
  const dir = resolve(process.env.ARCADE_CREDENTIAL_HOME || join(homedir(), '.arcade', 'credentials'))
  outside(dir)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return privateDir(dir)
}
const stateFile = () => join(home(), 'computer.json')
const load = () => { const s = read(stateFile()); return s?.id ? s : refuse('NOT_CONNECTED', 'Run connect first.') }
async function alone(work) {
  for (let i = 0; i < 150; i++) {
    const release = lock(join(home(), 'sign-in.lock'))
    if (release) try { return await work() } finally { release() }
    await new Promise(done => setTimeout(done, 200))
  }
  refuse('BUSY', 'Another credentials command is still working; try again.')
}
async function api(path, body, method = body ? 'POST' : 'GET', state = load()) {
  for (const renew of [false, true]) {
    const token = await alone(() => {
      const now = read(stateFile()) ?? state
      return renewed(now, renew && now.access === state.access, s => write(stateFile(), s)).then(t => { state = now; return t })
    })
    const r = await call(`${state.arcade}/v1/engineering/credential-sync${path}`, { method, body: body && JSON.stringify(body),
      headers: { authorization: `Bearer ${token}`, ...(body && { 'content-type': 'application/json' }) } }).catch(() => refuse('NOT_REACHED', 'Arcade could not be reached.'))
    if (r.status === 401 && !renew) continue
    const answer = await r.json().catch(() => ({}))
    if (r.status === 401) refuse('SIGN_IN_AGAIN', 'The sign-in ended; run connect again.')
    if (!r.ok) refuse(answer.code ?? 'NOT_ACCEPTED', answer.next ?? `Arcade answered ${r.status}.`)
    return answer
  }
}

// ---- the yaml files: a fixed simple form, so no yaml library is needed

const fileOf = env => join(FOLDER, `${env.toLowerCase()}.yaml`)
export function format(env, company, items) {
  const lines = [`# ${env} credentials of ${company}. Written by tools/credentials.mjs; changes made here are lost.`, '# Values are encrypted for this computer. Fill them in with: node tools/credentials.mjs fill']
  for (const i of items) {
    lines.push(`${i.key}:`, `  for: ${JSON.stringify(i.purpose)}`)
    if (i.how) lines.push(`  how: ${JSON.stringify(i.how)}`)
    if (i.change_due) lines.push('  change_due: true')
    lines.push(`  version: ${i.version}`, `  value: ${i.value ? JSON.stringify(PREFIX + i.value) : '""'}`)
  }
  return lines.join('\n') + '\n'
}
export function parse(text) {
  const items = []
  for (const line of text.split('\n')) {
    const key = /^([a-z0-9._-]+):$/.exec(line), field = /^ {2}(for|how|change_due|version|value): (.+)$/.exec(line)
    if (key) items.push({ key: key[1], purpose: '', how: null, change_due: false, version: 0, value: null })
    else if (field && items.length) {
      const v = JSON.parse(field[2])
      items.at(-1)[field[1] === 'for' ? 'purpose' : field[1]] = field[1] === 'value' ? (v ? v.slice(PREFIX.length) : null) : v
    }
  }
  return items
}
const items = env => {
  if (!existsSync(fileOf(env))) refuse('ENVIRONMENT_NOT_OPEN', `This computer has no ${env} credentials. Run sync, or ask the company's decision owner for access.`)
  return parse(readFileSync(fileOf(env), 'utf8'))
}
const find = (env, key) => items(env).find(i => i.key === key) ?? refuse('NOT_DEFINED', `${key} is not defined for ${env}; define it first.`)
const empty = i => i.version === 0 || i.change_due

async function sync() {
  if (!existsSync(join(ROOT, '.arcade', 'manifest.json'))) refuse('NOT_A_WORKSPACE', 'Run this inside a clone of the workspace.')
  const { company, environments } = await api('')
  for (const env of ENVIRONMENTS) {
    const e = environments.find(x => x.environment === env)
    if (e) put(fileOf(env), format(env, company, e.items))
    else rmSync(fileOf(env), { force: true })
  }
  return status()
}
function status() {
  const s = read(stateFile())
  if (!s?.id) return { status: 'NOT_CONNECTED' }
  const out = { status: 'CONNECTED', company: s.company, person: s.person, computer: s.fingerprint, environments: {} }
  for (const env of ENVIRONMENTS) {
    if (!existsSync(fileOf(env))) continue
    const all = items(env), waiting = all.filter(i => i.version > 0 && !i.value).map(i => i.key)
    out.environments[env] = { keys: all.length, to_fill: all.filter(empty).map(i => i.key), ...(waiting.length && { waiting_for_share: waiting }) }
  }
  return out
}

// ---- the window: a page only this computer can open, at an address nobody is shown

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
// Arcade's mark, the same drawing as the website's arcade-mark.svg; inside the page, which may load nothing.
const BRAND = `<header><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 48" aria-hidden="true"><path d="M8 31 L13 22.5 Q14.5 20 17.5 20 L46.5 20 Q49.5 20 51 22.5 L56 31 L56 39 Q56 41 54 42.5 L52 44 L12 44 L10 42.5 Q8 41 8 39 Z" fill="#164cf9"/><path d="M12.5 33.5 L16.5 25.5 Q17.3 24 19 24 L45 24 Q46.7 24 47.5 25.5 L51.5 33.5 Q52.2 35 50.5 35.5 L13.5 35.5 Q11.8 35 12.5 33.5 Z" fill="#fdfdfd"/><ellipse cx="20" cy="31" rx="5.6" ry="2.6" fill="#164cf9"/><ellipse cx="20" cy="30.6" rx="2.2" ry="1" fill="#d6eeff"/><rect x="18.6" y="16" width="2.8" height="15" rx="1.2" fill="#164cf9"/><circle cx="20" cy="12.5" r="8.5" fill="#164cf9"/><ellipse cx="38" cy="31" rx="10.2" ry="3.6" fill="#164cf9"/><path d="M29.8 26 Q29.8 21.8 38 21.8 Q46.2 21.8 46.2 26 L46.2 29.6 Q46.2 32.4 38 32.4 Q29.8 32.4 29.8 29.6 Z" fill="#fc6323"/></svg><b>Arcade</b><span>by Marvellous</span></header>`
async function ask(title, body, button) {
  const path = `/${randomBytes(32).toString('base64url')}`, nonce = randomBytes(16).toString('base64')
  let answer
  const answered = new Promise(done => { answer = done })
  const server = createServer(async (q, r) => {
    const own = `127.0.0.1:${server.address().port}`
    if (q.headers.host !== own || q.url !== path) { r.writeHead(404).end(); return }
    const head = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'same-origin', 'x-content-type-options': 'nosniff', connection: 'close',
      'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'` }
    const page = inner => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title><style nonce="${nonce}">
      body{font:15px/1.5 system-ui;max-width:40rem;margin:2.5rem auto;padding:0 1rem;color:#10152c;background:#fff}header{display:flex;align-items:center;gap:.7rem;margin-bottom:1.6rem}header svg{width:58px}header b{font-size:1.7rem;letter-spacing:-.5px}header span{color:#5b6178;font-weight:600}h1{font-size:1.3rem}label{display:block;margin:1.2rem 0 .3rem;font-weight:600}
      small{display:block;font-weight:400;color:#666}textarea,input[type=text]{width:100%;box-sizing:border-box;font:14px ui-monospace,monospace;padding:.5rem;border:1px solid #999;border-radius:6px}
      textarea{-webkit-text-security:disc}form:has(#show:checked) textarea{-webkit-text-security:none}button{font:inherit;padding:.55rem 1.3rem;margin:1.2rem .5rem 0 0;border:1px solid #d5dbea;border-radius:10px;background:none;color:inherit}button[value=yes]{background:#164cf9;border-color:#164cf9;color:#fff;font-weight:650}code{word-break:break-all}
      .inline{display:inline;font-weight:400}.new{color:#a15c00;font-weight:600}@media(prefers-color-scheme:dark){body{background:#0b0f20;color:#e7eaf3}small,header span{color:#a3abc0}textarea,input[type=text]{background:#141a33;color:#e7eaf3;border-color:#303a60}button{border-color:#303a60}.new{color:#f0a050}}</style></head><body>${BRAND}${inner}</body></html>`
    if (q.method === 'GET') { r.writeHead(200, head).end(page(`<h1>${esc(title)}</h1><form method="post" autocomplete="off">${body}<button name="answer" value="yes">${esc(button)}</button><button name="answer" value="no" formnovalidate>Cancel</button></form>`)); return }
    if (q.method !== 'POST' || q.headers.origin !== `http://${own}`) { r.writeHead(403).end(); return }
    const parts = []
    let size = 0
    for await (const p of q) { size += p.length; if (size > 2_000_000) { r.writeHead(413).end(); return } parts.push(p) }
    const given = new URLSearchParams(Buffer.concat(parts).toString('utf8'))
    r.writeHead(200, head).end(page('<h1>Thank you</h1><p>You can close this page and return to your agent.</p>'), () => answer(given))
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const timer = setTimeout(() => answer(null), 10 * 60_000)
  console.error('A window opened in your browser. Answer there, not in the chat.')
  browse(`http://127.0.0.1:${server.address().port}${path}`)
  const given = await answered
  clearTimeout(timer); server.close(); server.closeAllConnections()
  if (!given) refuse('NO_ANSWER', 'Nobody answered in the window within 10 minutes; nothing was changed.')
  if (given.get('answer') !== 'yes') refuse('CANCELLED', 'The person cancelled; nothing was changed.')
  return given
}

// ---- production: sealed here for every allowed computer. One seen for the first time is pointed out before use.

const readers = (state, list) => `<p>These computers will be able to read it. If you do not recognise one marked new, cancel and ask its owner to compare the code.</p><ul>${list.map(r =>
  `<li>${esc(r.person)} · ${esc(r.name)} · <code>${esc(r.fingerprint)}</code>${state.trusted?.[r.id] === r.public_key ? '' : ' <span class="new">new</span>'}</li>`).join('')}</ul>`
function trust(list) {
  const s = load()
  write(stateFile(), { ...s, trusted: Object.fromEntries(list.map(r => [r.id, r.public_key])) })
}
const copies = (state, item, value, list) => list.map(r => ({ recipient: r.id, sealed: seal(r.public_key, contextOf(state, 'PROD', item), value) }))
// Gives each recipient the present values it misses, from values readable here.
async function hand(state, list, valueOf) {
  let shared = 0
  for (const item of items('PROD')) {
    const to = list.filter(r => r.missing.includes(item.key)), value = to.length ? valueOf(item) : null
    if (value === null) continue
    await api('/share', { key: item.key, version: item.version, copies: copies(state, item, value, to) })
    shared += to.length
  }
  return shared
}

async function connect(arcade) {
  address(arcade)
  home()
  const before = read(stateFile())
  const account = await signIn({ arcade, scope: 'credential.sync', name: 'Arcade credentials', stays: 'Credentials stay off on this computer.' })
  const register = async keys => {
    write(stateFile(), { ...before, ...account, ...keys, id: null })
    return api('/computer', { public_key: keys.public, name: hostname().slice(0, 100) || 'computer' }, 'POST', read(stateFile()))
  }
  let keys = before?.secret && before.arcade === account.arcade ? { secret: before.secret, public: before.public } : pair(), made
  try { made = await register(keys) } catch (e) {
    if (e.code !== 'COMPUTER_REMOVED') throw e
    keys = pair(); made = await register(keys)
  }
  write(stateFile(), { ...read(stateFile()), id: made.id, company: made.company, person: made.person, fingerprint: made.fingerprint, trusted: before?.company === made.company ? before.trusted : {} })
  return sync()
}
async function define(env, key, purpose, how) {
  if (!KEY.test(key ?? '')) refuse('INVALID_KEY_NAME', 'Name it like database.password: lowercase letters, digits, dots and dashes.')
  if (!purpose) refuse('INVALID_ARGUMENT', 'Say what it is for with --for.')
  await api('/define', { environment: env, key, purpose, ...(how && { how }) })
  await sync()
  return { status: 'DEFINED', environment: env, key, next: empty(find(env, key)) ? `Run fill --env ${env.toLowerCase()} ${key}; the person types the value in the window.` : 'It has a value.' }
}
async function fill(env, keys) {
  await sync()
  const wanted = keys.length ? keys.map(k => find(env, k)) : items(env).filter(empty)
  if (!wanted.length) return { status: 'NOTHING_TO_FILL', environment: env }
  const list = env === 'PROD' ? (await api('/recipients')).recipients : []
  if (env === 'PROD' && !list.some(r => r.kind === 'RECOVERY')) refuse('RECOVERY_KEY_REQUIRED', 'The decision owner runs recovery once before the first production value.')
  const state = load()
  const given = await ask(`${state.company} ${env} credentials`, `<p>Type or paste each value. Leave one empty to skip it. Your agent does not see what you type.</p>${env === 'PROD' ? readers(state, list) : ''}${wanted.map((i, n) =>
    `<label for="v${n}"><code>${esc(i.key)}</code><small>${esc(i.purpose)}${i.how ? `. ${esc(i.how)}` : ''}</small></label><textarea id="v${n}" name="v${n}" rows="2" maxlength="20000" spellcheck="false" autocomplete="off"></textarea>`).join('')}
    <p><input type="checkbox" id="show"> <label class="inline" for="show">Show what I type</label></p>`, 'Save')
  if (env === 'PROD') trust(list)
  const saved = [], skipped = []
  for (const [n, item] of wanted.entries()) {
    const value = (given.get(`v${n}`) ?? '').replace(/\r\n/g, '\n').replace(/^\s+|\s+$/g, '')
    if (!value) { skipped.push(item.key); continue }
    const body = { environment: env, key: item.key, version: item.version }
    if (env === 'PROD') await api('/value', { ...body, copies: copies(state, { ...item, version: item.version + 1 }, value, list) })
    else await api('/value', { ...body, value })
    saved.push(item.key)
  }
  await sync()
  return { status: 'SAVED', environment: env, saved, skipped }
}

// Hides the values if the program prints them. Only a possible beginning of a value is held back, so output stays live.
export function mask(secrets) {
  const all = [...new Set(secrets.flatMap(v => [v, ...v.split('\n').filter(l => l.length >= 12), Buffer.from(v).toString('base64')]))].filter(v => v.length >= 6)
    .map(v => Buffer.from(v).toString('latin1')).sort((a, b) => b.length - a.length)
  let rest = ''
  const clean = s => all.reduce((t, v) => t.replaceAll(v, '[hidden]'), s)
  return {
    push(chunk) {
      const s = clean(rest + chunk.toString('latin1'))
      let keep = 0
      for (const v of all) for (let k = Math.min(v.length - 1, s.length); k > keep; k--) if (s.endsWith(v.slice(0, k))) { keep = k; break }
      rest = keep ? s.slice(-keep) : ''
      return Buffer.from(keep ? s.slice(0, -keep) : s, 'latin1')
    },
    end() { const s = rest; rest = ''; return Buffer.from(s, 'latin1') },
  }
}
async function run(env, names, command) {
  if (!names.length || !command.length) refuse('INVALID_ARGUMENT', 'Use run --env ENV NAME=KEY ... -- command.')
  const pairs = names.map(n => /^([A-Za-z_][A-Za-z0-9_]*)=(.+)$/.exec(n) ?? refuse('INVALID_ARGUMENT', `Write ${n} as NAME=KEY.`))
  if (env === 'PROD') await sync() // access may have ended
  const state = load(), values = {}
  for (const [, name, key] of pairs) {
    const item = find(env, key)
    if (!item.value) refuse(item.version ? 'WAITING_FOR_SHARE' : 'NOT_FILLED', item.version ? `Someone with production access must run share before this computer can use ${key}.` : `${key} has no value yet; run fill.`)
    values[name] = reveal(state, env, item)
  }
  if (env === 'PROD') {
    await ask('Allow production credentials?', `<p>This command will receive production values from ${esc(state.company)}:</p><p><code>${esc(command.join(' '))}</code></p><ul>${pairs.map(([, n, k]) => `<li><code>${esc(k)}</code> as ${esc(n)}</li>`).join('')}</ul><p>Folder: <code>${esc(process.cwd())}</code></p>`, 'Allow once')
    await api('/used', { keys: pairs.map(p => p[2]) })
  }
  const start = startable(command[0], command.slice(1)) // npm, mvn and other .cmd programs on Windows
  const child = spawn(start.file, start.args, { ...start.options, env: { ...process.env, ...values }, stdio: ['inherit', 'pipe', 'pipe'], windowsHide: true })
  for (const name of ['stdout', 'stderr']) {
    const m = mask(Object.values(values))
    child[name].on('data', d => process[name].write(m.push(d))).on('end', () => process[name].write(m.end()))
  }
  process.on('SIGINT', () => {}) // the program gets it too and decides
  process.on('SIGTERM', () => child.kill('SIGTERM'))
  process.exitCode = await new Promise(done => child.on('error', () => { console.error(`${command[0]} could not start.`); done(127) }).on('close', (code, signal) => done(code ?? (signal ? 1 : 0))))
  return null
}

async function share() {
  await sync()
  const state = load(), list = (await api('/recipients')).recipients.filter(r => r.missing.length)
  if (!list.length) return { status: 'NOTHING_TO_SHARE' }
  await ask('Share production credentials?', readers(state, list) + `<p>They receive the values they are missing.</p>`, 'Share')
  write(stateFile(), { ...load(), trusted: { ...load().trusted, ...Object.fromEntries(list.map(r => [r.id, r.public_key])) } })
  const shared = await hand(state, list, i => i.value ? reveal(state, 'PROD', i) : null)
  return { status: 'SHARED', shared }
}
async function recovery() {
  await sync()
  const old = (await api('/recipients')).recipients.find(r => r.kind === 'RECOVERY'), keys = pair()
  await ask('Keep this recovery key offline', `<p>It opens every production value if all computers with access are lost. Print it or write it down, and store it like a passport. It is shown only now.${old ? ' <b>It replaces the present recovery key, which stops working.</b>' : ''}</p>
    <p><code>${esc(keys.secret)}</code></p><p><input type="checkbox" id="kept" required> <label class="inline" for="kept">I have stored it safely</label></p>`, 'Use this key')
  await api('/recovery', { public_key: keys.public })
  const state = load(), list = (await api('/recipients')).recipients.filter(r => r.kind === 'RECOVERY')
  write(stateFile(), { ...state, trusted: { ...state.trusted, [list[0].id]: keys.public } })
  await hand(state, list, i => i.value ? reveal(state, 'PROD', i) : null)
  return { status: 'RECOVERY_KEY_SET', fingerprint: list[0].fingerprint }
}
async function recover() {
  await sync()
  const state = load(), list = (await api('/recipients')).recipients, known = list.find(r => r.kind === 'RECOVERY') ?? refuse('NO_RECOVERY_KEY', 'This company has no recovery key.')
  const given = await ask('Open production values with the recovery key', readers(state, list) + '<label for="k">Recovery key</label><textarea id="k" name="k" rows="2" required spellcheck="false" autocomplete="off"></textarea>', 'Recover')
  const secret = (given.get('k') ?? '').replace(/\s+/g, '')
  let own
  try { own = publicOf(secretOf(secret)).toString('base64') } catch { own = null }
  if (own !== known.public_key) refuse('WRONG_KEY', 'This is not the present recovery key.')
  const held = new Map((await api('/recovery')).items.map(i => [i.key, unseal(secret, contextOf(state, 'PROD', i), i.value)]))
  const shared = await hand(state, list, i => held.get(i.key) ?? null)
  await sync()
  return { status: 'RECOVERED', keys: held.size, shared }
}
async function off() {
  let ended = true
  if (read(stateFile())?.id) try { await api('/computer', undefined, 'DELETE') } catch { ended = false }
  for (const env of ENVIRONMENTS) rmSync(fileOf(env), { force: true })
  rmSync(stateFile(), { force: true })
  return { status: 'OFF', ...(!ended && { say: 'Arcade was not reached. Remove this computer under Credentials in Arcade too.' }) }
}

async function main([command, ...rest]) {
  const cut = rest.indexOf('--'), own = cut < 0 ? rest : rest.slice(0, cut), after = cut < 0 ? [] : rest.slice(cut + 1)
  const flags = {}, words = []
  for (let i = 0; i < own.length; i++) {
    if (!own[i].startsWith('--')) { words.push(own[i]); continue }
    const name = own[i].slice(2)
    if (!['arcade', 'env', 'for', 'how'].includes(name) || own[i + 1] === undefined) refuse('INVALID_ARGUMENT', `Unknown or empty argument --${name}. A value is never an argument.`)
    flags[name] = own[++i]
  }
  const env = () => { const e = String(flags.env ?? '').toUpperCase(); return ENVIRONMENTS.includes(e) ? e : refuse('INVALID_ARGUMENT', 'Choose --env local, staging or prod.') }
  const work = { connect: () => connect(flags.arcade), sync, status, share, recovery, recover, off,
    define: () => words.length === 1 ? define(env(), words[0], flags.for, flags.how) : refuse('INVALID_ARGUMENT', 'Define one key at a time, and never give its value here.'),
    fill: () => fill(env(), words), run: () => run(env(), words, after) }[command]
  const out = await (work ?? (() => refuse('USAGE', 'Commands: connect, sync, status, define, fill, run, share, recovery, recover, off.')))()
  if (out) console.log(JSON.stringify(out, null, 2))
}
if (process.argv[1] && real(process.argv[1]) === real(TOOL) && !helped(TOOL)) {
  main(process.argv.slice(2)).catch(e => {
    if (!(e instanceof Refusal)) throw e
    // run's output belongs to the program it starts
    const print = process.argv[2] === 'run' ? console.error : console.log
    print(JSON.stringify({ status: 'REFUSED', code: e.code, message: e.message }, null, 2))
    process.exitCode = 2
  })
}
