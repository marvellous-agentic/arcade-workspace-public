// Prepares this computer in one go after the workspace is cloned, and shows whether everything is ready.
//
//   node tools/setup.mjs --arcade <https URL>   create folders, install the programs, lock, connect credentials, ask about the prompt log
//   node tools/setup.mjs status                 what is ready; changes nothing
//   node tools/setup.mjs updates --version V --tree T --minimum M [--force]   what is out of date, part by part, with the command for each
//   node tools/setup.mjs update --version V --tree T                          move to release V, verified against T, the digest Arcade gives
//
// It is safe to run again. Versions of the programs come from toolset.json; the release, its digest and the oldest version still
// allowed come from Arcade (session_current). An update comes only from the repository this workspace was cloned from, only
// forward, and only when its content matches the digest; otherwise nothing changes. The lock makes every shared file and folder
// read-only and leaves development and credentials free. It stops accidents and agents, not the computer's own administrator.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const TOOLS = dirname(fileURLToPath(import.meta.url)), ROOT = dirname(TOOLS)
const MAC = process.platform === 'darwin', WINDOWS = process.platform === 'win32'
const BIN = process.env.GOBIN || join(homedir(), 'go', 'bin')
const GO = { revive: v => ['github.com/mgechev/revive@v' + v, []],
  gitleaks: v => ['github.com/zricethezav/gitleaks/v8@v' + v, ['-ldflags', `-X github.com/zricethezav/gitleaks/v8/version.Version=${v}`]] }

const run = (program, args, options = {}) => {
  const r = spawnSync(program, args, { cwd: ROOT, encoding: 'utf8', windowsHide: true, ...options })
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() }
}
const git = (...args) => run('git', args)
const say = text => console.error(text)
const program = name => join(BIN, WINDOWS ? `${name}.exe` : name)

// Shared entries only: development, credentials and Git's own data stay writable.
function shared() {
  const out = []
  const walk = path => {
    out.push(path)
    if (lstatSync(path).isDirectory()) for (const n of readdirSync(path)) walk(join(path, n))
  }
  for (const n of readdirSync(ROOT)) if (!['.git', 'development', 'credentials'].includes(n)) walk(join(ROOT, n))
  return [...out, ROOT]
}
function lock(on) {
  const paths = shared()
  if (MAC) run('chflags', ['nouchg', ...paths])
  for (const p of paths) {
    const mode = lstatSync(p).mode & 0o777
    chmodSync(p, on ? mode & ~0o222 : mode | 0o200)
  }
  if (MAC && on) run('chflags', ['uchg', ...paths])
}
const locked = () => shared().every(p => WINDOWS && lstatSync(p).isDirectory() ? true : !(lstatSync(p).mode & 0o222))
  && (!MAC || run('ls', ['-ldO', ...shared()]).out.split('\n').every(l => l.includes('uchg')))

