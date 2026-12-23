// Runs the shared review tools on one project: format, names, secrets, architecture, or all.
//
//   node tools/check.mjs <format|names|secrets|architecture|all> <project folder> [--base <commit>] [--repository <owner/name>]
//
// Never installs or downloads a tool, changes a project file or sends anything. It prints JSON.
// The same file serves the master repository and Arcade-Workspace/tools. Tests stay in each project's own build.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { helped, startable } from './signin.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const toolset = JSON.parse(readFileSync(join(here, 'toolset.json'), 'utf8'))
const sha256 = data => createHash('sha256').update(data).digest('hex')

// A machine tool comes from the managed cache when set, then Go's program folder, then PATH.
const folders = [process.env.ARCADE_TOOL_CACHE, process.env.GOBIN, join(homedir(), 'go', 'bin')].filter(Boolean)
const WINDOWS = process.platform === 'win32'
function run(command, args, cwd) {
  const file = WINDOWS ? `${command}.exe` : command
  const start = startable(folders.map(folder => join(folder, file)).find(existsSync) ?? command, args)
  const out = spawnSync(start.file, start.args, { ...start.options, cwd, encoding: 'utf8', maxBuffer: 64 << 20, windowsHide: true })
  return { missing: out.error?.code === 'ENOENT', code: out.status, stdout: out.stdout ?? '', stderr: out.stderr ?? '' }
}
// Java reads its command line in the computer's old code page on Windows, so a folder with Burmese or other letters
// outside it would arrive broken. Paths to Java (and Maven, which is Java) go relative to the project, in / form.
const forJava = (dir, path) => WINDOWS ? relative(dir, path).split('\\').join('/') : path
// The project's own Maven wrapper comes first, so it runs the Maven version the project chose.
const maven = dir => [WINDOWS ? 'mvnw.cmd' : 'mvnw'].map(n => join(dir, n)).find(existsSync) ?? 'mvn'
const text = out => (out.stdout + out.stderr).trim()
const versionIn = out => text(out).match(/\d+\.\d+(\.\d+)?/)?.[0]
const notReady = reason => ({ result: 'NOT_READY', reason })
// Only a recognized finding is FAILED. A tool that could not do its work is NOT_READY, never PASSED.
const judge = (out, passed, failed, version) =>
  passed ? { result: 'PASSED', version } : failed ? { result: 'FAILED', version, findings: text(out).slice(-4000) }
    : notReady(text(out).slice(-600) || `exit ${out.code}`)

function npm(dir, name) {
  let at = dir
  while (!existsSync(join(at, 'node_modules', name, 'package.json'))) {
    if (dirname(at) === at) return null
    at = dirname(at)
  }
  const home = join(at, 'node_modules', name), about = JSON.parse(readFileSync(join(home, 'package.json'), 'utf8'))
  const bin = typeof about.bin === 'string' ? about.bin : about.bin?.[name]
  return { version: about.version, run: args => run(process.execPath, [join(home, bin), ...args], dir) }
}

const tools = {
  gofmt(dir) {
    const out = run('gofmt', ['-l', '.'], dir)
    if (out.missing) return notReady('gofmt is not installed')
    return judge(out, out.code === 0 && !out.stdout.trim(), out.code === 0, versionIn(run('go', ['env', 'GOVERSION'], dir)))
  },
  revive(dir, spec) {
    const found = run('revive', ['-version'], dir)
    if (found.missing) return notReady('revive is not installed')
    if (versionIn(found) !== spec.version) return notReady(`revive ${spec.version} is required, found ${versionIn(found) ?? 'an unknown version'}`)
    const out = run('revive', ['-config', join(here, spec.config), './...'], dir)
    return judge(out, out.code === 0, out.stdout.trim() !== '', spec.version)
  },
  spotless(dir) {
    if (!readFileSync(join(dir, 'pom.xml'), 'utf8').includes('spotless-maven-plugin')) return notReady('the project does not configure Spotless')
    const out = run(maven(dir), ['-o', '-B', 'spotless:check'], dir)
    if (out.missing) return notReady('mvn is not installed')
    return judge(out, out.code === 0, text(out).includes('format violations'), text(out).match(/spotless[^\s:]*:([\d.]+):check/)?.[1])
  },
  checkstyle(dir, spec) {
    const out = run(maven(dir), ['-o', '-B', `org.apache.maven.plugins:maven-checkstyle-plugin:${spec.version}:check`,
      `-Dcheckstyle.config.location=${forJava(dir, join(here, spec.config))}`, '-Dcheckstyle.includeTestSourceDirectory=true',
      '-Dcheckstyle.violationSeverity=error', '-Dcheckstyle.consoleOutput=true'], dir)
    if (out.missing) return notReady('mvn is not installed')
    return judge(out, out.code === 0, /Checkstyle violation/.test(text(out)), spec.version)
  },
  prettier(dir) {
    const tool = npm(dir, 'prettier')
    if (!tool) return notReady('the project does not install Prettier')
    const out = tool.run(['--check', 'src'])
    return judge(out, out.code === 0, out.code === 1, tool.version)
  },
  eslint(dir, spec) {
    const tool = npm(dir, 'eslint')
    if (!tool || !npm(dir, 'typescript-eslint')) return notReady('the project does not install ESLint and typescript-eslint')
    const out = tool.run(['--config', join(here, spec.config), '--max-warnings', '0', 'src'])
    return judge(out, out.code === 0, out.code === 1, tool.version)
  },
  gitleaks(dir, spec, base) {
    const found = run('gitleaks', ['version'], dir)
    if (found.missing) return notReady('gitleaks is not installed')
    if (versionIn(found) !== spec.version) return notReady(`gitleaks ${spec.version} is required, found ${versionIn(found)}`)
    const out = run('gitleaks', ['git', '--redact', '--no-banner', '--no-color', '--verbose', '--exit-code', '9', ...(base ? [`--log-opts=${base}..HEAD`] : []), '.'], dir)
    return judge(out, out.code === 0, out.code === 9, spec.version)
  },
  'arcade-index'(dir) {
    const out = run('java', ['-jar', forJava(dir, join(here, 'arcade-index.jar')), 'build'], dir)
    if (out.missing) return notReady('java is not installed')
    // It builds the code index. It does not judge architecture rules, so it is never PASSED.
    return out.code === 0 && /, 0 failed/.test(out.stdout) ? { result: 'SCANNED', summary: text(out).slice(-600) } : notReady(text(out).slice(-600))
  }
}

