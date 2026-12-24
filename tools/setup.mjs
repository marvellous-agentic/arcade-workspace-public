// Prepares this computer in one go after the workspace is cloned, and shows whether everything is ready.
//
//   node tools/setup.mjs --arcade <https URL>   create folders, install the programs, lock, connect credentials, ask about the prompt log
//   node tools/setup.mjs status                 what is ready; changes nothing
//   node tools/setup.mjs folder                 put Arcade's lines in the folder that holds the workspace, so agents opened there follow it
//   node tools/setup.mjs skills                 list the skills here and show them to new conversations; run it after changing one
//   node tools/setup.mjs updates --version V --tree T --minimum M [--force]   what is out of date, part by part, with the command for each
//   node tools/setup.mjs update --version V --tree T                          move to release V, verified against T, the digest Arcade gives
//   node tools/setup.mjs move --tree T --repository R [--workspace DIR]       move to the repository Arcade names, verified against T
//
// It is safe to run again. Versions of the programs come from toolset.json; the release, its digest and the oldest version still
// allowed come from Arcade (session_current). An update comes only from the repository this workspace was cloned from, only
// forward, and only when its content matches the digest; otherwise nothing changes. The lock makes every shared file and folder
// read-only and leaves development, credentials and my-skills free. It stops accidents and agents, not the computer's own administrator.
// On Windows the lock is read-only files plus a rule denying the person changing, adding, renaming or deleting shared entries;
// the person can lift it (an update does), so it stops accidents and agents there too, not a deliberate change.
// Go and Java are optional: without Go the names and secrets checks are missing, without Java the code map; the rest is READY.
import { spawnSync } from 'node:child_process'
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { again, helped, pause, personSid, privateDir, startable, system32, workingFolder } from './signin.mjs'

const TOOLS = dirname(fileURLToPath(import.meta.url))
let ROOT = dirname(TOOLS) // move may name another workspace: Arcade's command runs a newer setup from outside it
const MAC = process.platform === 'darwin', WINDOWS = process.platform === 'win32'
const BIN = process.env.GOBIN || join(homedir(), 'go', 'bin')
const GO = { revive: v => ['github.com/mgechev/revive@v' + v, []],
  gitleaks: v => ['github.com/zricethezav/gitleaks/v8@v' + v, ['-ldflags', `-X github.com/zricethezav/gitleaks/v8/version.Version=${v}`]] }

const run = (program, args, options = {}) => {
  const start = startable(program, args)
  const r = spawnSync(start.file, start.args, { cwd: ROOT, encoding: 'utf8', windowsHide: true, ...start.options, ...options })
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() }
}
const git = (...args) => run('git', args)
const say = text => console.error(text)
const program = name => join(BIN, WINDOWS ? `${name}.exe` : name)

// Shared entries only: development, credentials, the person's own skills and Git's own data stay writable.
function shared() {
  const out = []
  const walk = path => {
    out.push(path)
    if (lstatSync(path).isDirectory()) for (const n of readdirSync(path)) walk(join(path, n))
  }
  for (const n of readdirSync(ROOT)) if (!['.git', 'development', 'my-skills', 'credentials'].includes(n)) walk(join(ROOT, n))
  return [...out, ROOT]
}
function lock(on) {
  const paths = shared()
  if (MAC) run('chflags', ['nouchg', ...paths])
  if (WINDOWS && !on) deny(paths, false)
  for (const p of paths) {
    if (WINDOWS && lstatSync(p).isDirectory()) continue // Windows ignores read-only on folders
    const mode = lstatSync(p).mode & 0o777
    again(() => chmodSync(p, on ? mode & ~0o222 : mode | 0o200))
  }
  if (MAC && on) run('chflags', ['uchg', ...paths])
  if (WINDOWS && on) deny(paths, true)
}
// Windows: a read-only file can still be renamed away or replaced through its folder. This denies the person, by their
// security id, deleting, writing and adding in each shared entry (no inheritance, so development and credentials stay free).
// A process that holds the backup and restore privileges (an elevated administrator's Git Bash) is not stopped by it.
const FILE_DENY = '(DE,WD,AD,WEA,WA)', FOLDER_DENY = '(DE,WD,AD,WEA,WA,DC)'
function deny(paths, on) {
  const who = personSid()
  if (!who) return
  for (const p of paths) run(system32('icacls'), [p, ...(on ? ['/deny', `*${who}:${lstatSync(p).isDirectory() ? FOLDER_DENY : FILE_DENY}`] : ['/remove:d', `*${who}`]), '/q'])
}
// On Windows a folder is locked when nothing can be made in it.
const closed = dir => { const f = join(dir, `.arcade-probe-${process.pid}`); try { closeSync(openSync(f, 'wx')) } catch { return true } rmSync(f, { force: true }); return false }
const locked = () => shared().every(p => WINDOWS && lstatSync(p).isDirectory() ? closed(p) : !(lstatSync(p).mode & 0o222))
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

