// Runs, tests and moves many repositories with one call. It knows no project: services, repositories and APIs come from the
// project's own project-map.json, and what the business expects from its scenario files. The guide is tools/run.md.
//
//   node tools/run.mjs map [name]                     what there is; or what one service, API, scenario or group is linked to
//   node tools/run.mjs map draft <folder>             a first project-map.json for the repositories in a folder, printed
//   node tools/run.mjs up|down|status [names...]      start (with what they need), stop, or show services
//   node tools/run.mjs why <service>                  only the log lines that explain a problem
//   node tools/run.mjs test [names...|all] [--service S] [--api A] [--changed] [--up] [--list]
//   node tools/run.mjs do <task> [--set name=value]   a named series of commands from the map
//   node tools/run.mjs git status|sync [names...]
//   node tools/run.mjs git start --ticket T --name short-name names...
//   node tools/run.mjs git submit --ticket T --message TEXT [names...] [--yes]
//
// Every command takes --project <folder with project-map.json> and --set name=value. Answers are short; full output stays in
// log files under ARCADE_RUN_HOME, else ~/.arcade/run. Exit 0: all good, 1: something failed, 2: refused or not proven.
// Local only: ready addresses must be on this computer and Docker must be local. It never force-pushes, merges or drops work.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { connect } from 'node:net'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { helped, privateDir, read, real, refuse, Refusal, startable, write } from './signin.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const WINDOWS = process.platform === 'win32'
const MAP = 'project-map.json'
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const VALUE = /^(?!-)[\p{L}\p{N} _.,:@/+=-]{0,200}$/u
const say = text => console.log(text)
const list = value => value === undefined ? [] : Array.isArray(value) ? value : [value]
const wait = ms => new Promise(done => setTimeout(done, ms))
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

// ---- the project's map and the business's scenarios

function findMap(given) {
  if (given) {
    const dir = resolve(given)
    return existsSync(join(dir, MAP)) ? dir : refuse('NO_MAP', `${dir} has no ${MAP}. "map draft <folder>" prints a first one.`)
  }
  for (let at = process.cwd(); ; at = dirname(at)) {
    if (existsSync(join(at, MAP))) return at
    if (dirname(at) === at) break
  }
  const work = join(HERE, '..', 'development')
  const found = existsSync(work) ? readdirSync(work).filter(d => existsSync(join(work, d, MAP))) : []
  if (found.length === 1) return join(work, found[0])
  refuse('NO_MAP', found.length ? `Several projects have a map; add --project development/<one of: ${found.join(', ')}>.`
    : `No ${MAP} here or in development. "map draft <folder>" prints a first one.`)
}

const inside = (parent, path) => { const r = relative(real(parent), real(path)); return r === '' || (!r.startsWith('..') && !isAbsolute(r)) }

function load(given) {
  const dir = findMap(given), wrong = []
  let map
  try { map = JSON.parse(readFileSync(join(dir, MAP), 'utf8')) } catch (e) { refuse('INVALID_MAP', `${MAP}: ${e.message}`) }
  const p = { dir, name: map.project, home: resolve(dir, map.folder ?? '..'), git: map.git ?? {}, settings: map.settings ?? {}, parallel: map.parallel ?? 1,
    services: map.services ?? {}, repos: { ...map.repos }, apis: map.apis ?? {}, groups: map.groups ?? {}, tasks: map.tasks ?? {}, runners: map.runners ?? {}, scenarios: {} }
  if (map.map !== 1) wrong.push('"map" must be 1')
  if (!NAME.test(p.name ?? '')) wrong.push('"project" needs a short name')
  for (const folder of list(map.scenarios ?? (existsSync(join(dir, 'scenarios')) ? 'scenarios' : undefined))) {
    const at = resolve(dir, folder)
    if (!existsSync(at)) { wrong.push(`scenario folder ${folder} is missing`); continue }
    if (!inside(p.home, at) && !inside(dir, at)) { wrong.push(`scenario folder ${folder} is outside the project's folder`); continue }
    for (const file of readdirSync(at).filter(f => f.endsWith('.json')).sort()) {
      let one
      try { one = JSON.parse(readFileSync(join(at, file), 'utf8')) } catch (e) { wrong.push(`${file}: ${e.message}`); continue }
      for (const [id, s] of Object.entries(one.scenarios ?? {})) {
        if (Object.hasOwn(p.scenarios, id)) wrong.push(`scenario ${id} is in two files`)
        p.scenarios[id] = { ...s, area: one.area ?? basename(file, '.json') }
      }
    }
  }
  const command = (c, where) => {
    const args = Array.isArray(c) ? c : c?.run
    if (!Array.isArray(args) || !args.length || args.some(a => typeof a !== 'string' || !a)) wrong.push(`${where}: a command is a list of words, such as ["npm", "run", "dev"]`)
    if (c?.in && !Object.hasOwn(p.repos, c.in)) wrong.push(`${where}: unknown repository ${c.in}`)
  }
  const known = (names, among, where, what) => { for (const n of list(names)) if (!Object.hasOwn(among, n)) wrong.push(`${where}: unknown ${what} ${n}`) }
  for (const [id, s] of Object.entries(p.services)) {
    s.repo ??= id
    p.repos[s.repo] ??= {}
  }
  for (const [kind, all] of Object.entries({ service: p.services, repository: p.repos, API: p.apis, group: p.groups, task: p.tasks, scenario: p.scenarios }))
    for (const id of Object.keys(all)) if (!NAME.test(id)) wrong.push(`${kind} name "${id}": use letters, numbers, dot, dash or underscore`)
  for (const [id, s] of Object.entries(p.services)) {
    known(s.needs, p.services, id, 'service'); known(s.uses, p.repos, id, 'repository')
    for (const k of ['start', 'stop', 'logs']) if (s[k]) command(s[k], `${id}.${k}`)
    if (s.ready?.run) command(s.ready, `${id}.ready`)
    if (s.ready?.url && !local(s.ready.url)) wrong.push(`${id}.ready: ${s.ready.url} is not on this computer`)
  }
  const answers = new Map() // one address for two services would call the second one running because the first is
  for (const [id, s] of Object.entries(p.services)) {
    const at = s.ready?.url ?? s.ready?.port
    if (at !== undefined && answers.has(at)) wrong.push(`${id}.ready: ${answers.get(at)} has the same address ${at}, so neither could be told apart`)
    else if (at !== undefined) answers.set(at, id)
  }
  for (const [id, a] of Object.entries(p.apis)) known(a.service, p.services, `API ${id}`, 'service')
  for (const [id, g] of Object.entries(p.groups)) for (const n of list(g)) if (![p.services, p.repos, p.groups].some(x => Object.hasOwn(x, n))) wrong.push(`group ${id}: unknown name ${n}`)
  for (const [id, t] of Object.entries(p.tasks)) { list(t.steps).forEach((c, i) => command(c, `task ${id}, step ${i + 1}`)); known(t.needs, p.services, `task ${id}`, 'service') }
  for (const [id, r] of Object.entries(p.runners)) command(r, `runner ${id}`)
  for (const [id, s] of Object.entries(p.scenarios)) {
    known(s.services, p.services, `scenario ${id}`, 'service'); known(s.apis, p.apis, `scenario ${id}`, 'API'); known(s.prepare, p.tasks, `scenario ${id}`, 'task')
    s.touches = [...new Set([...list(s.services), ...list(s.apis).map(a => p.apis[a]?.service).filter(Boolean)])]
    for (const [c, one] of Object.entries(s.cases ?? {})) one.runner ? known(one.runner, p.runners, `case ${id}/${c}`, 'runner') : command(one, `case ${id}/${c}`)
  }
  if (!wrong.length) try { order(p, Object.keys(p.services)) } catch (e) { wrong.push(e.message) }
  if (wrong.length) refuse('INVALID_MAP', `The map of ${dir} needs correcting:\n  ${wrong.slice(0, 20).join('\n  ')}`)
  const state = join(resolve(process.env.ARCADE_RUN_HOME || join(homedir(), '.arcade', 'run')), `${p.name}-${createHash('sha256').update(real(dir)).digest('hex').slice(0, 8)}`)
  mkdirSync(state, { recursive: true, mode: 0o700 })
  p.state = privateDir(state)
  return p
}

