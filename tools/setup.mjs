// Prepares this computer in one go after the workspace is cloned, and shows whether everything is ready.
//
//   node tools/setup.mjs --arcade <https URL>   put everything in the person's folder, install the programs, lock, connect credentials, ask about the prompt log
//   node tools/setup.mjs status                 what is ready; changes nothing
//   node tools/setup.mjs verify                 a quick check that every file and folder is in its place; refreshes only the list of skills
//   node tools/setup.mjs repair                 put back what is missing or changed; what was there instead is kept aside
//   node tools/setup.mjs up                     move an older workspace out of its own folder into the folder that holds it
//   node tools/setup.mjs folder                 put Arcade's lines in the folder that holds the workspace, so agents opened there follow it
//   node tools/setup.mjs skills                 list the skills here and show them to new conversations; run it after changing one
//   node tools/setup.mjs updates --version V --tree T --minimum M [--force]   what is out of date, part by part, with the command for each
//   node tools/setup.mjs update --version V --tree T                          move to release V, verified against T, the digest Arcade gives
//   node tools/setup.mjs move --tree T --repository R [--workspace DIR]       move to the repository Arcade names, verified against T
//
// A fresh clone (Arcade-Workspace) moves up into the folder that holds it: tools, skills, AGENTS.md and CLAUDE.md sit directly in
// the person's folder, their own files stay, and Git's data goes to .arcade/git, so the folder is no Git repository. In a folder
// for everything, such as Desktop or the home folder, or with --own-folder, the workspace stays in its own folder.
//
// It is safe to run again. Versions of the programs come from toolset.json; the release, its digest and the oldest version still
// allowed come from Arcade (session_current). An update comes only from the repository this workspace was cloned from, only
// forward, and only when its content matches the digest; otherwise nothing changes. The lock makes every shared file and folder
// read-only and leaves development, credentials and my-skills free. It stops accidents and agents, not the computer's own administrator.
// On Linux and Windows a shared folder in the person's folder can still be renamed as a whole; verify and a new setup find that.
// On Windows the lock is read-only files plus a rule denying the person changing, adding, renaming or deleting shared entries;
// the person can lift it (an update does), so it stops accidents and agents there too, not a deliberate change.
// Go and Java are optional: without Go the names and secrets checks are missing, without Java the code map; the rest is READY.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { again, helped, pause, personSid, privateDir, startable, system32, upIn, workingFolder } from './signin.mjs'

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
// Git's data: .git in a workspace with its own folder, .arcade/git when the files sit in the person's folder.
const flat = () => upIn(ROOT)
const gitDir = () => flat() ? join(ROOT, '.arcade', 'git') : join(ROOT, '.git')
const git = (...args) => run('git', flat() ? ['--git-dir', gitDir(), ...args] : args)
const workspace = () => flat() || existsSync(join(ROOT, '.arcade', 'manifest.json'))
const NOT_ONE = { status: 'REFUSED', code: 'NOT_A_WORKSPACE', message: 'Run this inside a clone of the workspace.' }
const say = text => console.error(text)
const program = name => join(BIN, WINDOWS ? `${name}.exe` : name)