// What each optional program is for, and how to install it here. The agent asks the person before running a command.
const INSTALL = {
  node: { mac: 'brew install node@24', windows: 'winget install --id OpenJS.NodeJS.LTS -e', other: 'install Node 24 or later from nodejs.org' },
  java: { mac: 'brew install openjdk@21', windows: 'winget install --id Microsoft.OpenJDK.21 -e', other: 'install Java 21 or later, such as openjdk-21-jdk' },
  go: { mac: 'brew install go', windows: 'winget install --id GoLang.Go -e', other: 'install Go 1.27 or later from go.dev' },
}
const installing = name => INSTALL[name][MAC ? 'mac' : WINDOWS ? 'windows' : 'other']
const AFTER = WINDOWS ? ' Then open a new terminal and run the setup again.' : ' Then run the setup again.'
const OPTIONAL = { revive: 'go', gitleaks: 'go', 'arcade-index': 'java' }
const FOR = { go: 'the names check (revive) and the secrets check (gitleaks) on every project, and the format check on Go projects',
  java: 'the code map (arcade-index) and, with Maven, the format and names checks on Java projects' }
const goRuns = () => run('go', ['version']).ok
function missingFunctions(parts) {
  const out = []
  for (const program of ['go', 'java']) {
    const absent = Object.entries(OPTIONAL).filter(([part, needs]) => needs === program && parts[part] === 'MISSING').map(([part]) => part)
    if (!absent.length) continue
    const present = program === 'go' ? goRuns() : java() >= 21
    out.push(present ? { functions: absent, needed_for: FOR[program], command: `node ${quoted()}/tools/setup.mjs`, say: 'Run the setup again; it installs them.' }
      : { functions: absent, program, needed_for: FOR[program], command: installing(program), say: `Ask the person before running it.${AFTER} Everything else works without it.` })
  }
  return out
}
// The workspace folder as the commands name it, in quotes when it has spaces or other letters; the same in PowerShell, cmd and Git Bash.
const quoted = () => /^[\w.-]+$/.test(basename(ROOT)) ? basename(ROOT) : `"${basename(ROOT)}"`