export function stacks(dir) {
  return [['go-mod', 'go.mod'], ['java-maven', 'pom.xml'], ['ts-npm', 'tsconfig.json']]
    .filter(([, file]) => existsSync(join(dir, file))).map(([stack]) => stack)
}

export function check(action, project, { base, repository } = {}) {
  const dir = realpathSync(resolve(project)), names = action === 'all' ? Object.keys(toolset.actions) : [action]
  if (names.some(name => !Object.hasOwn(toolset.actions, name))) throw new Error(`Use ${Object.keys(toolset.actions).join(', ')} or all.`)
  if (base !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(base)) throw new Error('--base takes one commit or branch name.')
  const git = (...args) => { const out = run('git', args, dir); return out.code === 0 ? out.stdout.trim() : null }
  const top = git('rev-parse', '--show-toplevel'), candidate = git('rev-parse', '--verify', 'HEAD')
  if (!top || !candidate) throw new Error('The project needs a Git commit to check.')
  if (base && git('rev-parse', '--verify', '--end-of-options', `${base}^{commit}`) === null) throw new Error('--base is not a commit here.')
  const clean = () => git('status', '--porcelain') === '' && git('rev-parse', 'HEAD') === candidate
  const before = clean()
  const origin = repository ?? git('remote', 'get-url', 'origin')?.replace(/\.git$/, '').match(/[^/:]+\/[^/:]+$/)?.[0]
  const checks = []
  for (const name of names) {
    const specs = toolset.actions[name], used = specs.any ? ['any'] : stacks(dir)
    if (!used.length) checks.push({ action: name, ...notReady('no go.mod, pom.xml or tsconfig.json here') })
    for (const stack of used) {
      const spec = specs[stack], started = Date.now(), outcome = tools[spec.tool](dir, spec, base)
      const config = spec.config ? readFileSync(join(here, spec.config)) : `${spec.tool} defaults`
      checks.push({ action: name, tool: spec.tool, ...outcome, item: specs.item, config_digest: sha256(config), duration_ms: Date.now() - started })
    }
  }
  // A receipt describes a commit, so uncommitted work gets feedback only. Each has exactly the fields of Arcade's
  // receipt_report tool: an assistant sends it unchanged.
  const committed = before && clean(), at = new Date().toISOString()
  const receipts = !committed || !origin ? [] : checks.filter(c => c.item && c.version && ['PASSED', 'FAILED'].includes(c.result)).map(c => ({
    tool: c.tool, version: c.version, config_digest: c.config_digest, repository: origin, module: relative(realpathSync(top), dir) || '.',
    candidate, job: `check-${c.action}`, run: at, item: c.item, result: c.result, duration_ms: c.duration_ms }))
  return { toolset: toolset.version, candidate, committed, checks, receipts }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href && !helped(fileURLToPath(import.meta.url))) {
  const [action, project, ...rest] = process.argv.slice(2), options = {}
  try {
    for (let i = 0; i < rest.length; i += 2) {
      if (!['--base', '--repository'].includes(rest[i]) || !rest[i + 1]) throw new Error(`Unknown option ${rest[i]}`)
      options[rest[i].slice(2)] = rest[i + 1]
    }
    if (!action || !project) throw new Error('node tools/check.mjs <format|names|secrets|architecture|all> <project folder> [--base <commit>] [--repository <owner/name>]')
    const report = check(action, project, options)
    console.log(JSON.stringify(report, null, 2))
    process.exitCode = report.checks.some(c => c.result === 'FAILED') ? 1 : report.checks.some(c => c.result === 'NOT_READY') ? 2 : 0
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