function wanted() {
  const { actions } = JSON.parse(readFileSync(join(TOOLS, 'toolset.json'), 'utf8'))
  return Object.values(actions).flatMap(a => Object.values(a)).filter(t => t?.from === 'machine' && t.version && GO[t.tool])
}
const has = (name, version) => existsSync(program(name)) && run(program(name), name === 'revive' ? ['-version'] : ['version']).out.includes(version)
const java = () => Number(/version "(\d+)/.exec(run('java', ['-version']).out)?.[1] ?? 0)

// Runs one of the tools beside this one and returns its answer; the browser questions stay the person's.
function tool(name, ...args) {
  const r = spawnSync(process.execPath, [join(TOOLS, name), ...args], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
  try { return JSON.parse(r.stdout) } catch { return {} }
}

function status() {
  recover()
  const changed = git('status', '--porcelain').out
  const recording = tool('logger.mjs', 'status').status ?? 'OFF'
  const parts = {
    workspace: JSON.parse(readFileSync(join(ROOT, '.arcade', 'manifest.json'), 'utf8')).version,
    folder: ROOT,
    files: changed ? 'CHANGED' : 'ORIGINAL',
    lock: locked() ? 'LOCKED' : 'OPEN',
    development: existsSync(join(ROOT, 'development')) ? 'READY' : 'MISSING',
    ...Object.fromEntries(wanted().map(t => [t.tool, has(t.tool, t.version) ? 'READY' : 'MISSING'])),
    'arcade-index': java() >= 21 && existsSync(join(homedir(), '.cache', 'arcade-index')) ? 'READY' : 'MISSING',
    credentials: tool('credentials.mjs', 'status').status ?? 'NOT_CONNECTED',
    'prompt-log': recording,
  }
  const ready = !Object.entries(parts).some(([k, v]) => !['prompt-log', 'credentials'].includes(k) && ['CHANGED', 'OPEN', 'MISSING'].includes(v))
  return { status: ready ? 'READY' : 'NOT_READY', ...parts, say: 'Nothing runs in the background. The programs run when a check, the code map or a save is asked for.' }
}

const SYSTEM = ['/System', '/usr', '/bin', '/sbin', '/etc', '/Library', '/Applications', '/opt', '/var', '/private/etc', '/private/var',
  'C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData']
const TEMPORARY = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders', '/var/tmp', '/dev/shm', '/sandbox', '/mnt/user-data']
const CLOUD = [/Library[\\/]Mobile Documents/, /Library[\\/]CloudStorage/, /[\\/]iCloud Drive[\\/]/i, /[\\/]OneDrive[^\\/]*[\\/]/i, /[\\/]Dropbox[\\/]/i, /[\\/]Google ?Drive[\\/]/i, /[\\/]Box Sync[\\/]/i]
const under = (path, base) => { const p = resolve(path).toLowerCase(), b = resolve(base).toLowerCase(); return p === b || p.startsWith(b.endsWith(sep) ? b : b + sep) }

/**
 * Whether this folder is a suitable home for the workspace, before anything is changed: {code, message} to refuse,
 * and warnings. Refuses system and temporary folders, a folder inside another Git repository or another workspace,
 * and a folder mounted into a virtual machine, where the lock, the browser return address and keys in the home folder
 * do not work as they should. Warns about cloud-synced folders. `facts` lets the tests describe a computer.
 */
export function place(root, facts = {}) {
  const home = facts.home ?? homedir(), temp = facts.temp ?? tmpdir(), platform = facts.platform ?? process.platform
  const parent = dirname(resolve(root))
  const refuse = (code, message) => ({ code, message, warnings: [] })
  if (TEMPORARY.some(t => under(root, t)) || under(root, temp)) {
    return refuse('TEMPORARY_FOLDER', 'This is a temporary or sandbox folder that can disappear. Choose a lasting folder, such as one in your home folder, and clone there.')
  }
  if (SYSTEM.some(s => under(root, s)) && !under(root, home)) {
    return refuse('SYSTEM_FOLDER', 'This is a system folder. Choose a folder of your own, such as one in your home folder.')
  }
  const above = () => { const r = run('git', ['-C', parent, 'rev-parse', '--show-toplevel']); return r.ok ? r.out : null }
  const repository = 'repositoryAbove' in facts ? facts.repositoryAbove : above()
  if (repository) return refuse('INSIDE_REPOSITORY', `This folder is inside another Git repository (${repository}). Clone the workspace outside it.`)
  for (let d = parent; ; d = dirname(d)) {
    if ((facts.workspaceAt ?? (x => existsSync(join(x, '.arcade', 'manifest.json'))))(d)) {
      return refuse('INSIDE_WORKSPACE', `This folder is inside the workspace at ${d}. Use that one; do not clone another inside it.`)
    }
    if (dirname(d) === d) break
  }
  const mounted = 'mount' in facts ? facts.mount : mountOf(root, platform)
  if (mounted) {
    return refuse('MOUNTED_FOLDER', `This shell runs in a virtual machine and the folder is mounted from another computer (${mounted}). There the shared files cannot be locked reliably, `
      + 'the browser cannot return to this shell for the sign-in questions, and keys kept in this home folder may not last. Run the setup in a terminal on the computer itself.')
  }
  const warnings = CLOUD.some(c => c.test(resolve(root) + sep))
    ? ['This folder is synced to a cloud drive. Syncing can undo the lock and copy the credentials folder to other devices. A folder outside the cloud drive is safer.'] : []
  return { code: null, message: null, warnings }
}

/** The file system type when the folder is a virtual machine mount (9p, virtiofs, fuse, vboxsf, ...); Linux only. */
function mountOf(root, platform) {
  if (platform !== 'linux' || !existsSync('/proc/mounts')) return null
  let best = null
  for (const line of readFileSync('/proc/mounts', 'utf8').split('\n')) {
    const [, point, type] = line.split(' ')
    if (point && under(root, point) && (!best || point.length > best.point.length)) best = { point, type }
  }
  return best && /^(9p|virtiofs|fuse\..*|fuse|vboxsf|vmhgfs.*|prl_fs|sshfs|grpcfuse|fakeowner)$/.test(best.type) ? `${best.type} at ${best.point}` : null
}

function setup(arcade, pulled) {
  const problems = []
  if (!existsSync(join(ROOT, '.arcade', 'manifest.json'))) return { status: 'REFUSED', code: 'NOT_A_WORKSPACE', message: 'Run this inside a clone of the workspace.' }
  // the setup tests build their machine in a temporary folder; nothing else sets this
  const where = process.env.ARCADE_SETUP_TEST_MACHINE === '1' ? { code: null, warnings: [] } : place(ROOT)
  if (where.code) return { status: 'REFUSED', code: where.code, message: where.message }
  for (const w of where.warnings) say(w)
  recover()
  // Updating is a separate, verified step (update). An older version that pulled already calls this with --pulled.
  if (!pulled && git('status', '--porcelain').out) return { status: 'REFUSED', code: 'FILES_CHANGED', message: CHANGED }
  say('1/6 Preparing the folders')
  remember()
  mkdirSync(join(ROOT, 'development'), { recursive: true })
  mkdirSync(join(ROOT, 'credentials'), { recursive: true, mode: 0o700 })
  say('2/6 Locking the shared files')
  lock(true)
  say('3/6 Installing the check programs')
  const go = run('go', ['version']).ok
  for (const t of wanted()) {
    if (has(t.tool, t.version)) continue
    if (!go) { problems.push(`${t.tool} needs Go 1.27 or later.`); continue }
    const [path, flags] = GO[t.tool](t.version)
    const r = run('go', ['install', ...flags, path], { env: { ...process.env, GOBIN: BIN } })
    if (!r.ok) problems.push(`${t.tool} did not install: ${r.out.split('\n').at(-1)}`)
  }
  say('4/6 Preparing the code map')
  if (java() < 21) problems.push('The code map needs Java 21 or later.')
  else {
    const r = run('java', ['-jar', join(TOOLS, 'arcade-index.jar'), 'setup'])
    if (!r.ok) problems.push(`The code map is not ready: ${r.out.split('\n').at(-1)}`)
  }
  if (arcade) {
    if (tool('credentials.mjs', 'sync').status !== 'CONNECTED') {
      say('5/6 Team credentials: answer the question in your browser')
      const answer = tool('credentials.mjs', 'connect', '--arcade', arcade)
      if (answer.status !== 'CONNECTED' && answer.code !== 'DECLINED') problems.push(`Credentials are not connected: ${answer.message ?? 'it did not start.'}`)
    }
    say('6/6 Prompt log: answer the question in your browser')
    const answer = tool('logger.mjs', 'install', '--arcade', arcade)
    if (answer.status !== 'INSTALLED' && answer.code !== 'DECLINED') problems.push(`The prompt log is off: ${answer.message ?? 'it did not start.'}`)
  }
  return { ...status(), problems }
}

// ---- updates

const CHANGED = 'Shared files were changed here, so nothing is updated. Keep what you need elsewhere, then clone the workspace again.'
const PENDING = () => join(ROOT, '.git', 'arcade-update.json'), ORIGIN = () => join(ROOT, '.git', 'arcade-origin'), CHECKED = () => join(ROOT, '.git', 'arcade-update-checked')
const DAY = 24 * 60 * 60 * 1000
const parse = v => (/^\d+\.\d+\.\d+$/.test(v ?? '') ? v.split('.').map(Number) : null)
const compare = (a, b) => { const x = parse(a), y = parse(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0 }
const installed = () => JSON.parse(readFileSync(join(ROOT, '.arcade', 'manifest.json'), 'utf8')).version
const tree = ref => { const r = git('rev-parse', `${ref}^{tree}`); return r.ok ? r.out : null }
const origin = () => git('remote', 'get-url', 'origin').out

// The repository the workspace came from, kept beside Git's own data on the first run; an update never follows a changed one.
function remember() { if (!existsSync(ORIGIN()) && origin()) writeFileSync(ORIGIN(), origin() + '\n') }

/** An update stopped half way (power, a closed terminal) is finished when its content arrived whole, or undone; either way locked. */
function recover() {
  if (!existsSync(PENDING())) return null
  const { from, to, digest } = JSON.parse(readFileSync(PENDING(), 'utf8'))
  lock(false)
  const arrived = git('rev-parse', 'HEAD').out === to && tree('HEAD') === digest && !git('status', '--porcelain').out
  if (!arrived) git('reset', '-q', '--hard', from) // shared files only: development and credentials are ignored by Git and stay as they are
  lock(true)
  rmSync(PENDING(), { force: true })
  return arrived ? 'FINISHED' : 'UNDONE'
}

/** Moves the shared files to release `version`, whose Git tree must be `digest`. Development, credentials and the prompt log are not touched. */
function update(version, digest) {
  const refuse = (code, message, extra = {}) => ({ status: 'REFUSED', code, message, version: installed(), lock: locked() ? 'LOCKED' : 'OPEN', ...extra })
  if (!existsSync(join(ROOT, '.arcade', 'manifest.json'))) return { status: 'REFUSED', code: 'NOT_A_WORKSPACE', message: 'Run this inside a clone of the workspace.' }
  if (!parse(version) || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(digest ?? '')) return refuse('USAGE', 'Give the version and the digest exactly as session_current shows them.')
  const recovered = recover()
  if (git('status', '--porcelain').out) return refuse('FILES_CHANGED', CHANGED)
  remember()
  if (readFileSync(ORIGIN(), 'utf8').trim() !== origin()) {
    return refuse('REPOSITORY_CHANGED', 'This workspace now points at another repository than the one it was cloned from. Nothing is updated; tell the Arcade operator.')
  }
  if (compare(version, installed()) <= 0) return { status: 'CURRENT', version: installed(), ...(recovered && { recovered }) }
  if (!git('fetch', '-q', 'origin').ok) return refuse('OFFLINE', 'The workspace repository cannot be reached. Nothing changed; try again later.')
  const target = git('rev-parse', '@{u}').out
  if (tree(target) !== digest) {
    return refuse('DIGEST_MISMATCH', 'What the repository holds does not match the release Arcade announced. Nothing changed and the files stay locked. Report this to the Arcade operator; do not update by hand.')
  }
  const arriving = JSON.parse(git('show', `${target}:.arcade/manifest.json`).out || '{}').version
  if (arriving !== version || !git('merge-base', '--is-ancestor', 'HEAD', target).ok) {
    return refuse('NOT_FORWARD', 'The repository does not hold that release as a step forward from this one. Nothing changed.')
  }
  const from = git('rev-parse', 'HEAD').out, before = installed()
  writeFileSync(PENDING(), JSON.stringify({ from, to: target, digest }))
  lock(false)
  if (process.env.ARCADE_SETUP_TEST_STOP === 'before') process.exit(9) // the tests stop here to rehearse an interruption
  const moved = git('merge', '-q', '--ff-only', target).ok && tree('HEAD') === digest
  if (process.env.ARCADE_SETUP_TEST_STOP === 'after') process.exit(9)
  if (!moved) {
    git('reset', '-q', '--hard', from)
    lock(true)
    rmSync(PENDING(), { force: true })
    return refuse('NOT_UPDATED', 'The update did not apply; the previous version is back and locked.')
  }
  rmSync(PENDING(), { force: true })
  const changed = git('diff', '--name-only', from, 'HEAD').out.split('\n').filter(Boolean)
  // the rest (programs, code map, folders a new version knows) runs from the version that just arrived, which locks; no new questions
  const rest = spawnSync(process.execPath, [join(TOOLS, 'setup.mjs'), '--pulled'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  let after = {}
  try { after = JSON.parse(rest.stdout) } catch { /* reported below */ }
  // only when the new version stopped before it locked; it may know open folders that this one does not
  if (lstatSync(join(ROOT, 'AGENTS.md')).mode & 0o222) lock(true)
  return { status: 'UPDATED', from: before, to: installed(), changed, problems: after.problems ?? ['The new version did not finish its setup; run node tools/setup.mjs.'],
    say: 'Re-read AGENTS.md now. Tell the person in one line what changed.' }
}

/** Part by part: CURRENT, UPDATE_AVAILABLE or UPDATE_REQUIRED, each with its command. Checked at most once a day unless forced. */
function updates(version, digest, minimum, force) {
  if (!existsSync(join(ROOT, '.arcade', 'manifest.json'))) return { status: 'REFUSED', code: 'NOT_A_WORKSPACE', message: 'Run this inside a clone of the workspace.' }
  if (!parse(version) || !parse(minimum) || !digest) return { status: 'REFUSED', code: 'USAGE', message: 'Give the version, digest and minimum exactly as session_current shows them.' }
  if (!force && existsSync(CHECKED()) && Date.now() - statSync(CHECKED()).mtimeMs < DAY) return { status: 'SKIPPED', say: 'Checked within the last day.' }
  recover()
  const node = `node ${basename(ROOT)}/tools/setup.mjs`
  const have = installed(), changed = !!git('status', '--porcelain').out
  const parts = {}
  parts.workspace = compare(have, version) >= 0 ? { state: 'CURRENT', version: have }
    : { state: compare(have, minimum) < 0 ? 'UPDATE_REQUIRED' : 'UPDATE_AVAILABLE', version: have, latest: version,
        command: changed ? null : `${node} update --version ${version} --tree ${digest}`, ...(changed && { blocked: CHANGED }) }
  for (const t of wanted()) parts[t.tool] = has(t.tool, t.version) ? { state: 'CURRENT', version: t.version } : { state: 'UPDATE_REQUIRED', version: t.version, command: node }
  parts['arcade-index'] = java() >= 21 && existsSync(join(homedir(), '.cache', 'arcade-index')) ? { state: 'CURRENT' } : { state: 'UPDATE_REQUIRED', command: node }
  const log = tool('logger.mjs', 'status'), credentials = tool('credentials.mjs', 'status')
  const signIn = `${node} --arcade <Arcade address>`
  parts.permissions = log.problem === 'SIGN_IN_AGAIN' || credentials.status === 'SIGN_IN_AGAIN'
    ? { state: 'UPDATE_REQUIRED', say: 'Sign in again: the person answers in the browser.', command: signIn } : { state: 'CURRENT' }
  const machine = []
  const need = (program, ok, found, wantedText, how) => { if (!ok) machine.push({ program, found, needed: wantedText, command: how, say: 'Ask the person before changing it.' }) }
  need('node', Number(process.versions.node.split('.')[0]) >= 24, process.versions.node, '24 or later', MAC ? 'brew install node@24' : 'install Node 24 from nodejs.org')
  need('java', java() >= 21, String(java() || 'none'), '21 or later', MAC ? 'brew install openjdk@21' : 'install Java 21')
  const go = /go(\d+)\.(\d+)/.exec(run('go', ['version']).out)
  need('go', go && (Number(go[1]) > 1 || Number(go[2]) >= 27), go ? `${go[1]}.${go[2]}` : 'none', '1.27 or later', MAC ? 'brew install go' : 'install Go from go.dev')
  writeFileSync(CHECKED(), new Date().toISOString())
  const worst = Object.values(parts).some(p => p.state === 'UPDATE_REQUIRED') ? 'UPDATE_REQUIRED' : Object.values(parts).some(p => p.state === 'UPDATE_AVAILABLE') ? 'UPDATE_AVAILABLE' : 'CURRENT'
  return { status: worst, parts, machine, say: 'Run these between steps, never in the middle of one. They need no new question; programs on this computer (git, node, go, java) need the person\'s yes.' }
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2)
  const at = args.indexOf('--arcade'), arcade = at < 0 ? null : args[at + 1]
  const value = name => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1] }
  const result = args[0] === 'status' ? status()
    : args[0] === 'update' ? update(value('--version'), value('--tree'))
    : args[0] === 'updates' ? updates(value('--version'), value('--tree'), value('--minimum'), args.includes('--force'))
    : args.length && !args[0].startsWith('--')
    ? { status: 'REFUSED', code: 'USAGE', message: `Run ${basename(process.argv[1])} --arcade <URL>, or status.` } : setup(arcade, args.includes('--pulled'))
  if (result) {
    console.log(JSON.stringify(result, null, 2))
    if (!['READY', 'UPDATED', 'CURRENT', 'UPDATE_AVAILABLE', 'UPDATE_REQUIRED', 'SKIPPED'].includes(result.status)) process.exitCode = result.status === 'REFUSED' ? 2 : 1
  }
}