// The folder that holds the workspace is the one people open, so its CLAUDE.md (Claude Code) and AGENTS.md (other agents)
// lead to the workspace's own AGENTS.md. Claude Code reads that again at every start and after every context clean-up.
// Only the marked lines are ours; the person's own text in these files stays as it is.
// Skills: one folder each with a SKILL.md, the company's in skills (shared, locked) and the person's own in my-skills. Only
// their names and descriptions go into the lines below, so every agent sees them and opens a skill when it fits.
const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/, LONGEST = 300
function described(text) {
  const head = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\s*(\r?\n|$)/.exec(text)?.[1]
  if (head === undefined) return {}
  const field = name => {
    const all = head.split(/\r?\n/), i = all.findIndex(l => l.startsWith(`${name}:`))
    if (i < 0) return ''
    const first = all[i].slice(name.length + 1).trim(), rest = []
    for (const l of all.slice(i + 1)) { if (!/^\s+\S/.test(l)) break; rest.push(l.trim()) }
    return [/^[>|][+-]?$/.test(first) ? '' : first, ...rest].join(' ').trim().replace(/^(["'])(.*)\1$/, '$2')
  }
  return { name: field('name'), description: field('description').replace(/<!--|-->/g, ' ').replace(/\s+/g, ' ').trim() }
}
function skills() {
  const found = [], problems = []
  for (const [dir, from] of [['skills', 'company'], ['my-skills', 'personal']]) {
    const base = join(ROOT, dir)
    if (!existsSync(base)) continue
    for (const n of readdirSync(base).sort()) {
      const file = join(base, n, 'SKILL.md'), path = `${dir}/${n}/SKILL.md`
      if (n.startsWith('.') || !statSync(join(base, n), { throwIfNoEntry: false })?.isDirectory()) continue
      const { name, description } = existsSync(file) ? described(readFileSync(file, 'utf8')) : {}
      if (!existsSync(file)) problems.push(`${dir}/${n} has no SKILL.md.`)
      else if (!SKILL_NAME.test(n) || name !== n) problems.push(`${path}: name must be the same as its folder, in small letters, numbers and dashes.`)
      else if (!description) problems.push(`${path}: add a description that says when to use it.`)
      else if (found.some(s => s.name === n)) problems.push(`${path} is not used: the company has a skill with that name.`)
      else found.push({ name: n, from, description: description.length > LONGEST ? `${description.slice(0, LONGEST - 1).trimEnd()}…` : description, file: path })
    }
  }
  return { found, problems }
}
const skillLines = () => {
  const { found } = skills()
  return found.length ? `\n\nSkills. When a description fits the request, read that file first, then follow it:\n${found.map(s => `- ${s.name} (${s.from}): ${s.description} File: ${basename(ROOT)}/${s.file}`).join('\n')}` : ''
}
/** Lists the skills and refreshes them in the working folder's marked lines, only where those lines already are. */
function showSkills() {
  const { found, problems } = skills()
  const written = workingFolder(ROOT) ? prepareFolder(true).written : []
  return { status: 'READY', skills: found, problems, written, say: 'Read a skill\'s file when its description fits the request. New conversations see this list by themselves.' }
}

const START = '<!-- arcade:start -->', END = '<!-- arcade:end -->'
const LEADS = ['CLAUDE.md', 'AGENTS.md']
const lines = () => `${START}
# Arcade

@${basename(ROOT).replaceAll(' ', '\\ ')}/AGENTS.md

This folder is an Arcade working folder. If the text of ${basename(ROOT)}/AGENTS.md is not shown above, read it first. Follow it; its paths start from ${basename(ROOT)}. Before working in a project, also read that project's own AGENTS.md or CLAUDE.md.${skillLines()}
${END}`
const marked = text => { const a = text.indexOf(START), b = text.indexOf(END); return a >= 0 && b > a ? [a, b + END.length] : null }
const textOf = file => existsSync(file) ? readFileSync(file, 'utf8') : ''
function folderState() {
  const folder = workingFolder(ROOT)
  if (!folder) return 'NOT_USED'
  const have = LEADS.map(n => { const text = textOf(join(folder, n)), at = marked(text); return at ? text.slice(...at) === lines() ? 'READY' : 'OLD' : 'MISSING' })
  return have.includes('MISSING') ? 'MISSING' : have.includes('OLD') ? 'OLD' : 'READY'
}
/** Writes the marked lines. With `refresh`, only where they already are: a new release never adds files nobody agreed to. */
function prepareFolder(refresh) {
  const folder = workingFolder(ROOT)
  if (!folder) {
    return { status: 'NOT_USED', say: `The workspace sits in a folder for everything (${dirname(ROOT)}), so nothing was written there. Open ${ROOT} itself in the agent, or keep the workspace in a folder of its own.` }
  }
  const written = []
  for (const name of LEADS) {
    const file = join(folder, name), text = textOf(file), at = marked(text)
    if (!at && refresh) continue
    const next = at ? text.slice(0, at[0]) + lines() + text.slice(at[1]) : text.trim() ? `${text.trimEnd()}\n\n${lines()}\n` : `${lines()}\n`
    if (next !== text) { again(() => writeFileSync(file, next)); written.push(name) }
  }
  return { status: 'READY', folder, written, say: 'Start new conversations in this folder; they follow Arcade from the first message.' }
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
    'working-folder': folderState(),
    credentials: tool('credentials.mjs', 'status').status ?? 'NOT_CONNECTED',
    'prompt-log': recording,
  }
  const where = process.env.ARCADE_SETUP_TEST_MACHINE === '1' ? {} : place(ROOT)
  const folder = ['MOUNTED_FOLDER', 'NETWORK_FOLDER'].includes(where.code) ? { place: where.code, message: where.message } : {}
  const ready = !folder.place && !Object.entries(parts).some(([k, v]) => !['prompt-log', 'credentials', 'working-folder', ...Object.keys(OPTIONAL)].includes(k) && ['CHANGED', 'OPEN', 'MISSING'].includes(v))
  return { status: ready ? 'READY' : 'NOT_READY', ...parts, ...folder, missing: missingFunctions(parts),
    say: 'Nothing runs in the background. The programs run when a check, the code map or a save is asked for. A function listed under missing is not available until its program is installed; everything else is.' }
}

const SYSTEM = ['/System', '/usr', '/bin', '/sbin', '/etc', '/Library', '/Applications', '/opt', '/var', '/private/etc', '/private/var',
  'C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData',
  ...['SystemRoot', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData'].map(n => process.env[n]).filter(Boolean)]
const TEMPORARY = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders', '/var/tmp', '/dev/shm', '/sandbox', '/mnt/user-data']
const ONEDRIVE = ['OneDrive', 'OneDriveCommercial', 'OneDriveConsumer']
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
  const env = facts.env ?? process.env
  const parent = dirname(resolve(root))
  const refuse = (code, message) => ({ code, message, warnings: [] })
  if (platform === 'win32' && /^\\\\/.test(root)) {
    return /^\\\\(wsl\$|wsl\.localhost)\\/i.test(root)
      ? refuse('MOUNTED_FOLDER', 'This folder lives inside WSL and is opened from Windows. Use this workspace from a WSL terminal, or clone a separate one in your Windows home folder for Windows.')
      : refuse('NETWORK_FOLDER', 'This folder is on a network share, where the lock and the private folders do not work as they should. Clone into a folder on this computer, such as your home folder.')
  }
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
  const wsl = 'wsl' in facts ? facts.wsl : platform === 'linux' && (!!env.WSL_DISTRO_NAME || /microsoft/i.test(existsSync('/proc/version') ? readFileSync('/proc/version', 'utf8') : ''))
  if (mounted && wsl) {
    return refuse('MOUNTED_FOLDER', `This is a Windows folder opened from WSL (${mounted}). There the lock and the browser sign-in do not work as they should. `
      + 'Use this workspace from Windows (PowerShell, cmd or Git Bash), or clone a separate one in WSL\'s own home folder (cd ~) for WSL.')
  }
  if (mounted) {
    return refuse('MOUNTED_FOLDER', `This shell runs in a virtual machine and the folder is mounted from another computer (${mounted}). There the shared files cannot be locked reliably, `
      + 'the browser cannot return to this shell for the sign-in questions, and keys kept in this home folder may not last. Run the setup in a terminal on the computer itself.')
  }
  const warnings = []
  const oneDrive = platform === 'win32' && (ONEDRIVE.map(n => env[n]).filter(Boolean).some(d => under(root, d)) || /[\\/]OneDrive[^\\/]*[\\/]/i.test(resolve(root) + sep))
  if (oneDrive) {
    warnings.push(`This folder is synced to a cloud drive by OneDrive (Windows often keeps Desktop and Documents there). Syncing can undo the lock and copy the credentials folder to other devices. `
      + `Your home folder itself (${home}) is not synced: open a new terminal, which starts there, clone the workspace again and run the setup in that copy. Then delete this one.`)
  } else if (CLOUD.some(c => c.test(resolve(root) + sep))) {
    warnings.push('This folder is synced to a cloud drive. Syncing can undo the lock and copy the credentials folder to other devices. A folder outside the cloud drive is safer.')
  }
  if (platform === 'win32' && resolve(root).length > 100) {
    warnings.push(`This folder's path is ${resolve(root).length} characters long. Windows limits most paths to 260, and projects in development add their own; a folder nearer ${home} avoids errors.`)
  }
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
  return best && /^(9p|drvfs|virtiofs|fuse\..*|fuse|vboxsf|vmhgfs.*|prl_fs|sshfs|grpcfuse|fakeowner)$/.test(best.type) ? `${best.type} at ${best.point}` : null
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
  if (WINDOWS) windowsFiles(pulled)
  mkdirSync(join(ROOT, 'development'), { recursive: true })
  mkdirSync(join(ROOT, 'my-skills'), { recursive: true })
  mkdirSync(join(ROOT, 'credentials'), { recursive: true, mode: 0o700 })
  privateDir(join(ROOT, 'credentials')) // owner-only on Windows too
  try {
    const folder = prepareFolder(pulled)
    if (folder.status === 'NOT_USED' && !pulled) problems.push(folder.say)
  } catch (e) { problems.push(`The working folder is not prepared (${e.code ?? e.message}); run node ${quoted()}/tools/setup.mjs folder.`) }
  say('2/6 Locking the shared files')
  lock(true)
  say('3/6 Installing the check programs')
  const go = run('go', ['version']).ok
  for (const t of wanted()) {
    if (has(t.tool, t.version)) continue
    if (!go) { problems.push(`${t.tool} is not installed: it needs Go (${installing('go')}). Only that check is missing.`); continue }
    const [path, flags] = GO[t.tool](t.version)
    const r = run('go', ['install', ...flags, path], { env: { ...process.env, GOBIN: BIN } })
    if (!r.ok) problems.push(`${t.tool} did not install: ${r.out.split('\n').at(-1)}`)
  }
  say('4/6 Preparing the code map')
  if (java() < 21) problems.push(`The code map needs Java 21 or later (${installing('java')}). Only the code map is missing.`)
  else {
    const r = run('java', ['-jar', 'tools/arcade-index.jar', 'setup']) // relative: Java on Windows misreads other letters in its command line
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
  const done = { ...status(), problems }
  if (!pulled) done.next = 'Setup is over. Tell the person what is ready, what they allowed or declined and any problem, and to start a new conversation in this folder for their work: it starts clean and follows Arcade. From here on keep only that result; the setup steps, their output and any tool code can be dropped.'
  return done
}

/**
 * Windows: long paths on in this repository, and files exactly as published. The shipped .gitattributes turns off line-ending
 * conversion; a clone made before it arrived still has converted copies, which are put back when only line endings differ.
 */
function windowsFiles(pulled) {
  git('config', 'core.longpaths', 'true')
  if (!pulled || !git('status', '--porcelain').out && !git('ls-files', '--eol').out.includes('w/crlf')) return
  if (!git('diff', '--ignore-cr-at-eol', '--quiet', 'HEAD').ok) return // a real change: leave it for FILES_CHANGED
  git('rm', '-r', '-q', '--cached', '.')
  git('reset', '-q', '--hard', 'HEAD')
}

// ---- updates

const CHANGED = 'Shared files were changed here, so nothing is updated. Keep what you need elsewhere, then clone the workspace again.'
const PENDING = () => join(ROOT, '.git', 'arcade-update.json'), ORIGIN = () => join(ROOT, '.git', 'arcade-origin'), CHECKED = () => join(ROOT, '.git', 'arcade-update-checked')
const DAY = 24 * 60 * 60 * 1000
const parse = v => (/^\d+\.\d+\.\d+$/.test(v ?? '') ? v.split('.').map(Number) : null)
const compare = (a, b) => { const x = parse(a), y = parse(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0 }
const installed = () => JSON.parse(readFileSync(join(ROOT, '.arcade', 'manifest.json'), 'utf8')).version
const tree = ref => { const r = git('rev-parse', `${ref}^{tree}`); return r.ok ? r.out : null }
// the address as cloned: a person's own Git may rewrite it (url.insteadOf, such as GitHub over SSH), which is still the same repository
const origin = () => git('config', '--get', 'remote.origin.url').out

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
  // workspaces before 1.15.0 remembered the rewritten address
  if (![origin(), git('remote', 'get-url', 'origin').out].includes(readFileSync(ORIGIN(), 'utf8').trim())) {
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
  // an antivirus or an open editor can hold a file for a moment on Windows: try again from the same start
  let moved = false
  for (let i = 0; i < 3 && !moved; i++) {
    if (i) { git('reset', '-q', '--hard', from); pause(1000 * i) }
    moved = git('merge', '-q', '--ff-only', target).ok && tree('HEAD') === digest
  }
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

const plain = url => String(url ?? '').trim().replaceAll('\\', '/').replace(/\/+$/, '').replace(/\.git$/, '').toLowerCase()

/**
 * Moves the workspace to the repository Arcade names, for when its releases moved there (a workspace cloned from the old
 * private repository). Verified like an update: the content must match the digest and the version may only go forward.
 * Only the shared files change; development, credentials and the prompt log are kept as they are and never deleted.
 */
function move(digest, repository) {
  const refuse = (code, message) => ({ status: 'REFUSED', code, message, version: installed(), repository: origin(), lock: locked() ? 'LOCKED' : 'OPEN' })
  if (!existsSync(join(ROOT, '.arcade', 'manifest.json'))) return { status: 'REFUSED', code: 'NOT_A_WORKSPACE', message: 'Run this inside a clone of the workspace.' }
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(digest ?? '') || !repository) return refuse('USAGE', 'Give the digest and the repository exactly as session_current shows them.')
  if (plain(origin()) === plain(repository)) return { status: 'NOT_NEEDED', version: installed(), repository: origin() }
  const recovered = recover()
  if (git('status', '--porcelain').out) return refuse('FILES_CHANGED', CHANGED)
  if (!git('fetch', '-q', repository, 'main').ok) return refuse('OFFLINE', 'The new workspace repository cannot be reached. Nothing changed; try again later.')
  const target = git('rev-parse', 'FETCH_HEAD').out
  if (tree(target) !== digest) {
    return refuse('DIGEST_MISMATCH', 'What the new repository holds does not match the release Arcade announced. Nothing changed. Report this to the Arcade operator.')
  }
  const arriving = JSON.parse(git('show', `${target}:.arcade/manifest.json`).out || '{}').version
  if (!parse(arriving) || compare(arriving, installed()) < 0) return refuse('NOT_FORWARD', 'The new repository holds an older release than this one. Nothing changed.')
  const from = git('rev-parse', 'HEAD').out, before = installed()
  writeFileSync(PENDING(), JSON.stringify({ from, to: target, digest }))
  lock(false)
  let moved = false
  for (let i = 0; i < 3 && !moved; i++) {
    if (i) pause(1000 * i)
    moved = git('reset', '-q', '--hard', target).ok && tree('HEAD') === digest // development and credentials are ignored by Git: untouched
  }
  if (!moved) {
    git('reset', '-q', '--hard', from)
    lock(true)
    rmSync(PENDING(), { force: true })
    return refuse('NOT_MOVED', 'The move did not apply; the previous version is back and locked.')
  }
  git('remote', 'set-url', 'origin', repository)
  git('fetch', '-q', 'origin')
  git('branch', '-q', '--set-upstream-to=origin/main')
  writeFileSync(ORIGIN(), repository + '\n')
  rmSync(PENDING(), { force: true })
  const rest = spawnSync(process.execPath, [join(ROOT, 'tools', 'setup.mjs'), '--pulled'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  let after = {}
  try { after = JSON.parse(rest.stdout) } catch { /* reported below */ }
  if (lstatSync(join(ROOT, 'AGENTS.md')).mode & 0o222) lock(true)
  return { status: 'MOVED', from: before, to: installed(), repository, kept: ['development', 'credentials', 'my-skills'], ...(recovered && { recovered }),
    problems: after.problems ?? ['The new version did not finish its setup; run node tools/setup.mjs.'],
    say: 'Re-read AGENTS.md now. Tell the person in one line that the workspace moved to the new repository and that development and credentials were kept as they were.' }
}

/** Part by part: CURRENT, UPDATE_AVAILABLE or UPDATE_REQUIRED, each with its command. Checked at most once a day unless forced. */
function updates(version, digest, minimum, force, repository) {
  if (!existsSync(join(ROOT, '.arcade', 'manifest.json'))) return { status: 'REFUSED', code: 'NOT_A_WORKSPACE', message: 'Run this inside a clone of the workspace.' }
  if (!parse(version) || !parse(minimum) || !digest) return { status: 'REFUSED', code: 'USAGE', message: 'Give the version, digest and minimum exactly as session_current shows them.' }
  if (!force && existsSync(CHECKED()) && Date.now() - statSync(CHECKED()).mtimeMs < DAY) return { status: 'SKIPPED', say: 'Checked within the last day.' }
  recover()
  const node = `node ${quoted()}/tools/setup.mjs`
  const have = installed(), changed = !!git('status', '--porcelain').out
  const parts = {}
  parts.workspace = compare(have, version) >= 0 ? { state: 'CURRENT', version: have }
    : { state: compare(have, minimum) < 0 ? 'UPDATE_REQUIRED' : 'UPDATE_AVAILABLE', version: have, latest: version,
        command: changed ? null : `${node} update --version ${version} --tree ${digest}`, ...(changed && { blocked: CHANGED }) }
  // releases come only from the repository Arcade names; a workspace cloned elsewhere (the old private one) gets none
  if (repository && plain(origin()) !== plain(repository)) {
    parts.workspace = { state: 'MOVE_REQUIRED', version: have, latest: version, repository: origin(),
      say: `This workspace was cloned from ${origin()}, which gets no new releases; they come from ${repository}. The command moves it there, verified, `
        + 'and keeps development and credentials exactly as they are, and your own skills. Never delete those folders.',
      command: changed ? null : `${node} move --tree ${digest} --repository ${repository}`, ...(changed && { blocked: CHANGED }) }
  }
  // without Go or Java a tool cannot be installed; that is NOT_INSTALLED, an optional function, not an update
  const goes = goRuns()
  for (const t of wanted()) parts[t.tool] = has(t.tool, t.version) ? { state: 'CURRENT', version: t.version }
    : goes ? { state: 'UPDATE_REQUIRED', version: t.version, command: node } : { state: 'NOT_INSTALLED', version: t.version, needs: 'go' }
  parts['arcade-index'] = java() >= 21 && existsSync(join(homedir(), '.cache', 'arcade-index')) ? { state: 'CURRENT' }
    : java() >= 21 ? { state: 'UPDATE_REQUIRED', command: node } : { state: 'NOT_INSTALLED', needs: 'java' }
  const folder = folderState()
  parts['working-folder'] = folder === 'OLD' ? { state: 'UPDATE_AVAILABLE', command: `${node} skills`, say: 'It refreshes the marked lines that are already there, with the skills of this workspace.' }
    : folder === 'MISSING'
    ? { state: 'UPDATE_AVAILABLE', command: `${node} folder`, say: 'Ask the person first: it adds a few marked lines to CLAUDE.md and AGENTS.md in the folder that holds the workspace, so every new conversation there follows Arcade.' }
    : { state: 'CURRENT' }
  const log = tool('logger.mjs', 'status'), credentials = tool('credentials.mjs', 'status')
  const signIn = `${node} --arcade <Arcade address>`
  parts.permissions = log.problem === 'SIGN_IN_AGAIN' || credentials.status === 'SIGN_IN_AGAIN'
    ? { state: 'UPDATE_REQUIRED', say: 'Sign in again: the person answers in the browser.', command: signIn } : { state: 'CURRENT' }
  const machine = []
  const need = (program, ok, found, wantedText, how) => { if (!ok) machine.push({ program, found, needed: wantedText, command: how, say: 'Ask the person before changing it.' }) }
  need('node', Number(process.versions.node.split('.')[0]) >= 24, process.versions.node, '24 or later', installing('node'))
  need('java', java() >= 21, String(java() || 'none'), '21 or later', installing('java'))
  const go = /go(\d+)\.(\d+)/.exec(run('go', ['version']).out)
  need('go', go && (Number(go[1]) > 1 || Number(go[2]) >= 27), go ? `${go[1]}.${go[2]}` : 'none', '1.27 or later', installing('go'))
  writeFileSync(CHECKED(), new Date().toISOString())
  const worst = Object.values(parts).some(p => ['UPDATE_REQUIRED', 'MOVE_REQUIRED'].includes(p.state)) ? 'UPDATE_REQUIRED' : Object.values(parts).some(p => p.state === 'UPDATE_AVAILABLE') ? 'UPDATE_AVAILABLE' : 'CURRENT'
  return { status: worst, parts, machine, say: 'Run these between steps, never in the middle of one. They need no new question; programs on this computer (git, node, go, java) need the person\'s yes.' }
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url)) && !helped(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2)
  const at = args.indexOf('--arcade'), arcade = at < 0 ? null : args[at + 1]
  const value = name => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1] }
  if (args[0] === 'move' && value('--workspace')) ROOT = realpathSync(resolve(value('--workspace')))
  const result = args[0] === 'status' ? status()
    : args[0] === 'folder' ? existsSync(join(ROOT, '.arcade', 'manifest.json')) ? prepareFolder(false) : { status: 'REFUSED', code: 'NOT_A_WORKSPACE', message: 'Run this inside a clone of the workspace.' }
    : args[0] === 'skills' ? existsSync(join(ROOT, '.arcade', 'manifest.json')) ? showSkills() : { status: 'REFUSED', code: 'NOT_A_WORKSPACE', message: 'Run this inside a clone of the workspace.' }
    : args[0] === 'move' ? move(value('--tree'), value('--repository'))
    : args[0] === 'update' ? update(value('--version'), value('--tree'))
    : args[0] === 'updates' ? updates(value('--version'), value('--tree'), value('--minimum'), args.includes('--force'), value('--repository'))
    : args.length && !args[0].startsWith('--')
    ? { status: 'REFUSED', code: 'USAGE', message: `Run ${basename(process.argv[1])} --arcade <URL>, folder, skills or status.` } : setup(arcade, args.includes('--pulled'))
  if (result) {
    console.log(JSON.stringify(result, null, 2))
    if (!['READY', 'UPDATED', 'MOVED', 'NOT_NEEDED', 'CURRENT', 'UPDATE_AVAILABLE', 'UPDATE_REQUIRED', 'SKIPPED', 'NOT_USED'].includes(result.status)) process.exitCode = result.status === 'REFUSED' ? 2 : 1
  }
}