// Shared entries only: development, credentials, the person's own skills and Git's own data stay writable.
function shared() {
  const out = []
  const walk = path => {
    out.push(path)
    if (lstatSync(path).isDirectory()) for (const n of readdirSync(path)) walk(join(path, n))
  }
  if (flat()) { // the person's folder itself and their own files stay open
    for (const top of tops()) {
      if (top !== '.arcade') { if (there(join(ROOT, top))) walk(join(ROOT, top)); continue }
      out.push(join(ROOT, top))
      for (const n of readdirSync(join(ROOT, top))) if (n !== 'git') walk(join(ROOT, top, n))
    }
    return out
  }
  for (const n of readdirSync(ROOT)) if (!['.git', 'development', 'my-skills', 'credentials'].includes(n)) walk(join(ROOT, n))
  return [...out, ROOT]
}
function lock(on) {
  const paths = shared()
  if (MAC) run('chflags', ['nouchg', ...paths])
  if (WINDOWS) deny(paths, false) // also before locking: the rule on a file already locked would refuse the change of its mode
  for (const p of paths) {
    if (WINDOWS && lstatSync(p).isDirectory()) continue // Windows ignores read-only on folders
    const mode = lstatSync(p).mode & 0o777
    const next = on ? mode & ~0o222 : mode | 0o200
    if (next !== mode) again(() => chmodSync(p, next))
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

// ---- the files in the person's folder: placed from the release in .arcade/git, and compared with it

const OPEN = ['development', 'my-skills', 'credentials']
const NOT_PLACED = ['AGENTS.md', '.gitignore', '.gitattributes'] // AGENTS.md goes in as marked lines; the others serve a clone
const look = path => { try { return lstatSync(path) } catch (e) { if (['ENOENT', 'ENOTDIR'].includes(e.code)) return undefined; throw e } } // not followed when a link
const there = path => !!look(path)
/** Every file of a release that is placed: {path, id}. */
const entries = (ref = 'HEAD') => git('ls-tree', '-r', '-z', ref).out.split('\0').filter(Boolean).map(l => /^\d+ blob ([0-9a-f]+)\t([\s\S]+)$/.exec(l)).filter(Boolean)
  .map(([, id, path]) => ({ id, path })).filter(e => !NOT_PLACED.includes(e.path))
const tops = () => [...new Set(entries().map(e => e.path.split('/')[0]))]
const blob = id => {
  const r = spawnSync('git', ['--git-dir', gitDir(), 'cat-file', 'blob', id], { maxBuffer: 2 ** 28, windowsHide: true })
  if (r.status !== 0) throw new Error(`the release is incomplete (${id})`)
  return r.stdout
}
const idOf = (file, length) => { const data = readFileSync(file); return createHash(length === 64 ? 'sha256' : 'sha1').update(`blob ${data.length}\0`).update(data).digest('hex') }
const same = (file, id) => !!look(file)?.isFile() && idOf(file, id.length) === id
/** Files under `dir` as release paths; a link counts as a file. */
function filesIn(dir, base = ROOT, out = []) {
  const full = join(base, dir), stat = look(full)
  if (!stat) return out
  if (!stat.isDirectory()) { out.push(dir); return out }
  for (const n of readdirSync(full)) if (`${dir}/${n}` !== '.arcade/git' && n !== '.DS_Store') filesIn(`${dir}/${n}`, base, out)
  return out
}
/** What differs from the release: files missing, changed, or added among the shared ones. */
function differences() {
  const all = entries(), known = new Set(all.map(e => e.path))
  return { missing: all.filter(e => !there(join(ROOT, e.path))).map(e => e.path),
    changed: all.filter(e => there(join(ROOT, e.path)) && !same(join(ROOT, e.path), e.id)).map(e => e.path),
    added: [...new Set(all.map(e => e.path.split('/')[0]))].flatMap(t => filesIn(t)).filter(f => !known.has(f)) }
}
/** The names of shared files that are not as published; empty when all are. */
const altered = () => flat() ? Object.values(differences()).flat() : git('status', '--porcelain').out.split('\n').filter(Boolean)
/** Places the release's files. Anything else found in their place is kept aside, except files of the release `before`. */
function restore(before) {
  const old = new Map((before ? entries(before) : []).map(e => [e.path, e.id])), aside = join(gitDir(), 'arcade-kept', new Date().toISOString().replace(/[:.]/g, '-')), kept = []
  const away = path => {
    const from = join(ROOT, path)
    if (old.has(path) && same(from, old.get(path))) { again(() => rmSync(from)); return }
    mkdirSync(dirname(join(aside, path)), { recursive: true })
    again(() => renameSync(from, join(aside, path)))
    kept.push(path)
  }
  // a file or link where a shared folder belongs
  for (const { path } of entries()) for (let d = dirname(path); d !== '.'; d = dirname(d)) if (there(join(ROOT, d)) && !lstatSync(join(ROOT, d)).isDirectory()) away(d)
  const { missing, changed, added } = differences(), now = new Map(entries().map(e => [e.path, e.id]))
  for (const path of [...added, ...changed]) away(path)
  for (const path of [...missing, ...changed]) {
    mkdirSync(dirname(join(ROOT, path)), { recursive: true })
    again(() => writeFileSync(join(ROOT, path), blob(now.get(path))))
  }
  for (const f of added) for (let d = dirname(f); d.includes('/'); d = dirname(d)) try { rmdirSync(join(ROOT, d)) } catch { break } // folders left empty
  return { put: [...missing, ...changed], kept, ...(kept.length && { kept_in: aside }) }
}
/** A quick look for the start of a conversation: is everything in its place? */
function verify() {
  recover()
  const { missing, changed, added } = flat() ? differences() : { missing: [], changed: altered(), added: [] }
  for (const n of OPEN) if (!existsSync(join(ROOT, n))) missing.push(n)
  if (flat() && folderState() === 'OLD' && leads().every(n => { const text = textOf(join(ROOT, n)), at = marked(text); return at && noSkills(text.slice(...at)) === noSkills(lines(n)) })) prepareFolder(true)
  if (flat()) for (const [name, state] of leadStates()) if (state !== 'READY') (state === 'MISSING' ? missing : changed).push(`${name} (Arcade's lines)`)
  if (![missing, changed, added].some(l => l.length)) return { status: 'READY', version: installed() }
  return { status: 'NEEDS_REPAIR', version: installed(), missing, changed, added, command: flat() ? `${node()} repair` : null,
    say: flat() ? 'Tell the person in one line and offer to run the command. It puts Arcade\'s files back and keeps aside whatever was there instead; their own files are not touched.' : CHANGED }
}
function repair() {
  if (!flat()) return { status: 'REFUSED', code: 'OWN_FOLDER', message: 'This works when the files sit in the person\'s folder. Here, run up first, or clone the workspace again.' }
  recover()
  lock(false)
  let done
  try { done = restore(); openFolders(); prepareFolder(false) } finally { lock(true) }
  const now = verify()
  return { ...now, ...done, status: now.status === 'READY' ? 'REPAIRED' : now.status, say: 'Re-read AGENTS.md if it was among them.' }
}

const IN_USE = names => `This folder already has its own ${names.join(', ')}, which Arcade needs for itself. Nothing was changed. Ask the person to choose another folder, or to rename ${names.length > 1 ? 'those' : 'that'} first.`
/** What in the person's folder stands in the way: Arcade's names already used for something else. */
function inTheWay(target, release, moving) {
  const out = []
  for (const top of new Set(release.map(e => e.path.split('/')[0]))) { // the same files as published are Arcade's own, left from before
    if (there(join(target, top)) && (lstatSync(join(target, top)).isSymbolicLink() || filesIn(top, target).some(f => !release.some(e => e.path === f && same(join(target, f), e.id))))) out.push(top)
  }
  for (const name of OPEN) {
    const at = join(target, name)
    if (!there(at)) continue
    if (!statSync(at, { throwIfNoEntry: false })?.isDirectory()) { out.push(name); continue }
    const inside = readdirSync(at).filter(n => n !== '.DS_Store' && n !== '.gitignore')
    const bringing = moving && existsSync(join(ROOT, name)) && readdirSync(join(ROOT, name)).length > 0
    if (bringing ? inside.length : name === 'credentials' && inside.some(n => !/^(local|staging|prod)\.yaml$/i.test(n))) out.push(name)
  }
  return out
}
/**
 * Moves the workspace out of its own folder into the folder that holds it. Each step can be done again, so a move that
 * stopped half way (power, a closed terminal) is finished by running the same command. The person's own files stay.
 */
function moveUp(own) {
  const nested = ROOT, target = dirname(ROOT), before = upIn(target), second = before && existsSync(join(nested, '.git'))
  if (second && own) return { status: 'REFUSED', code: 'TWO_WORKSPACES', message: `${target} is already an Arcade working folder and ${nested} is another one. Nothing was changed. Ask the person which one to keep using.` }
  const release = existsSync(join(nested, '.git')) ? entries() : null
  if (!before) {
    const taken = inTheWay(target, release, own)
    if (taken.length) return { status: 'REFUSED', code: 'FOLDER_IN_USE', message: IN_USE(taken) }
  }
  if (!second) lock(false)
  if (!before) {
    mkdirSync(join(target, '.arcade'), { recursive: true })
    const pending = JSON.stringify({ from: git('rev-parse', 'HEAD').out, to: git('rev-parse', 'HEAD').out, digest: tree('HEAD') })
    git('config', 'core.bare', 'true')
    writeFileSync(join(nested, '.git', 'arcade-update.json'), pending)
    again(() => renameSync(join(nested, '.git'), join(target, '.arcade', 'git')))
    if (process.env.ARCADE_SETUP_TEST_STOP === 'up') process.exit(9)
  }
  for (const name of OPEN) {
    const from = join(nested, name), to = join(target, name)
    if (!existsSync(from)) continue
    if (existsSync(to) && !readdirSync(to).some(n => n !== '.DS_Store')) rmSync(to, { recursive: true })
    if (!existsSync(to)) again(() => renameSync(from, to))
    else if (!readdirSync(from).length) rmdirSync(from)
  }
  ROOT = target
  lock(false)
  const { kept, kept_in } = restore()
  // the shared files left in the old folder: only those exactly as published; anything else there is the person's
  for (const e of [...(release ?? []), ...entries()]) if (same(join(nested, e.path), e.id)) again(() => rmSync(join(nested, e.path)))
  for (const name of NOT_PLACED) rmSync(join(nested, name), { force: true })
  if (second && !existsSync(join(nested, '.git', 'arcade-origin'))) rmSync(join(nested, '.git'), { recursive: true, force: true, maxRetries: 3 })
  const empty = dir => { for (const n of readdirSync(dir)) if (lstatSync(join(dir, n)).isDirectory()) empty(join(dir, n)); try { rmdirSync(dir) } catch { /* something of the person's, or a terminal open in it */ } }
  if (existsSync(nested)) empty(nested)
  lock(true)
  rmSync(PENDING(), { force: true })
  worktrees()
  return { status: 'READY', left: existsSync(nested) ? nested : null, ...(kept.length && { kept, kept_in }) }
}
// Git worktrees remember full paths, which the move changed.
function worktrees() {
  const dir = join(ROOT, 'development')
  if (!existsSync(dir)) return
  const all = readdirSync(dir).map(n => join(dir, n))
  const linked = all.filter(d => look(join(d, '.git'))?.isFile())
  if (linked.length) for (const d of all) if (existsSync(join(d, '.git', 'worktrees'))) run('git', ['-C', d, 'worktree', 'repair', ...linked.filter(l => readFileSync(join(l, '.git'), 'utf8').includes(`${basename(d)}/.git/worktrees`))])
}
function openFolders() {
  mkdirSync(join(ROOT, 'development'), { recursive: true })
  mkdirSync(join(ROOT, 'my-skills'), { recursive: true })
  mkdirSync(join(ROOT, 'credentials'), { recursive: true, mode: 0o700 })
  privateDir(join(ROOT, 'credentials')) // owner-only on Windows too
  // should the person ever make their folder a Git repository, the credentials stay out of it
  if (flat() && !existsSync(join(ROOT, 'credentials', '.gitignore'))) writeFileSync(join(ROOT, 'credentials', '.gitignore'), '*\n')
}

function wanted() {
  const { actions } = JSON.parse(readFileSync(join(TOOLS, 'toolset.json'), 'utf8'))
  return Object.values(actions).flatMap(a => Object.values(a)).filter(t => t?.from === 'machine' && t.version && GO[t.tool])
}
const has = (name, version) => existsSync(program(name)) && run(program(name), name === 'revive' ? ['-version'] : ['version']).out.includes(version)
const java = () => Number(/version "(\d+)/.exec(run('java', ['-version']).out)?.[1] ?? 0)

// Runs one of the tools beside this one and returns its answer; the browser questions stay the person's.
function tool(name, ...args) {
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', name), ...args], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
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
    out.push(present ? { functions: absent, needed_for: FOR[program], command: node(), say: 'Run the setup again; it installs them.' }
      : { functions: absent, program, needed_for: FOR[program], command: installing(program), say: `Ask the person before running it.${AFTER} Everything else works without it.` })
  }
  return out
}
// The workspace folder as the commands name it, in quotes when it has spaces or other letters; the same in PowerShell, cmd and Git Bash.
const node = () => flat() ? 'node tools/setup.mjs' : `node ${quoted()}/tools/setup.mjs`
const quoted = () => /^[\w.-]+$/.test(basename(ROOT)) ? basename(ROOT) : `"${basename(ROOT)}"`

// The folder that holds the workspace is the one people open, so its CLAUDE.md (Claude Code) and AGENTS.md (other agents)
// lead to the workspace's own AGENTS.md. Claude Code reads that again at every start and after every context clean-up.
// When the files sit in the person's folder, the lines in AGENTS.md are the release's AGENTS.md itself and CLAUDE.md leads to it.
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
  return found.length ? `\n\nSkills. When a description fits the request, read that file first, then follow it:\n${found.map(s => `- ${s.name} (${s.from}): ${s.description} File: ${flat() ? '' : `${basename(ROOT)}/`}${s.file}`).join('\n')}` : ''
}
/** Lists the skills and refreshes them in the working folder's marked lines, only where those lines already are. */
function showSkills() {
  const { found, problems } = skills()
  const written = workingFolder(ROOT) ? prepareFolder(true).written : []
  return { status: 'READY', skills: found, problems, written, say: 'Read a skill\'s file when its description fits the request. New conversations see this list by themselves.' }
}

const START = '<!-- arcade:start -->', END = '<!-- arcade:end -->'
const LEADS = ['CLAUDE.md', 'AGENTS.md']
// a CLAUDE.md that is a link to AGENTS.md is one file: the lines go in once
const leads = () => flat() && existsSync(join(ROOT, 'CLAUDE.md')) && existsSync(join(ROOT, 'AGENTS.md')) && realpathSync(join(ROOT, 'CLAUDE.md')) === realpathSync(join(ROOT, 'AGENTS.md')) ? ['AGENTS.md'] : LEADS
const lines = name => flat() ? `${START}
<!-- Arcade's own text, replaced by updates. Your own goes above or below these marks. -->
${name === 'CLAUDE.md' ? '@AGENTS.md\n\nIf the text of AGENTS.md is not shown above, read it first and follow it.' : git('show', 'HEAD:AGENTS.md').out + skillLines()}
${END}` : `${START}
# Arcade

@${basename(ROOT).replaceAll(' ', '\\ ')}/AGENTS.md

This folder is an Arcade working folder. If the text of ${basename(ROOT)}/AGENTS.md is not shown above, read it first. Follow it; its paths start from ${basename(ROOT)}. Before working in a project, also read that project's own AGENTS.md or CLAUDE.md.${skillLines()}
${END}`
const marked = text => { const a = text.indexOf(START), b = text.indexOf(END); return a >= 0 && b > a ? [a, b + END.length] : null }
const textOf = file => existsSync(file) ? readFileSync(file, 'utf8') : ''
const noSkills = text => unix(text).replace(/\n\nSkills\. When a description[\s\S]*?(?=\n<!-- arcade:end -->)/, '')
const unix = text => text.replaceAll('\r\n', '\n') // an editor on Windows may convert the file
const leadStates = (folder = workingFolder(ROOT)) => leads().map(n => { const text = textOf(join(folder, n)), at = marked(text); return [n, at ? unix(text.slice(...at)) === unix(lines(n)) ? 'READY' : 'OLD' : 'MISSING'] })
function folderState() {
  const folder = workingFolder(ROOT)
  if (!folder) return 'NOT_USED'
  const have = leadStates(folder).map(([, state]) => state)
  return have.includes('MISSING') ? 'MISSING' : have.includes('OLD') ? 'OLD' : 'READY'
}
/** Writes the marked lines. With `refresh`, only where they already are: a new release never adds files nobody agreed to. */
function prepareFolder(refresh) {
  const folder = workingFolder(ROOT)
  if (!folder) {
    return { status: 'NOT_USED', say: `The workspace sits in a folder for everything (${dirname(ROOT)}), so nothing was written there. Open ${ROOT} itself in the agent, or keep the workspace in a folder of its own.` }
  }
  const written = []
  for (const name of leads()) {
    const file = join(folder, name), text = textOf(file), at = marked(text), ours = lines(name)
    if (!at && refresh && !flat()) continue
    const next = at ? text.slice(0, at[0]) + ours + text.slice(at[1]) : text.trim() ? `${text.trimEnd()}\n\n${ours}\n` : `${ours}\n`
    if (unix(next) !== unix(text)) { again(() => writeFileSync(file, next)); written.push(name) }
  }
  return { status: 'READY', folder, written, say: 'Start new conversations in this folder; they follow Arcade from the first message.' }
}

function status() {
  recover()
  const changed = altered().length
  const recording = tool('logger.mjs', 'status').status ?? 'OFF'
  const parts = {
    workspace: installed(),
    folder: ROOT,
    files: changed ? 'CHANGED' : 'ORIGINAL',
    lock: locked() ? 'LOCKED' : 'OPEN',
    development: existsSync(join(ROOT, 'development')) ? 'READY' : 'MISSING',
    ...Object.fromEntries(wanted().map(t => [t.tool, has(t.tool, t.version) ? 'READY' : 'MISSING'])),
    'arcade-index': java() >= 21 && existsSync(join(homedir(), '.cache', 'arcade-index')) ? 'READY' : 'MISSING',
    'working-folder': folderState(),
    credentials: tool('credentials.mjs', 'status').status ?? 'NOT_CONNECTED',
    'prompt-log': recording,
    conversations: tool('continuity.mjs', 'apps').status ?? 'NOT_CONNECTED',
  }
  const where = process.env.ARCADE_SETUP_TEST_MACHINE === '1' ? {} : place(ROOT)
  const folder = ['MOUNTED_FOLDER', 'NETWORK_FOLDER'].includes(where.code) ? { place: where.code, message: where.message } : {}
  const ready = !folder.place && !Object.entries(parts).some(([k, v]) => !['prompt-log', 'credentials', ...(flat() ? [] : ['working-folder']), ...Object.keys(OPTIONAL)].includes(k) && ['CHANGED', 'OPEN', 'MISSING', 'OLD'].includes(v))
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

function setup(arcade, pulled, own) {
  const problems = []
  if (!workspace()) return NOT_ONE
  // the setup tests build their machine in a temporary folder; nothing else sets this
  const where = process.env.ARCADE_SETUP_TEST_MACHINE === '1' ? { code: null, warnings: [] } : place(!flat() && upIn(dirname(ROOT)) ? dirname(ROOT) : ROOT)
  if (where.code) return { status: 'REFUSED', code: where.code, message: where.message }
  for (const w of where.warnings) say(w)
  // a fresh clone, or one whose move up stopped half way
  if (!pulled && !flat() && !own && workingFolder(ROOT) && (upIn(dirname(ROOT)) || !existsSync(ORIGIN()))) return goUp(arcade ? ['--arcade', arcade] : [])
  recover()
  // Updating is a separate, verified step (update). An older version that pulled already calls this with --pulled.
  if (!pulled && altered().length) return { status: 'REFUSED', code: 'FILES_CHANGED', message: changedHere() }
  say('1/6 Preparing the folders')
  remember()
  if (WINDOWS) windowsFiles(pulled)
  openFolders()
  try {
    const folder = prepareFolder(pulled)
    if (folder.status === 'NOT_USED' && !pulled) problems.push(folder.say)
  } catch (e) { problems.push(`The working folder is not prepared (${e.code ?? e.message}); run ${node()} folder.`) }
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
  const seen = tool('continuity.mjs', 'connect', '--keep')
  if (!['CONNECTED', 'NOT_CONNECTED', 'OFF'].includes(seen.status)) problems.push(`Arcade cannot see when a conversation is shortened: ${seen.message ?? 'the program did not start.'} Required reading then counts for one update at a time.`)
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
  if (!pulled) done.next = `Setup is over. Read ${join(ROOT, 'AGENTS.md')} now and follow it in this same conversation; no new one is needed. Tell the person in a few words what is ready, what they allowed or declined and any problem, then go on with what they asked. From here on keep only that result; the setup steps, their output and any tool code can be dropped.`
  return done
}

/** Moves up, then runs the rest from the files in their new place. */
function goUp(rest) {
  const nested = ROOT
  let moved
  try { moved = moveUp(existsSync(ORIGIN())) } catch (e) {
    return { status: 'NOT_READY', code: 'MOVE_STOPPED', message: `The move into ${dirname(nested)} stopped (${e.code ?? e.message}). Nothing is lost. Close programs that have ${nested} open, then run the same command again; it goes on from there.` }
  }
  if (moved.status !== 'READY') return moved
  tool('logger.mjs', 'moved', '--folder', nested)
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'setup.mjs'), ...rest], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
  let after = {}
  try { after = JSON.parse(r.stdout) } catch { /* reported below */ }
  const problems = after.problems ?? [after.message ?? `The setup did not finish; run ${node()} in ${ROOT}.`]
  if (moved.left) problems.push(`${moved.left} still holds something that is not Arcade's, or is open in a terminal. Everything Arcade needs has moved; the person can look and delete that folder.`)
  return { status: 'NOT_READY', ...after, moved_up: true, ...(moved.kept && { kept: moved.kept, kept_in: moved.kept_in }), problems, run_from: ROOT }
}

