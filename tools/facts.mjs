#!/usr/bin/env node
// What a repository and a change in it show by their file names, for Arcade's questions about a story:
//   node tools/facts.mjs <repository folder>                     what the repository is made of
//   node tools/facts.mjs <repository folder> --base origin/main  also what this branch changes, commits and open edits
//   node tools/facts.mjs <repository folder> --files a.sql b.go  also what these files, planned or changed, would mean
// It reads file names only, never their contents, runs offline and sends nothing. The answer is one line of JSON: the fields of
// the Arcade action facts.report. It says only what it saw: a name that shows nothing is no proof that nothing changes.
import { spawnSync } from 'node:child_process'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** What a file name shows, in the words of the standards. */
export const SIGNALS = [
  ['migration', /(^|\/)(migrations?|flyway|liquibase|alembic|changelogs?)\/.*\.(sql|xml|ya?ml|json|py|go|java|js|ts|rb)$|(^|\/)V\d[\w.]*__[^/]*\.sql$/i],
  ['dependency', /(^|\/)(go\.(mod|sum|work)|pom\.xml|package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|build\.gradle(\.kts)?|libs\.versions\.toml|build\.sbt|requirements[^/]*\.txt|Dockerfile[^/]*|Containerfile)$/],
  ['build', /(^|\/)(pom\.xml|build\.gradle(\.kts)?|build\.sbt|Makefile|Dockerfile[^/]*|Containerfile|tsconfig[^/]*\.json|vite\.config\.\w+|webpack[^/]*\.js)$/],
  ['pipeline', /(^|\/)(\.github\/(workflows|actions)\/|\.gitlab-ci\.yml$|Jenkinsfile|\.circleci\/|azure-pipelines\.yml$)/],
  ['deployment', /(^|\/)(charts?|helm|k8s|kubernetes|manifests|terraform|kustomize)\/|(^|\/)(docker-)?compose[^/]*\.ya?ml$|\.tf$/i],
  ['contract', /\.(proto|graphqls?|avsc|xsd|wsdl)$|(^|\/)[^/]*(openapi|swagger|asyncapi)[^/]*\.(ya?ml|json)$/i],
  ['wire', /\.(proto|graphqls?|avsc|xsd|wsdl)$|(^|\/)[^/]*(openapi|swagger|asyncapi)[^/]*\.(ya?ml|json)$/i],
  ['generated', /(\.pb\.go|_pb2?\.py|\.g\.\w+|\.gen\.\w+)$|(^|\/)generated\//],
  ['test', /(_test\.go|(Test|Tests|IT|Spec)\.(java|kt|scala)|\.(test|spec)\.[cm]?[jt]sx?|(^|\/)test_[^/]*\.py)$/],
  ['source', /\.(go|java|kt|scala|[cm]?[jt]sx?|py|rs|cs|rb|php|swift)$/],
  ['ui', /\.(tsx|jsx|vue|svelte|css|scss|html)$/],
  ['config', /(^|\/)(application[^/]*\.(ya?ml|properties)|config\/[^/]+|\.env\.example|[^/]*\.conf)$/],
  ['policy', /(^|\/)(CODEOWNERS|\.golangci\.ya?ml|checkstyle[^/]*\.xml|eslint\.config\.\w+|\.eslintrc[^/]*|policy\.json)$/],
  ['alert', /(^|\/)(alerts?|alerting|prometheus)\/.*\.(ya?ml|json)$/i],
  // apps on phones (ENG-12) and infrastructure (ENG-13); a screen of a web page must never look like one of an app
  ['mobile-android', /(^|\/)AndroidManifest\.xml$|(^|\/)android\/(app|gradle)\/|(^|\/)src\/(main|debug|release)\/res\//],
  ['mobile-ios', /\.(xcodeproj|xcworkspace|xcassets|xcdatamodeld)\/|(^|\/)(Podfile(\.lock)?|PrivacyInfo\.xcprivacy|[^/]*\.(entitlements|storyboard|xib))$|(^|\/)ios\/(Runner|[^/]*\.xcodeproj)\//],
  ['mobile-ui', /(^|\/)src\/main\/res\/(layout|navigation)[^/]*\/|\.(storyboard|xib)$|Screen\.(kt|swift|dart)$|ViewController\.(swift|m)$|(^|\/)lib\/.*(screens?|pages?|widgets?)\/.*\.dart$/],
  ['mobile-permission', /(^|\/)(AndroidManifest\.xml|PrivacyInfo\.xcprivacy|[^/]*\.entitlements)$|(^|\/)ios\/.*Info\.plist$/],
  ['mobile-schema', /(^|\/)schemas\/[\w.]+\/\d+\.json$|\.xcdatamodeld\//],
  ['mobile-native', /(^|\/)(Podfile(\.lock)?|pubspec\.(yaml|lock))$|\.xcworkspace\/.*Package\.resolved$|(^|\/)android\/(app\/)?build\.gradle(\.kts)?$/],
  ['mobile-release', /(^|\/)(fastlane\/|eas\.json$|ExportOptions\.plist$)/],
  ['infra-definition', /\.(tf|tfvars|bicep)$|(^|\/)(\.terraform\.lock\.hcl|Pulumi\.ya?ml)$|(^|\/)cloudformation\//i],
  ['infra-image', /(^|\/)(Dockerfile[^/]*|Containerfile|\.dockerignore)$/],
  ['infra-cluster', /(^|\/)(Chart\.yaml|kustomization\.ya?ml)$|(^|\/)(charts?|helm|k8s|kubernetes|kustomize)\/.*\.(ya?ml|tpl)$/],
  ['infra-pipeline', /(^|\/)(\.github\/(workflows|actions)\/|\.gitlab-ci\.yml$|Jenkinsfile|\.circleci\/|azure-pipelines\.yml$)/],
  ['infra-environment', /(^|\/)(environments|overlays)\/.*\.(ya?ml|tfvars|json)$|(^|\/)values-[^/]+\.ya?ml$|(^|\/)(docker-)?compose[^/]*\.ya?ml$/i],
  ['infra-access', /(^|\/)(iam|rbac)\/.*\.(tf|ya?ml|json)$|(^|\/)(iam|rbac|(cluster-?)?role(-?binding)?|service-?account)[^/]*\.(tf|ya?ml)$/i],
  ['infra-exposure', /(^|\/)(ingress|httproute|dns|firewall|security[-_]groups?|network[-_]?polic(y|ies))[^/]*\.(tf|ya?ml)$/i],
  ['infra-persistent', /(^|\/)(pvc|persistent-?volume|statefulset)[^/]*\.ya?ml$/i],
  ['infra-monitoring', /(^|\/)(alerts?|alerting|prometheus|alertmanager|grafana)\/.*\.(ya?ml|json)$|(^|\/)(alertmanager|otel-collector|prometheus)[^/]*\.ya?ml$/i],
  ['infra-recovery', /(^|\/)(backup|restore|velero|disaster-recovery)[^/]*\.(sh|ya?ml|tf)$/i],
]
const ROOTS = [['go-mod', /(^|\/)go\.mod$/], ['java-maven', /(^|\/)pom\.xml$/], ['ts-npm', /(^|\/)package\.json$/]]
// an app's own folders; a shared codebase holds the native folders and a package file too, so it stands for them
const APPS = [['flutter-mobile', /(^|\/)pubspec\.yaml$/, f => /(^|\/)(android|ios)\//.test(f)], ['react-native', /(^|\/)metro\.config\.\w+$/, () => true],
  ['android-gradle', /(^|\/)AndroidManifest\.xml$/, () => true], ['ios-xcode', /\.xcodeproj\/project\.pbxproj$/, () => true]]
// a repository of infrastructure alone; beside code these files belong to the service, whose language stays its profile
const INFRA = [['infra-terraform', /\.tf$/], ['helm', /(^|\/)Chart\.yaml$/], ['kubernetes', /(^|\/)kustomization\.ya?ml$/]]
/** Files nobody of the team writes, and files that are only text. */
export const SKIP = /(^|\/)(node_modules|vendor|target|dist|build\/generated|\.git)\//
export const TEXT = /\.(md|txt|adoc)$/i

/** One {condition, evidence} for every word the files show; only text files show "prose". */
export function shown(files) {
  const own = files.map(f => f.replaceAll('\\', '/')).filter(f => !SKIP.test(f))
  const out = SIGNALS.flatMap(([condition, name]) => { const at = own.find(f => name.test(f)); return at ? [{ condition, evidence: at }] : [] })
  return own.length && own.every(f => TEXT.test(f)) ? [{ condition: 'prose', evidence: own[0] }] : out
}

/** What a repository is made of: its language profiles, and whether it holds several. */
export function made(files) {
  const own = files.filter(f => !SKIP.test(f)), depth = at => at.sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : 1))
  const under = (dir, f) => dir === '.' || f.startsWith(dir + '/')
  const apps = [], shared = [] // [profile, files], and the folders one codebase for several platforms covers
  for (const [profile, name, fits] of APPS) {
    const at = own.filter(f => name.test(f) && !shared.some(d => under(d, f)) && own.some(o => under(dirname(f), o) && fits(o)))
    if (!at.length) continue
    apps.push([profile, at])
    if (profile === 'flutter-mobile' || profile === 'react-native') shared.push(...at.map(f => dirname(f)))
  }
  const native = own.filter(f => apps.some(([p]) => p === 'react-native') && /(^|\/)package\.json$/.test(f) && shared.includes(dirname(f)))
  const roots = [...ROOTS.map(([profile, name]) => [profile, own.filter(f => name.test(f) && !native.includes(f))]), ...apps].filter(([, at]) => at.length)
  if (!roots.length) roots.push(...INFRA.map(([profile, name]) => [profile, own.filter(f => name.test(f))]).filter(([, at]) => at.length))
  const out = roots.map(([profile, at]) => ({ condition: `profile/${profile}`, evidence: depth(at)[0] }))
  if (apps.length) for (const [word, name] of SIGNALS) if (word === 'mobile-android' || word === 'mobile-ios') { const at = own.find(f => name.test(f)); if (at) out.push({ condition: word, evidence: at }) }
  // a parent build with its modules is one root; the shallowest file of each kind stands for the files below it
  const place = f => /\.xcodeproj\//.test(f) ? dirname(dirname(f)) : dirname(f)
  const tops = roots.filter(([p]) => !INFRA.some(([i]) => i === p)).flatMap(([, at]) => at.filter(f => !at.some(o => o !== f && under(place(o), f))))
  if (new Set(tops.map(place)).size > 1) out.push({ condition: 'mixed-repository', evidence: tops.slice(0, 3).join(', ') })
  return out
}

function git(dir, ...args) {
  const r = spawnSync('git', ['-C', dir, '-c', 'core.quotepath=off', ...args], { encoding: 'utf8', maxBuffer: 1 << 28 })
  if (r.status !== 0) throw new Error((r.stderr || r.error?.message || 'git failed').trim().split('\n')[0])
  return r.stdout.split('\n').map(l => l.trim()).filter(Boolean)
}

export function facts(dir, { base, files } = {}) {
  const [revision] = git(dir, 'rev-parse', 'HEAD'), all = git(dir, 'ls-files')
  let remote = ''
  try { [remote] = git(dir, 'remote', 'get-url', 'origin') } catch { /* a folder without a remote is named after itself */ }
  const repository = (/[:/]([^/:]+\/[^/]+?)(\.git)?$/.exec(remote)?.[1] ?? basename(resolve(dir))).toLowerCase()
  const out = { repository, revision, made: made(all) }
  const changed = [...(files ?? []), ...(base ? [...git(dir, 'diff', '--name-only', '--no-renames', `${base}...HEAD`), ...git(dir, 'diff', '--name-only', '--no-renames', 'HEAD'), ...git(dir, 'ls-files', '--others', '--exclude-standard')] : [])]
  if (base || files) { out.changed = shown([...new Set(changed)]); out.files = new Set(changed).size }
  return out
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), at = args.indexOf('--files'), files = at < 0 ? undefined : args.splice(at).slice(1), b = args.indexOf('--base'), base = b < 0 ? undefined : args.splice(b, 2)[1]
  if (args.length !== 1 || b >= 0 && !base) { console.error('Use: node tools/facts.mjs <repository folder> [--base origin/main] [--files names...]'); process.exit(2) }
  try { console.log(JSON.stringify(facts(args[0], { base, files }))) } catch (e) { console.error(`Not read: ${e.message}`); process.exit(1) }
}