function local(url) {
  try { const h = new URL(url).hostname; return h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1' || h === '[::1]' } catch { return false }
}

/** Names, groups and groups of groups become single names of the wanted kind; `all` means every one. */
function expand(p, names, kind) {
  const out = new Set(), seen = new Set()
  const add = n => {
    if (Object.hasOwn(p.groups, n)) { if (!seen.has(n)) { seen.add(n); list(p.groups[n]).forEach(add) } return }
    if (kind === 'repos') {
      if (Object.hasOwn(p.services, n)) return void out.add(p.services[n].repo)
      if (Object.hasOwn(p.repos, n)) return void out.add(n)
    } else if (Object.hasOwn(p.services, n)) return void out.add(n)
    else if (Object.hasOwn(p.repos, n) && seen.size) return // a group may also hold repositories that do not run
    refuse('UNKNOWN_NAME', `${n} is not a service${kind === 'repos' ? ', repository' : ''} or group of ${p.name}. "map" lists them.`)
  }
  for (const n of names) n === 'all' ? Object.keys(kind === 'repos' ? p.repos : p.services).forEach(add) : add(n)
  return [...out]
}

/** The named services with everything they need, in waves that can start together. */
function order(p, names) {
  const level = new Map(), open = new Set()
  const visit = n => {
    if (level.has(n)) return level.get(n)
    if (open.has(n)) throw new Error(`${[...open, n].join(' needs ')}: a circle, so nothing can start first`)
    open.add(n)
    const at = Math.max(-1, ...list(p.services[n].needs).map(visit)) + 1
    open.delete(n); level.set(n, at)
    return at
  }
  names.forEach(visit)
  const waves = []
  for (const [n, at] of level) (waves[at] ??= []).push(n)
  return waves
}

// ---- running commands: the answer stays short, the whole output goes to a log file

const MASK = [[/\b(authorization|bearer|basic)(["']?\s*[:=]?\s+)[\w.+/=-]{8,}/gi, '$1$2***'], [/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, '***'],
  [/((?:password|passwd|pwd|secret|token|api[_-]?key)["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, '$1***'], [/(:\/\/[^\s:/@]+:)[^\s@/]+@/g, '$1***@']]
const clean = text => MASK.reduce((t, [pattern, by]) => t.replace(pattern, by), text.replace(/\x1b\[[\d;]*[A-Za-z]/g, ''))
function tail(file, bytes = 400_000) {
  if (!existsSync(file)) return ''
  return readFileSync(file).subarray(-bytes).toString('utf8')
}
/** The lines that say what went wrong, without repeats; else the last lines. */
function reasons(text, most) {
  const lines = clean(text).split(/\r?\n/).map(l => l.trimEnd().slice(0, 300)).filter(l => l.trim())
  const seen = new Set(), bad = []
  for (const l of lines) {
    const key = l.replace(/[\da-f]{4,}(-[\da-f]{4,})*|\d+/gi, '#')
    if (/\b(fail(ed|ure)?|error|exception|fatal|panic|refused|denied|not found|cannot|unable|out of memory|address already in use)\b|(Error|Exception)\b/i.test(l) && !seen.has(key)) { seen.add(key); bad.push(l) }
  }
  return bad.length ? bad.slice(-most) : lines.slice(-most)
}

function filled(p, c, values = {}) {
  const args = Array.isArray(c) ? c : c.run, all = { ...p.settings, ...values }
  return args.flatMap(a => {
    const whole = /^\{(\w+)\}$/.exec(a)
    if (whole && Array.isArray(all[whole[1]]) && !c.join) return all[whole[1]]
    return a.replace(/\{(\w+)\}/g, (_, k) => all[k] === undefined ? refuse('MISSING_VALUE', `This command needs --set ${k}=<value>.`) : list(all[k]).join(c.join ?? ' '))
  })
}
/** Commands run in the map's own folder, or in the repository named by "in". */
function placeOf(p, c) {
  const repo = c.in
  if (!repo) return p.dir
  const at = join(p.home, repo)
  return existsSync(at) ? at : refuse('NOT_CLONED', `${repo} is not cloned yet: run "git sync ${repo}".`)
}
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
/** Ends a program and everything it started: asked first, forced after five seconds. */
async function end(pid) {
  if (WINDOWS) return void spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true })
  const signal = name => { try { process.kill(-pid, name); return true } catch { return false } }
  if (!signal('SIGTERM')) return
  for (let i = 0; i < 100; i++) { await wait(50); if (!signal(0)) return }
  signal('SIGKILL')
}
const active = new Set()
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await Promise.all([...active].map(end)); process.exit(130) })

function execute(p, c, { values, label, within = 600 }) {
  const args = filled(p, c, values), cwd = placeOf(p, c), log = join(p.state, `${label.replace(/[^\w.-]+/g, '_').slice(0, 120)}.log`)
  const out = openSync(log, 'w', 0o600), begun = Date.now(), limit = (c.within ?? within) * 1000
  const s = startable(args[0], args.slice(1))
  return new Promise(done => {
    let late = false
    const child = spawn(s.file, s.args, { ...s.options, cwd, detached: !WINDOWS, windowsHide: true, stdio: ['ignore', out, out], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
    if (child.pid) active.add(child.pid)
    const timer = setTimeout(() => { late = true; end(child.pid) }, limit)
    const finish = (code, missing) => {
      clearTimeout(timer); active.delete(child.pid); try { closeSync(out) } catch { /* closed already */ }
      done({ ok: code === 0 && !late, log, begun, why: missing ? [`${args[0]} is not installed or not found`] : late ? [`stopped after ${limit / 1000} s without finishing`, ...reasons(tail(log), 2)] : code === 0 ? [] : reasons(tail(log), 3) })
    }
    child.on('error', () => finish(1, true)); child.on('exit', code => finish(code ?? 1))
  })
}
async function pool(items, size, work) {
  const left = [...items], out = []
  await Promise.all(Array.from({ length: Math.min(size, left.length) }, async () => { while (left.length) out.push(await work(left.shift())) }))
  return out
}

/** Services on another computer would make "local" untrue, so a remote Docker is refused. */
function localDocker() {
  let host = process.env.DOCKER_HOST
  if (!host) {
    const s = startable('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'])
    host = (spawnSync(s.file, s.args, { ...s.options, encoding: 'utf8', windowsHide: true, timeout: 10_000 }).stdout ?? '').trim()
  }
  if (host && !/^(unix|npipe):/.test(host) && !local(host.replace(/^tcp/, 'http'))) refuse('NOT_LOCAL', 'Docker points at another computer. This program works on this computer only.')
}

// ---- services

const stateFile = (p, n) => join(p.state, `${n}.running.json`)
/** When the process began: a reused process number is then never taken for ours. */
function bornAt(pid) {
  const r = WINDOWS ? spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${Number(pid)} -ErrorAction Stop).StartTime.ToFileTimeUtc()`], { encoding: 'utf8', windowsHide: true })
    : spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } })
  return r.status === 0 ? r.stdout.trim() : ''
}
function mine(p, n) {
  const s = read(stateFile(p, n))
  return s?.pid && s.born && bornAt(s.pid) === s.born ? s : null
}
const open = port => new Promise(done => {
  const s = connect({ port, host: '127.0.0.1', timeout: 2000 })
  s.on('connect', () => { s.destroy(); done(true) }); s.on('error', () => done(false)); s.on('timeout', () => { s.destroy(); done(false) })
})
async function isReady(p, n) {
  const s = p.services[n], r = s.ready
  if (r?.url) {
    try {
      const a = await fetch(r.url, { redirect: 'manual', signal: AbortSignal.timeout(4000) })
      await a.body?.cancel()
      return r.status ? list(r.status).includes(a.status) : a.status < 400
    } catch { return false }
  }
  if (r?.port) return open(r.port)
  if (r?.run) return (await execute(p, r, { values: { name: n }, label: `ready-${n}`, within: 15 })).ok
  return s.stays ? Boolean(mine(p, n)) : null // null: the map gives no way to tell
}

function startStaying(p, n) {
  const s = p.services[n], args = filled(p, s.start, { name: n, names: [n] }), log = join(p.state, `${n}.log`), out = openSync(log, 'w', 0o600)
  const cwd = placeOf(p, s.start), go = startable(args[0], args.slice(1))
  return new Promise(done => {
    const child = spawn(go.file, go.args, { ...go.options, cwd, detached: true, windowsHide: true, stdio: ['ignore', out, out] })
    closeSync(out)
    child.on('error', () => done({ ok: false, log, why: [`${args[0]} is not installed or not found`] }))
    child.on('spawn', () => { write(stateFile(p, n), { pid: child.pid, born: bornAt(child.pid), log }); child.unref(); done({ ok: true, log, why: [] }) })
  })
}

/** Services whose command holds {names} and is otherwise the same go into one call. */
function batches(p, names, key) {
  const groups = new Map()
  for (const n of names) {
    const c = p.services[n][key], args = Array.isArray(c) ? c : c.run
    const k = args.some(a => a.includes('{names}')) && !p.services[n].stays ? JSON.stringify(c) : `one ${n}`
    groups.set(k, [...(groups.get(k) ?? []), n])
  }
  return [...groups.values()]
}

async function up(p, names) {
  localDocker()
  const begun = Date.now(), bad = new Map(), started = [], already = []
  let unknown = []
  for (const wave of order(p, names)) {
    const go = []
    await Promise.all(wave.map(async n => {
      const s = p.services[n], blocked = list(s.needs).find(x => bad.has(x))
      if (blocked) return bad.set(n, { why: [`not started: it needs ${blocked}`] })
      if (await isReady(p, n) === true) return already.push(n)
      if (!s.start) return bad.set(n, { why: ['it is not running and the map has no start command'] })
      go.push(n)
    }))
    await pool(batches(p, go, 'start'), 4, async group => {
      const n = group[0], s = p.services[n]
      let r
      try {
        if (s.stays && mine(p, n)) r = { ok: true, log: join(p.state, `${n}.log`) } // still starting from an earlier call
        else r = s.stays ? await startStaying(p, n) : await execute(p, s.start, { values: { name: n, names: group }, label: `start-${group.length > 1 ? `${n}-and-${group.length - 1}` : n}` })
      } catch (e) { if (!(e instanceof Refusal)) throw e; r = { ok: false, why: [e.message] } }
      if (!r.ok) return group.forEach(x => bad.set(x, r))
      await Promise.all(group.map(async x => {
        const one = p.services[x], until = Date.now() + (one.ready?.within ?? 180) * 1000
        for (;;) {
          const state = await isReady(p, x)
          if (state === null) { unknown.push(x); return started.push(x) }
          if (state) {
            if (one.stays) { await wait(300); if (!alive(read(stateFile(p, x))?.pid)) return bad.set(x, { why: ['it stopped right after starting; another program may already use its address', ...reasons(tail(join(p.state, `${x}.log`)), 2)] }) }
            return started.push(x)
          }
          if (one.stays && !alive(read(stateFile(p, x))?.pid)) return bad.set(x, { why: ['it stopped by itself', ...reasons(tail(join(p.state, `${x}.log`)), 3)] })
          if (Date.now() > until) return bad.set(x, { why: [`not ready after ${one.ready?.within ?? 180} s; "why ${x}" shows its log`] })
          await wait(700)
        }
      }))
    })
  }
  say(`${started.length} started, ${already.length} already running, ${bad.size} failed (${Math.round((Date.now() - begun) / 1000)} s)`)
  if (started.length) say(`started: ${started.sort().join(', ')}`)
  if (unknown.length) say(`no ready check in the map, so not proven: ${unknown.sort().join(', ')}`)
  for (const [n, r] of bad) say(`FAILED ${n}: ${r.why.join('\n    ')}`)
  for (const n of names) if (p.services[n].open && !bad.has(n)) say(`${n}: ${p.services[n].open}`)
  return bad.size ? 1 : 0
}

async function down(p, names) {
  localDocker()
  const chosen = new Set(names), stopped = [], bad = []
  const waves = order(p, names).map(w => w.filter(n => chosen.has(n))).reverse()
  const left = Object.keys(p.services).filter(n => !chosen.has(n) && list(p.services[n].needs).some(x => chosen.has(x)))
  for (const wave of waves) {
    await Promise.all(wave.filter(x => p.services[x].stays && !p.services[x].stop).map(async n => {
      const s = mine(p, n)
      if (s) { await end(s.pid); stopped.push(n) }
      rmSync(stateFile(p, n), { force: true })
    }))
    await pool(batches(p, wave.filter(n => p.services[n].stop), 'stop'), 4, async group => {
      const r = await execute(p, p.services[group[0]].stop, { values: { name: group[0], names: group }, label: `stop-${group[0]}` })
      r.ok ? stopped.push(...group) : bad.push([group.join(', '), r.why])
    })
  }
  say(`${stopped.length} stopped${stopped.length ? `: ${stopped.sort().join(', ')}` : ''}`)
  const running = (await Promise.all(left.map(async n => await isReady(p, n) === true && n))).filter(Boolean)
  if (running.length) say(`still running and in need of what was stopped: ${running.sort().join(', ')}`)
  const without = names.filter(n => !p.services[n].stop && !p.services[n].stays)
  if (without.length) say(`no stop command in the map: ${without.join(', ')}`)
  for (const [n, why] of bad) say(`FAILED ${n}: ${why.join('\n    ')}`)
  return bad.length ? 1 : 0
}

async function status(p, names) {
  const all = await Promise.all(names.map(async n => [n, await isReady(p, n)]))
  const pick = v => all.filter(([, r]) => r === v).map(([n]) => n).sort()
  const on = pick(true), off = pick(false), unknown = pick(null)
  say(`${on.length} running, ${off.length} not running${unknown.length ? `, ${unknown.length} without a ready check` : ''}`)
  if (on.length) say(`running: ${on.join(', ')}`)
  if (off.length) say(`not running: ${off.join(', ')}`)
  if (unknown.length) say(`no ready check in the map: ${unknown.join(', ')}`)
  return 0
}

async function why(p, names) {
  if (names.length !== 1) refuse('USAGE', 'Name one service: why <service>.')
  const [n] = expand(p, names, 'services'), s = p.services[n]
  let text, log
  if (s.logs) { const r = await execute(p, s.logs, { values: { name: n, names: [n] }, label: `logs-${n}`, within: 30 }); log = r.log } else log = join(p.state, `${n}.log`)
  text = tail(log)
  if (!text.trim()) text = tail(join(p.state, `start-${n}.log`))
  const needs = await Promise.all(list(s.needs).map(async x => await isReady(p, x) === false && x)), missing = needs.filter(Boolean)
  say(`${n}: ${{ true: 'running', false: 'not running', null: 'no ready check in the map' }[await isReady(p, n)]}`)
  if (missing.length) say(`it needs these, which are not running: ${missing.join(', ')}`)
  say(text.trim() ? reasons(text, 15).join('\n') : 'no log yet')
  if (text.trim()) say(`full log: ${log}`)
  return 0
}

// ---- tests: scenarios link what the business expects to services, APIs and test cases

function select(p, names, o) {
  const picked = new Map()
  const add = (id, only) => { const s = p.scenarios[id]; picked.set(id, only && picked.get(id) !== null ? [...(picked.get(id) ?? []), only] : null); return s }
  if (!names.length && !o.service && !o.api && !o.changed) refuse('USAGE', 'Say what to test: scenario names, tags, areas or all; or --service, --api, --changed.')
  for (const n of names.length ? names : ['all']) {
    const [id, one] = n.split('/')
    if (one !== undefined) { if (!p.scenarios[id]?.cases?.[one]) refuse('UNKNOWN_NAME', `No case ${n}.`); add(id, one); continue }
    const hits = Object.entries(p.scenarios).filter(([k, s]) => n === 'all' || k === n || s.area === n || list(s.tags).includes(n)).map(([k]) => k)
    if (!hits.length && n !== 'all') refuse('UNKNOWN_NAME', `No scenario, tag or area ${n}. "map" lists them.`)
    hits.forEach(k => add(k))
  }
  const services = o.service ? expand(p, o.service.split(','), 'services') : null, apis = o.api?.split(',') ?? null
  for (const a of apis ?? []) if (!Object.hasOwn(p.apis, a)) refuse('UNKNOWN_NAME', `No API ${a}.`)
  const changed = o.changed ? affected(p) : null
  return { changed, cases: [...picked].flatMap(([id, only]) => {
    const s = p.scenarios[id]
    if (services && !s.touches.some(x => services.includes(x))) return []
    if (apis && !list(s.apis).some(x => apis.includes(x))) return []
    if (changed && !s.touches.some(x => changed.services.includes(x))) return []
    return Object.entries(s.cases ?? {}).filter(([c]) => !only || only.includes(c)).map(([c, spec]) => ({ id, c, spec, s }))
  }) }
}

/** Services touched by work not yet in the shared branch: through their own repository, its paths, or a repository they use. */
function affected(p) {
  const files = {}
  for (const r of Object.keys(p.repos)) {
    const dir = join(p.home, r)
    if (!existsSync(join(dir, '.git'))) continue
    const base = git(dir, 'merge-base', 'HEAD', `origin/${branchOf(p, r)}`)
    const names = [...(base.ok ? git(dir, 'diff', '--name-only', '-z', base.out, 'HEAD').out.split('\0') : []), ...changes(dir).map(c => c.file)].filter(Boolean)
    if (names.length) files[r] = names
  }
  const hit = (s, f) => !s.paths || list(s.paths).some(x => f === x || f.startsWith(x.replace(/\/?$/, '/')))
  const services = Object.entries(p.services).filter(([, s]) => {
    const own = files[s.repo] ?? [], shared = Object.values(p.services).filter(x => x.repo === s.repo)
    return own.some(f => hit(s, f) || !shared.some(x => x.paths && hit(x, f))) || list(s.uses).some(u => files[u])
  }).map(([n]) => n)
  return { repos: Object.keys(files), services }
}

const attribute = (tag, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#10;/g, ' ').replace(/&amp;/g, '&')
/** Single results from a runner: JUnit XML files written during this run, or Go's own JSON output. */
function results(p, runner, run) {
  if (runner.report === 'go-json') {
    const said = {}, out = []
    for (const line of tail(run.log, 50_000_000).split('\n')) {
      let e; try { e = JSON.parse(line) } catch { continue }
      if (!e.Test) continue
      const k = `${e.Package}#${e.Test}`
      if (e.Action === 'output') (said[k] ??= []).push(e.Output)
      if (['pass', 'fail', 'skip'].includes(e.Action)) out.push({ group: e.Package, name: e.Test, state: e.Action, why: reasons((said[k] ?? []).join('').replace(/^\s*(===|---).*$/gm, ''), 2) })
    }
    return out
  }
  const at = resolve(placeOf(p, runner), runner.report), files = []
  const walk = f => { if (!existsSync(f)) return; const s = statSync(f); if (s.isDirectory()) readdirSync(f).forEach(n => walk(join(f, n))); else if (f.endsWith('.xml') && s.mtimeMs >= Math.floor(run.begun / 1000) * 1000) files.push(f) }
  walk(at)
  return files.flatMap(f => [...readFileSync(f, 'utf8').matchAll(/<testcase\b((?:[^>"]|"[^"]*")*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map(([, tag, body = '']) => {
    const fault = /<(failure|error)\b((?:[^>"]|"[^"]*")*)>?([^<]*)/.exec(body)
    return { group: attribute(tag, 'classname') ?? '', name: attribute(tag, 'name') ?? '', state: fault ? 'fail' : /<skipped\b/.test(body) ? 'skip' : 'pass',
      why: fault ? reasons(attribute(fault[2], 'message') || fault[3] || fault[1], 2) : [] }
  }))
}
/** "Class#method", "Class" or the test's own name; parameterized runs of one test all count. */
function matches(test, r) {
  const [group, name] = test.includes('#') ? test.split('#') : [null, test]
  const same = r.name === name || (r.name.startsWith(name) && '([/ '.includes(r.name[name.length]))
  const inGroup = g => r.group === g || r.group.endsWith(`.${g}`) || r.group.endsWith(`/${g}`)
  return group === null ? same || inGroup(name) : same && inGroup(group)
}

async function test(p, names, o) {
  const { cases, changed } = select(p, names, o), begun = Date.now()
  if (changed) say(`changed: ${changed.repos.join(', ') || 'nothing'}; services affected: ${changed.services.join(', ') || 'none in the map'}`)
  const scenarios = [...new Set(cases.map(c => c.id))]
  if (changed) { const bare = changed.services.filter(n => !Object.values(p.scenarios).some(s => s.touches.includes(n))); if (bare.length) say(`no scenario covers: ${bare.join(', ')}`) }
  if (!cases.length) { say('no test case matches, so nothing is proven'); return 2 }
  if (o.list) { for (const id of scenarios) say(`${id} (${p.scenarios[id].area}): ${p.scenarios[id].what ?? ''}\n    ${cases.filter(c => c.id === id).map(c => c.c).join(', ')}`); say(`${plural(cases.length, 'case')} in ${plural(scenarios.length, 'scenario')}`); return 0 }
  localDocker()
  const wanted = [...new Set(cases.flatMap(c => c.s.touches))]
  if (o.up && wanted.length) await up(p, wanted)
  const off = new Set((await Promise.all(wanted.map(async n => await isReady(p, n) === false && n))).filter(Boolean))
  const done = [], put = (c, state, why = [], log) => done.push({ ...c, state, why, log })
  const jobs = new Map()
  for (const c of cases) {
    const missing = c.s.touches.filter(n => off.has(n))
    if (missing.length && !c.s.offline) { put(c, 'skip', [`${missing.join(', ')} is not running (add --up)`]); continue }
    const r = c.spec.runner && p.runners[c.spec.runner], together = r?.report && !(c.s.alone)
    // one call for every case of the same runner with the same preparation; a runner without a report is asked case by case
    const key = JSON.stringify([together ? c.spec.runner : [c.id, r?.report ? c.spec.runner : c.c], list(c.s.prepare)])
    if (!jobs.has(key)) jobs.set(key, [])
    jobs.get(key).push(c)
  }
  const work = async group => {
    const first = group[0], runner = first.spec.runner && p.runners[first.spec.runner], label = runner?.report ? `test-${first.spec.runner}-${first.id}` : `test-${first.id}-${first.c}`
    try {
      for (const t of list(first.s.prepare)) {
        const r = await series(p, t, o.values)
        if (!r.ok) return group.forEach(c => put(c, 'skip', [`its preparation "${t}" failed`, ...r.why], r.log))
      }
      const tests = [...new Set(group.map(c => c.spec.test).filter(Boolean))]
      const r = await execute(p, runner || first.spec, { values: { ...o.values, tests, case: first.c, scenario: first.id }, label })
      if (!runner?.report) return put(first, r.ok ? 'pass' : 'fail', r.why, r.log)
      const got = results(p, runner, r)
      for (const c of group) {
        const own = got.filter(x => c.spec.test && matches(c.spec.test, x)), fault = own.find(x => x.state === 'fail')
        if (fault) put(c, 'fail', fault.why, r.log)
        else if (own.some(x => x.state === 'pass')) put(c, 'pass')
        else put(c, 'skip', own.length ? ['the test is switched off'] : ['the runner reported no such test; is its name in the scenario right?', ...(got.length ? [] : r.why)], r.log)
      }
      if (!r.ok && !got.some(x => x.state === 'fail') && got.length) group.forEach(c => { const d = done.find(x => x.id === c.id && x.c === c.c); if (d?.state === 'pass') Object.assign(d, { state: 'skip', why: ['the runner ended with an error', ...r.why], log: r.log }) })
    } catch (e) { if (!(e instanceof Refusal)) throw e; group.forEach(c => put(c, 'skip', [e.message])) }
  }
  const all = [...jobs.values()], alone = all.filter(g => g[0].s.alone || list(g[0].s.prepare).length)
  await pool(all.filter(g => !alone.includes(g)), p.parallel, work)
  await pool(alone, 1, work)
  const count = s => done.filter(d => d.state === s).length
  say(`${count('pass')} passed, ${count('fail')} failed, ${count('skip')} not run (${plural(cases.length, 'case')} in ${plural(scenarios.length, 'scenario')}, ${Math.round((Date.now() - begun) / 1000)} s)`)
  const problems = done.filter(d => d.state !== 'pass').sort((a, b) => a.state.localeCompare(b.state)), groups = new Map()
  for (const d of problems) { const k = `${d.state}\n${d.why.join('\n    ')}\n${d.log ?? ''}`; groups.set(k, [...(groups.get(k) ?? []), `${d.id}/${d.c}`]) }
  for (const [k, ids] of [...groups].slice(0, 20)) {
    const [state, ...rest] = k.split('\n'), log = rest.pop()
    say(`${state === 'fail' ? 'FAILED' : 'NOT RUN'} ${ids.length > 5 ? `${ids.slice(0, 5).join(', ')} and ${ids.length - 5} more` : ids.join(', ')}: ${rest.join('\n')}${log ? `\n    log: ${log}` : ''}`)
  }
  if (groups.size > 20) say(`and ${groups.size - 20} more kinds of problem`)
  write(join(p.state, 'last-test.json'), { at: new Date().toISOString(), cases: done.map(({ id, c, state, why, log }) => ({ case: `${id}/${c}`, state, why, log })) })
  if (problems.length) say(`every result: ${join(p.state, 'last-test.json')}`)
  return count('fail') ? 1 : count('skip') ? 2 : 0
}

// ---- tasks: a named series of commands

async function series(p, name, values) {
  const t = p.tasks[name], steps = list(t.steps)
  for (const [i, c] of steps.entries()) {
    const r = await execute(p, c, { values, label: `task-${name}-${i + 1}` })
    if (!r.ok) return { ...r, why: [`step ${i + 1} of ${steps.length} failed`, ...r.why] }
  }
  return { ok: true, why: [], steps: steps.length }
}
async function task(p, names, o) {
  if (names.length !== 1 || !Object.hasOwn(p.tasks, names[0])) refuse('UNKNOWN_NAME', `Name one task: ${Object.keys(p.tasks).join(', ') || 'the map has none'}.`)
  localDocker()
  const off = (await Promise.all(list(p.tasks[names[0]].needs).map(async n => await isReady(p, n) === false && n))).filter(Boolean)
  if (off.length) refuse('NOT_RUNNING', `${names[0]} needs ${off.join(', ')} running: up ${off.join(' ')}`)
  const r = await series(p, names[0], o.values)
  say(r.ok ? `${names[0]}: done (${plural(r.steps, 'step')})` : `FAILED ${names[0]}: ${r.why.join('\n    ')}\n    log: ${r.log}`)
  return r.ok ? 0 : 1
}

// ---- Git across many repositories

function git(dir, ...args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } })
  return { ok: r.status === 0, out: (r.stdout ?? '').replace(/\s+$/, ''), why: reasons(r.stderr ?? '', 2) }
}
const gitAsync = (p, dir, label, ...args) => new Promise(done => {
  const child = spawn('git', ['-C', dir, ...args], { windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }, stdio: ['ignore', 'ignore', 'pipe'] })
  let err = ''; child.stderr.on('data', d => { err = (err + d).slice(-20_000) })
  child.on('error', () => done({ ok: false, why: ['git is not installed'] })); child.on('close', code => done({ ok: code === 0, why: reasons(err, 2) }))
})
const branchOf = (p, r) => p.repos[r].branch ?? p.git.branch ?? 'main'
const kept = p => new Set(['main', 'master', ...list(p.git.protected), ...Object.keys(p.repos).map(r => branchOf(p, r))])
/** Changed files with renames as their new name; `-z` keeps every letter in a name as it is. */
function changes(dir) {
  const parts = git(dir, 'status', '--porcelain=v1', '-z', '--untracked-files=all').out.split('\0'), out = []
  for (let i = 0; i < parts.length; i++) if (parts[i]) { out.push({ code: parts[i].slice(0, 2), file: parts[i].slice(3) }); if (/[RC]/.test(parts[i].slice(0, 2))) i++ }
  return out
}
const cloned = (p, names) => names.filter(r => existsSync(join(p.home, r, '.git')))
const PRIVATE = /(^|\/)(\.env(\.(?!example|sample|template)[^/]*)?|id_(rsa|ed25519|ecdsa)|[^/]*\.(pem|p12|pfx|jks|keystore)|credentials\.(json|ya?ml))$/i

function gitStatus(p, names) {
  const here = cloned(p, names), quiet = []
  for (const r of here) {
    const dir = join(p.home, r), branch = git(dir, 'branch', '--show-current').out || 'no branch', n = changes(dir).length
    const apart = git(dir, 'rev-list', '--left-right', '--count', `origin/${branchOf(p, r)}...HEAD`).out.split(/\s+/).map(Number)
    const facts = [n && `${n} changed`, apart[1] && `${apart[1]} ahead`, apart[0] && `${apart[0]} behind`].filter(Boolean)
    facts.length || branch !== branchOf(p, r) ? say(`${r} (${branch}): ${facts.join(', ') || 'no changes'}`) : quiet.push(r)
  }
  say(`${quiet.length} without changes on their shared branch, ${names.length - here.length} not cloned. Ahead and behind are as of the last sync.`)
  return 0
}

async function gitSync(p, names) {
  const done = { cloned: [], updated: [], current: [] }, left = [], bad = []
  await pool(names, 6, async r => {
    const dir = join(p.home, r), branch = branchOf(p, r)
    if (!existsSync(dir)) {
      const url = p.repos[r].url ?? (p.git.base && `${p.git.base.replace(/\/?$/, '/')}${r}.git`)
      if (!url || !(/^https:\/\/[^\s@]+$/.test(url) || /^(ssh:\/\/)?git@[\w.-]+[:/][\w./~-]+$/.test(url) || (process.env.ARCADE_RUN_TEST && isAbsolute(url)))) return bad.push([r, ['the map gives no https or git@ address for it, or one with a sign-in inside']])
      mkdirSync(p.home, { recursive: true })
      const c = await gitAsync(p, p.home, r, 'clone', '-q', '--branch', branch, '--', url, r)
      return c.ok ? done.cloned.push(r) : bad.push([r, c.why])
    }
    if (!existsSync(join(dir, '.git'))) return bad.push([r, ['its folder exists but is not a repository']])
    const f = await gitAsync(p, dir, r, 'fetch', '-q', 'origin')
    if (!f.ok) return bad.push([r, f.why])
    const now = git(dir, 'branch', '--show-current').out, n = changes(dir).length
    if (now !== branch) return left.push(`${r} (on ${now || 'no branch'})`)
    if (n) return left.push(`${r} (${n} unsaved)`)
    const before = git(dir, 'rev-parse', 'HEAD').out, m = git(dir, 'merge', '-q', '--ff-only', `origin/${branch}`)
    if (!m.ok) return left.push(`${r} (has its own commits on ${branch})`)
    git(dir, 'rev-parse', 'HEAD').out === before ? done.current.push(r) : done.updated.push(r)
  })
  say(`${done.cloned.length} cloned, ${done.updated.length} updated, ${done.current.length} already current, ${left.length} left as they are, ${bad.length} failed`)
  if (left.length) say(`left alone, work in progress: ${left.sort().join(', ')}`)
  for (const [r, w] of bad) say(`FAILED ${r}: ${w.join('\n    ')}`)
  return bad.length ? 1 : 0
}

function workBranch(p, o) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/.test(o.ticket ?? '')) refuse('USAGE', 'Give --ticket with the ticket number.')
  const pattern = p.git.work ?? '{ticket}-{name}'
  return name => pattern.replace('{ticket}', o.ticket).replace('{name}', name)
}
function gitStart(p, names, o) {
  if (!names.length || !NAME.test(o.name ?? '')) refuse('USAGE', 'git start --ticket T --name short-name <repositories>')
  const branch = workBranch(p, o)(o.name), here = cloned(p, names), bad = [], made = []
  for (const r of names.filter(x => !here.includes(x))) bad.push([r, ['not cloned yet: git sync']])
  if (kept(p).has(branch)) refuse('PROTECTED', `${branch} is a shared branch.`)
  for (const r of here) {
    const dir = join(p.home, r)
    if (git(dir, 'branch', '--show-current').out === branch) { made.push(r); continue }
    const f = git(dir, 'fetch', '-q', 'origin')
    const exists = git(dir, 'rev-parse', '-q', '--verify', `refs/heads/${branch}`).ok
    // Git itself refuses when unsaved work would be overwritten
    const c = !f.ok ? f : exists ? git(dir, 'switch', '-q', branch) : git(dir, 'switch', '-q', '--no-track', '-c', branch, `origin/${branchOf(p, r)}`)
    c.ok ? made.push(r) : bad.push([r, c.why])
  }
  say(`${made.length} on ${branch}: ${made.join(', ') || 'none'}`)
  for (const [r, w] of bad) say(`FAILED ${r}: ${w.join('\n    ')}`)
  return bad.length ? 1 : 0
}

/** Shows what would be sent; only --yes commits, pushes and opens the pull requests. */
function gitSubmit(p, names, o) {
  if (!o.message?.trim() || o.message.length > 500) refuse('USAGE', 'Give --message with what the change does (up to 500 characters).')
  const pattern = workBranch(p, o)('\0'), [head, rest] = pattern.split('\0')
  const isWork = b => b.startsWith(head) && b.endsWith(rest) && b.length > pattern.length - 1
  const named = names.length > 0, plan = [], bad = []
  for (const r of cloned(p, named ? names : Object.keys(p.repos))) {
    const dir = join(p.home, r), branch = git(dir, 'branch', '--show-current').out
    if (!branch || kept(p).has(branch) || !isWork(branch)) { if (named) bad.push([r, [`it is on ${branch || 'no branch'}, not on a branch of ${o.ticket}`]]); continue }
    const files = changes(dir), ahead = Number(git(dir, 'rev-list', '--count', `origin/${branchOf(p, r)}..HEAD`).out || 0)
    const secret = files.find(f => !f.code.includes('D') && PRIVATE.test(f.file))
    if (secret) bad.push([r, [`${secret.file} looks like a private file; add it to .gitignore or remove it`]])
    else if (files.length || ahead) plan.push({ r, dir, branch, files, ahead })
  }
  for (const x of plan) say(`${x.r} (${x.branch} into ${branchOf(p, x.r)}): ${x.files.length} files to commit${x.ahead ? `, ${plural(x.ahead, 'commit')} already made` : ''}${x.files.length ? `\n    ${x.files.slice(0, 12).map(f => f.file).join(', ')}${x.files.length > 12 ? ` and ${x.files.length - 12} more` : ''}` : ''}`)
  if (!plan.length) say(`nothing to send for ${o.ticket}`)
  if (!o.yes) {
    for (const [r, w] of bad) say(`WOULD NOT SEND ${r}: ${w.join(' ')}`)
    if (plan.length) say('Nothing was sent. Check the list, then add --yes to commit, push and open the pull requests.')
    return bad.length ? 1 : 0
  }
  const sent = []
  for (const x of plan) {
    if (x.files.length) {
      const c = [git(x.dir, 'add', '--all'), git(x.dir, 'commit', '-q', '-m', `${o.ticket}: ${o.message.trim()}`)].find(a => !a.ok)
      if (c) { bad.push([x.r, c.why]); continue }
    }
    const leaks = spawnSync(process.execPath, [join(HERE, 'check.mjs'), 'secrets', x.dir, '--base', `origin/${branchOf(p, x.r)}`], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 << 20 })
    if (leaks.status === 1) { bad.push([x.r, ['the secrets check found something in the commits; they were not pushed']]); continue }
    const push = git(x.dir, 'push', '-q', '-u', 'origin', `HEAD:refs/heads/${x.branch}`)
    if (!push.ok) { bad.push([x.r, push.why]); continue }
    sent.push(`${x.r}: ${pullRequest(p, x, o)}${leaks.status === 0 ? '' : ' (the secrets check is not installed here, so it was not checked)'}`)
  }
  sent.forEach(say)
  for (const [r, w] of bad) say(`NOT SENT ${r}: ${w.join('\n    ')}`)
  say(`${sent.length} pushed, ${bad.length} not`)
  return bad.length ? 1 : 0
}
function pullRequest(p, x, o) {
  if (!/github\.com[:/]/.test(git(x.dir, 'remote', 'get-url', 'origin').out)) return `pushed ${x.branch}; open its pull request on your Git site`
  const gh = (...args) => { const s = startable('gh', args), r = spawnSync(s.file, s.args, { ...s.options, cwd: x.dir, encoding: 'utf8', windowsHide: true }); return { ok: r.status === 0, out: (r.stdout ?? '').trim() } }
  const now = gh('pr', 'view', x.branch, '--json', 'url,state', '--jq', 'select(.state=="OPEN").url')
  if (now.ok && now.out) return now.out
  const made = gh('pr', 'create', '--base', branchOf(p, x.r), '--head', x.branch, '--title', `${o.ticket}: ${o.message.trim().split('\n')[0].slice(0, 120)}`, '--body', o.message.trim())
  return made.ok ? made.out.split('\n').pop() : `pushed ${x.branch}; the pull request could not be opened (is gh installed and signed in?)`
}

// ---- the map, for reading

function show(p, names) {
  const line = (label, items) => { const all = [...new Set(items)].sort(); if (all.length) say(`${label}: ${all.join(', ')}`) }
  const entries = Object.entries
  if (!names.length) {
    say(`${p.name}: ${plural(Object.keys(p.services).length, 'service')}, ${plural(Object.keys(p.repos).length, 'repo')}, ${plural(Object.keys(p.apis).length, 'API')}, ${plural(Object.keys(p.scenarios).length, 'scenario')} with ${plural(Object.values(p.scenarios).reduce((n, s) => n + Object.keys(s.cases ?? {}).length, 0), 'case')}`)
    for (const [g, of] of entries(p.groups)) say(`group ${g}: ${list(of).join(', ')}`)
    line('services in no group', Object.keys(p.services).filter(n => !entries(p.groups).some(([, g]) => list(g).includes(n))))
    for (const area of new Set(Object.values(p.scenarios).map(s => s.area))) line(`scenarios, ${area}`, entries(p.scenarios).filter(([, s]) => s.area === area).map(([k]) => k))
    line('tags', Object.values(p.scenarios).flatMap(s => list(s.tags)))
    for (const [t, x] of entries(p.tasks)) say(`task ${t}: ${x.what ?? plural(list(x.steps).length, 'step')}`)
    line('values --set can change', entries(p.settings).map(([k, v]) => `${k}=${v}`))
    line('no scenario yet', Object.keys(p.services).filter(n => p.services[n].start && !Object.values(p.scenarios).some(s => s.touches.includes(n))))
    return 0
  }
  for (const n of names) {
    let found = false
    if (Object.hasOwn(p.services, n)) {
      const s = p.services[n]; found = true
      say(`service ${n}${s.what ? `: ${s.what}` : ''}`)
      line('  repository', [s.repo, ...list(s.uses)]); line('  needs', list(s.needs)); line('  needed by', entries(p.services).filter(([, x]) => list(x.needs).includes(n)).map(([k]) => k))
      line('  APIs', entries(p.apis).filter(([, a]) => a.service === n).map(([k, a]) => a.call ? `${k} (${a.call})` : k))
      line('  scenarios', entries(p.scenarios).filter(([, x]) => x.touches.includes(n)).map(([k]) => k))
    }
    if (Object.hasOwn(p.apis, n)) {
      const a = p.apis[n]; found = true
      say(`API ${n}: ${a.call ?? ''}`); line('  service', [a.service]); line('  scenarios', entries(p.scenarios).filter(([, x]) => list(x.apis).includes(n)).map(([k]) => k))
    }
    if (Object.hasOwn(p.scenarios, n)) {
      const s = p.scenarios[n]; found = true
      say(`scenario ${n} (${s.area}): ${s.what ?? ''}`); if (s.source) say(`  business source: ${s.source}`)
      line('  APIs', list(s.apis)); line('  services', s.touches); line('  repositories', s.touches.flatMap(x => [p.services[x].repo, ...list(p.services[x].uses)]))
      for (const [c, x] of entries(s.cases ?? {})) say(`  case ${c}${x.what ? `: ${x.what}` : ''}${x.test ? ` [${x.test}]` : ''}`)
    }
    if (Object.hasOwn(p.groups, n)) { found = true; say(`group ${n}`); line('  services', expand(p, [n], 'services')); line('  repositories', expand(p, [n], 'repos')) }
    if (!found && Object.hasOwn(p.repos, n)) { found = true; say(`repository ${n} (${branchOf(p, n)})`); line('  used by', entries(p.services).filter(([, s]) => s.repo === n || list(s.uses).includes(n)).map(([k]) => k)) }
    if (!found) refuse('UNKNOWN_NAME', `${n} is not in the map of ${p.name}.`)
  }
  return 0
}

/** Only facts it can see: names, branches, addresses and npm start scripts. People add needs, ready checks and links. */
function draft(folder) {
  const home = resolve(folder ?? join(HERE, '..', 'development')), services = {}, repos = {}
  if (!existsSync(home)) refuse('NO_FOLDER', `${home} does not exist.`)
  for (const d of readdirSync(home).sort()) {
    const dir = join(home, d)
    if (!existsSync(join(dir, '.git'))) continue
    const url = git(dir, 'remote', 'get-url', 'origin').out, branch = git(dir, 'rev-parse', '--abbrev-ref', 'origin/HEAD').out.replace(/^origin\//, '') || git(dir, 'branch', '--show-current').out
    repos[d] = { ...(/^(https:\/\/[^\s@]+|git@\S+)$/.test(url) ? { url } : {}), ...(branch ? { branch } : {}) }
    const scripts = read(join(dir, 'package.json'))?.scripts ?? {}, script = ['dev', 'start'].find(s => scripts[s])
    if (script) services[d] = { start: { in: d, run: ['npm', 'run', script] }, stays: true }
  }
  if (!Object.keys(repos).length) refuse('NO_REPOSITORIES', `No repositories in ${home}.`)
  say(JSON.stringify({ map: 1, project: basename(home).replace(/[^\w.-]+/g, '-') || 'project', git: { work: '{ticket}-{name}' }, groups: {}, services, repos, apis: {}, tasks: {}, runners: {} }, null, 2))
  return 0
}

// ---- command line

const WITH_VALUE = ['project', 'service', 'api', 'ticket', 'name', 'message', 'set'], PLAIN = ['changed', 'up', 'list', 'yes']
const TAKES = { map: [], up: [], down: [], status: [], why: [], test: ['service', 'api', 'changed', 'up', 'list'], do: [], 'git status': [], 'git sync': [], 'git start': ['ticket', 'name'], 'git submit': ['ticket', 'message', 'yes'] }
async function main(argv) {
  const names = [], o = { values: {} }, used = []
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { names.push(argv[i]); continue }
    const k = argv[i].slice(2)
    if (PLAIN.includes(k)) o[k] = true
    else if (WITH_VALUE.includes(k)) {
      const v = argv[++i]
      if (v === undefined) refuse('USAGE', `--${k} needs a value.`)
      if (k === 'set') { const [, key, value] = /^(\w+)=(.*)$/s.exec(v) ?? []; if (!key || !VALUE.test(value)) refuse('USAGE', '--set takes name=value, in plain letters, numbers and . , : @ / + = - _'); o.values[key] = value } else o[k] = v
    } else refuse('USAGE', `Unknown option --${k}.`)
    used.push(k)
  }
  let action = names.shift()
  if (action === 'git') action = `git ${names.shift()}`
  if (!Object.hasOwn(TAKES, action ?? '')) refuse('USAGE', readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(3, 13).map(l => l.replace(/^\/\/ ?/, '')).join('\n'))
  const extra = used.find(k => !['project', 'set', ...TAKES[action]].includes(k))
  if (extra) refuse('USAGE', `${action} does not take --${extra}.`)
  if (action === 'map' && names[0] === 'draft') return draft(names[1])
  const p = load(o.project)
  for (const k of Object.keys(o.values)) if (['name', 'names', 'tests', 'case', 'scenario'].includes(k)) refuse('USAGE', `--set ${k} is filled in by the program.`)
  Object.assign(p.settings, o.values)
  const services = usual => expand(p, names.length ? names : usual, 'services'), repos = () => expand(p, names.length ? names : ['all'], 'repos')
  const alone = async work => {
    const file = join(p.state, 'busy.json'), other = read(file)
    if (existsSync(file) && !(other?.born && bornAt(other.pid) === other.born) && Date.now() - statSync(file).mtimeMs > 5000) rmSync(file, { force: true }) // left by a call that was stopped
    try { writeFileSync(file, JSON.stringify({ pid: process.pid, born: bornAt(process.pid) }), { flag: 'wx', mode: 0o600 }) }
    catch { refuse('BUSY', 'Another call is starting, stopping or testing this project; try again when it ends.') }
    try { return await work() } finally { rmSync(file, { force: true }) }
  }
  switch (action) {
    case 'map': return show(p, names)
    case 'status': return status(p, services(['all']))
    case 'why': return why(p, names)
    case 'up': return names.length ? alone(() => up(p, services())) : refuse('USAGE', 'Name what to start: services, groups or all.')
    case 'down': return names.length ? alone(() => down(p, services())) : refuse('USAGE', 'Name what to stop: services, groups or all.')
    case 'test': return o.list ? test(p, names, o) : alone(() => test(p, names, o))
    case 'do': return alone(() => task(p, names, o))
    case 'git status': return gitStatus(p, repos())
    case 'git sync': return gitSync(p, repos())
    case 'git start': return gitStart(p, names.length ? expand(p, names, 'repos') : [], o)
    case 'git submit': return gitSubmit(p, names.length ? expand(p, names, 'repos') : [], o)
  }
}

if (!helped(fileURLToPath(import.meta.url))) main(process.argv.slice(2)).then(code => { process.exitCode = code }, e => {
  if (!(e instanceof Refusal)) throw e
  console.error(`${e.code}: ${e.message}`)
  process.exitCode = 2
})