/**
 * Windows: long paths on in this repository, and files exactly as published. The shipped .gitattributes turns off line-ending
 * conversion; a clone made before it arrived still has converted copies, which are put back when only line endings differ.
 */
function windowsFiles(pulled) {
  git('config', 'core.longpaths', 'true')
  if (flat()) return // placed byte for byte
  if (!pulled || !git('status', '--porcelain').out && !git('ls-files', '--eol').out.includes('w/crlf')) return
  if (!git('diff', '--ignore-cr-at-eol', '--quiet', 'HEAD').ok) return // a real change: leave it for FILES_CHANGED
  git('rm', '-r', '-q', '--cached', '.')
  git('reset', '-q', '--hard', 'HEAD')
}

// ---- updates

const CHANGED = 'Shared files were changed here, so nothing is updated. Keep what you need elsewhere, then clone the workspace again.'
const changedHere = () => flat() ? `Shared files here are not as published. Run ${node()} repair first; it keeps aside whatever it replaces.` : CHANGED
const PENDING = () => join(gitDir(), 'arcade-update.json'), ORIGIN = () => join(gitDir(), 'arcade-origin'), CHECKED = () => join(gitDir(), 'arcade-update-checked')
const DAY = 24 * 60 * 60 * 1000
const parse = v => (/^\d+\.\d+\.\d+$/.test(v ?? '') ? v.split('.').map(Number) : null)
const compare = (a, b) => { const x = parse(a), y = parse(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0 }
const installed = () => JSON.parse(flat() ? git('show', 'HEAD:.arcade/manifest.json').out : readFileSync(join(ROOT, '.arcade', 'manifest.json'), 'utf8')).version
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
  if (flat()) { // Git's data says which release this is; its files are placed again
    const now = git('rev-parse', 'HEAD').out
    restore(now === to ? from : to)
    lock(true)
    rmSync(PENDING(), { force: true })
    return now === to ? 'FINISHED' : 'UNDONE'
  }
  const arrived = git('rev-parse', 'HEAD').out === to && tree('HEAD') === digest && !git('status', '--porcelain').out
  if (!arrived) git('reset', '-q', '--hard', from) // shared files only: development and credentials are ignored by Git and stay as they are
  lock(true)
  rmSync(PENDING(), { force: true })
  return arrived ? 'FINISHED' : 'UNDONE'
}

/** Takes the shared files to `target`; `gently` only forward. In the person's folder the files are placed one by one. */
function advance(target, from, gently) {
  if (!flat()) return gently ? git('merge', '-q', '--ff-only', target).ok : git('reset', '-q', '--hard', target).ok
  if (!git('update-ref', 'HEAD', target).ok) return false
  try { restore(from) } catch { return false }
  return !altered().length
}
const back = (from, target) => { if (flat()) advance(from, target); else git('reset', '-q', '--hard', from) }

/** Moves the shared files to release `version`, whose Git tree must be `digest`. Development, credentials and the prompt log are not touched. */
function update(version, digest) {
  const refuse = (code, message, extra = {}) => ({ status: 'REFUSED', code, message, version: installed(), lock: locked() ? 'LOCKED' : 'OPEN', ...extra })
  if (!workspace()) return NOT_ONE
  if (!parse(version) || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(digest ?? '')) return refuse('USAGE', 'Give the version and the digest exactly as session_current shows them.')
  const recovered = recover()
  if (altered().length) return refuse('FILES_CHANGED', changedHere())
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
    if (i) { back(from, target); pause(1000 * i) }
    moved = advance(target, from, true) && tree('HEAD') === digest
  }
  if (process.env.ARCADE_SETUP_TEST_STOP === 'after') process.exit(9)
  if (!moved) {
    back(from, target)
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
  if (lstatSync(join(ROOT, '.arcade', 'manifest.json')).mode & 0o222) lock(true)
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
  if (!workspace()) return NOT_ONE
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(digest ?? '') || !repository) return refuse('USAGE', 'Give the digest and the repository exactly as session_current shows them.')
  if (plain(origin()) === plain(repository)) return { status: 'NOT_NEEDED', version: installed(), repository: origin() }
  const recovered = recover()
  if (altered().length) return refuse('FILES_CHANGED', changedHere())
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
    moved = advance(target, from) && tree('HEAD') === digest // development and credentials are ignored by Git: untouched
  }
  if (!moved) {
    back(from, target)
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
  if (lstatSync(join(ROOT, '.arcade', 'manifest.json')).mode & 0o222) lock(true)
  return { status: 'MOVED', from: before, to: installed(), repository, kept: ['development', 'credentials', 'my-skills'], ...(recovered && { recovered }),
    problems: after.problems ?? ['The new version did not finish its setup; run node tools/setup.mjs.'],
    say: 'Re-read AGENTS.md now. Tell the person in one line that the workspace moved to the new repository and that development and credentials were kept as they were.' }
}

/** Part by part: CURRENT, UPDATE_AVAILABLE or UPDATE_REQUIRED, each with its command. Checked at most once a day unless forced. */
function updates(version, digest, minimum, force, repository) {
  if (!workspace()) return NOT_ONE
  if (!parse(version) || !parse(minimum) || !digest) return { status: 'REFUSED', code: 'USAGE', message: 'Give the version, digest and minimum exactly as session_current shows them.' }
  if (!force && existsSync(CHECKED()) && Date.now() - statSync(CHECKED()).mtimeMs < DAY) return { status: 'SKIPPED', say: 'Checked within the last day.' }
  recover()
  const command = node(), have = installed(), changed = altered().length > 0
  const parts = {}
  parts.workspace = compare(have, version) >= 0 ? { state: 'CURRENT', version: have }
    : { state: compare(have, minimum) < 0 ? 'UPDATE_REQUIRED' : 'UPDATE_AVAILABLE', version: have, latest: version,
        command: changed ? null : `${command} update --version ${version} --tree ${digest}`, ...(changed && { blocked: changedHere() }) }
  // releases come only from the repository Arcade names; a workspace cloned elsewhere (the old private one) gets none
  if (repository && plain(origin()) !== plain(repository)) {
    parts.workspace = { state: 'MOVE_REQUIRED', version: have, latest: version, repository: origin(),
      say: `This workspace was cloned from ${origin()}, which gets no new releases; they come from ${repository}. The command moves it there, verified, `
        + 'and keeps development and credentials exactly as they are, and your own skills. Never delete those folders.',
      command: changed ? null : `${command} move --tree ${digest} --repository ${repository}`, ...(changed && { blocked: changedHere() }) }
  }
  // without Go or Java a tool cannot be installed; that is NOT_INSTALLED, an optional function, not an update
  const goes = goRuns()
  for (const t of wanted()) parts[t.tool] = has(t.tool, t.version) ? { state: 'CURRENT', version: t.version }
    : goes ? { state: 'UPDATE_REQUIRED', version: t.version, command } : { state: 'NOT_INSTALLED', version: t.version, needs: 'go' }
  parts['arcade-index'] = java() >= 21 && existsSync(join(homedir(), '.cache', 'arcade-index')) ? { state: 'CURRENT' }
    : java() >= 21 ? { state: 'UPDATE_REQUIRED', command } : { state: 'NOT_INSTALLED', needs: 'java' }
  const folder = folderState()
  parts['working-folder'] = folder === 'OLD' || flat() && folder !== 'READY' ? { state: 'UPDATE_AVAILABLE', command: `${command} skills`, say: 'It refreshes the marked lines that are already there, with the skills of this workspace.' }
    : folder === 'MISSING'
    ? { state: 'UPDATE_AVAILABLE', command: `${command} folder`, say: 'Ask the person first: it adds a few marked lines to CLAUDE.md and AGENTS.md in the folder that holds the workspace, so every new conversation there follows Arcade.' }
    : { state: 'CURRENT' }
  const log = tool('logger.mjs', 'status'), credentials = tool('credentials.mjs', 'status')
  const signIn = `${command} --arcade <Arcade address>`
  parts.permissions = log.problem === 'SIGN_IN_AGAIN' || log.status === 'ON' && log.agent === 'OFF' || credentials.status === 'SIGN_IN_AGAIN'
    ? { state: 'UPDATE_REQUIRED', say: 'Sign in again: the person answers in the browser.', command: signIn } : { state: 'CURRENT' }
  const seen = tool('continuity.mjs', 'apps')
  parts.conversations = seen.status !== 'OFF' && Object.values(seen.apps ?? {}).some(a => a.found && !a.connected) ? { state: 'UPDATE_AVAILABLE', command: 'node tools/continuity.mjs connect' } : { state: 'CURRENT' }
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
    : args[0] === 'verify' ? workspace() ? verify() : NOT_ONE
    : args[0] === 'repair' ? workspace() ? repair() : NOT_ONE
    : args[0] === 'up' ? !workspace() ? NOT_ONE : flat() ? { status: 'NOT_NEEDED', folder: ROOT } : workingFolder(ROOT) ? goUp([]) : prepareFolder(false)
    : args[0] === 'folder' ? workspace() ? prepareFolder(false) : NOT_ONE
    : args[0] === 'skills' ? workspace() ? showSkills() : NOT_ONE
    : args[0] === 'move' ? move(value('--tree'), value('--repository'))
    : args[0] === 'update' ? update(value('--version'), value('--tree'))
    : args[0] === 'updates' ? updates(value('--version'), value('--tree'), value('--minimum'), args.includes('--force'), value('--repository'))
    : args.length && !args[0].startsWith('--')
    ? { status: 'REFUSED', code: 'USAGE', message: `Run ${basename(process.argv[1])} --arcade <URL>, verify, repair, up, folder, skills or status.` } : setup(arcade, args.includes('--pulled'), args.includes('--own-folder'))
  if (result) {
    console.log(JSON.stringify(result, null, 2))
    if (!['READY', 'REPAIRED', 'UPDATED', 'MOVED', 'NOT_NEEDED', 'CURRENT', 'UPDATE_AVAILABLE', 'UPDATE_REQUIRED', 'SKIPPED', 'NOT_USED'].includes(result.status)) process.exitCode = result.status === 'REFUSED' ? 2 : 1
  }
}
