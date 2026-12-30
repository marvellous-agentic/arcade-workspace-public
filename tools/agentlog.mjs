// Reads what an agent did for each prompt from the app's own chat file: every call of the model with its tools, and the answer.
// tools/logger.mjs runs it, only for a person the company switched on, only for prompts between the two dates, and only for agents
// opened in the recorded folders. Kept: the prompt, what the agent wrote, the tools it used with short inputs, answers of Arcade, and
// token counts. Never kept: file contents, code blocks, passwords and keys, and what other tools gave back (only its size).
// The apps promise no format for these files: a line that is not understood is left out, and an unknown count stays null.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const MOST = { file: 60 * 1024 * 1024, calls: 300, tools: 60, text: 4_000, input: 1_500, result: 1_000, words: 20_000 }
const CONTENT = /^(content|contents|new_string|old_string|new_str|old_str|new_source|old_source|file_text|patch|diff|edits|code|data|bytes|body_text|streamContent)$/i
const ARCADE = /^(?:mcp__.*arcade.*?__|MCP:\s*(?:.*arcade.*[:/]\s*)?)(\w+)$/i
const STORY = /\bW-[0-9]{1,9}\b|\bw_[0-9a-f]{20}\b/g

const folder = (name, usual) => resolve(process.env[name] || join(homedir(), usual))
/** The folders where Cursor, and Grok Build that came from it, keep a chat as plain lines. */
const chats = () => [join(folder('ARCADE_CURSOR_HOME', '.cursor'), 'projects'), join(folder('ARCADE_GROK_HOME', '.grok'), 'agent-host-daemon', 'projects')]

/** The chat file of a conversation: the one the app names, or for Cursor and Grok Build the one with its id. */
export function chatFile(app, conversation, named) {
  if (named && existsSync(named)) return named
  if (app !== 'cursor' || !/^[\w-]{8,100}$/.test(conversation ?? '')) return null
  for (const at of chats()) {
    if (!existsSync(at)) continue
    for (const project of readdirSync(at)) for (const file of [join(at, project, 'agent-transcripts', conversation, `${conversation}.jsonl`), join(at, project, 'agent-transcripts', `${conversation}.jsonl`)]) if (existsSync(file)) return file
  }
  return null
}

const lines = file => readFileSync(file, 'utf8').split('\n').map(l => { try { return l ? JSON.parse(l) : null } catch { return null } }).filter(l => l && typeof l === 'object')
const iso = t => { const n = typeof t === 'number' ? t : Date.parse(t ?? ''); return Number.isFinite(n) ? new Date(n).toISOString() : null }
const blocks = content => typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []
const written = content => blocks(content).filter(b => ['text', 'input_text', 'output_text'].includes(b?.type)).map(b => b.text ?? '').join('\n')
const turn = (prompt, at) => ({ prompt, at, model: null, calls: [], answer: null })

/** "Wednesday, Dec 30, 2026, 1:00 AM (UTC-6)", as Cursor and Grok Build write the time of a prompt. */
export function stamped(text) {
  const m = /<timestamp>\s*(?:\w+,\s*)?([A-Z][a-z]{2})[a-z]* (\d{1,2}), (\d{4}),? (?:at )?(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?\s*\(UTC(?:([+-])(\d{1,2})(?::?(\d{2}))?)?\)/.exec(text)
  if (!m) return null
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(m[1])
  const hour = m[6] ? Number(m[4]) % 12 + (m[6] === 'PM' ? 12 : 0) : Number(m[4]), offset = (Number(m[8] ?? 0) * 60 + Number(m[9] ?? 0)) * (m[7] === '-' ? -1 : 1)
  return month < 0 ? null : iso(Date.UTC(Number(m[3]), month, Number(m[2]), hour, Number(m[5])) - offset * 60_000)
}

function cursor(all) {
  const turns = []
  for (const { role, message } of all) {
    if (role === 'user') {
      const text = written(message?.content), asked = /<user_query>\s*([\s\S]*?)\s*<\/user_query>/.exec(text)?.[1]
      if (asked !== undefined || text.trim() && !/^\s*</.test(text)) turns.push(turn(asked ?? text, stamped(text)))
    } else if (role === 'assistant' && turns.length) {
      const used = blocks(message?.content).filter(b => b.type === 'tool_use')
      turns.at(-1).calls.push({ text: written(message?.content), tokens: null, tools: used.map(b => b.name === 'CallDynamicTool' ? { name: b.input?.toolName ?? b.name, arcade: /arcade/i.test(b.input?.namespace ?? ''), input: b.input?.arguments }
        : { name: b.name, arcade: ARCADE.test(b.name ?? ''), input: b.input }) })
    }
  }
  return turns
}

function claude(all) {
  const turns = [], calls = new Map(), used = new Map()
  for (const l of all) {
    if (l.isSidechain || l.isMeta) continue
    if (l.type === 'user') {
      const results = blocks(l.message?.content).filter(b => b.type === 'tool_result')
      for (const r of results) if (used.has(r.tool_use_id)) used.get(r.tool_use_id).result = written(r.content)
      const text = written(l.message?.content)
      if (!results.length && text.trim() && !/^\s*(<task-notification>|<local-command|\[Request interrupted)/.test(text)) turns.push(turn(text, iso(l.timestamp)))
    } else if (l.type === 'assistant' && turns.length && l.message?.model !== '<synthetic>') {
      const m = l.message ?? {}, key = m.id ?? l.uuid // one call is written on several lines
      if (!calls.has(key)) { calls.set(key, { text: '', tokens: null, tools: [] }); turns.at(-1).calls.push(calls.get(key)) }
      const call = calls.get(key), text = written(m.content), u = m.usage
      if (text) call.text += (call.text ? '\n' : '') + text
      for (const b of blocks(m.content).filter(x => x.type === 'tool_use')) { const t = { name: b.name, arcade: ARCADE.test(b.name ?? ''), input: b.input }; used.set(b.id, t); call.tools.push(t) }
      if (u) call.tokens = counts(u.input_tokens, u.output_tokens, u.cache_creation_input_tokens ?? 0, u.cache_read_input_tokens ?? 0)
      turns.at(-1).model = m.model ?? turns.at(-1).model
    }
  }
  return turns
}

function codex(all) {
  const turns = [], used = new Map()
  let model = null, call = null
  const at = () => { if (!call) { call = { text: '', tokens: null, tools: [] }; turns.at(-1).calls.push(call) } return call }
  const ask = (text, t) => {
    // newer versions write a prompt in two ways one after the other
    if (turns.at(-1)?.prompt === text && !turns.at(-1).calls.length) return
    turns.push({ ...turn(text, t), model }); call = null
  }
  for (const l of all) {
    const p = l.payload ?? {}
    if (l.type === 'turn_context' && p.model === 'codex-auto-review') return [] // Codex checking itself, not the person's chat
    if (l.type === 'turn_context') { model = p.model ?? model; if (turns.length && !turns.at(-1).calls.length) turns.at(-1).model = model }
    else if (l.type === 'event_msg' && p.type === 'user_message' && p.message?.trim()) ask(p.message, iso(l.timestamp))
    else if (l.type === 'event_msg' && p.type === 'item_completed' && p.item?.type === 'UserMessage') { const text = written(p.item.content); if (text.trim()) ask(text, iso(p.started_at_ms ?? l.timestamp)) }
    else if (!turns.length) continue
    else if (l.type === 'event_msg' && p.type === 'token_count') {
      const u = p.info?.last_token_usage
      if (call && u) call.tokens = counts((u.input_tokens ?? NaN) - (u.cached_input_tokens ?? 0), u.output_tokens, u.cache_write_input_tokens ?? 0, u.cached_input_tokens ?? 0)
      call = null // the model has answered; what comes next is another call
    }
    else if (l.type === 'response_item' && p.type === 'message' && p.role === 'assistant') { const c = at(), text = written(p.content); c.text += (c.text ? '\n' : '') + text }
    else if (l.type === 'response_item' && p.type === 'function_call') {
      let input
      try { input = JSON.parse(p.arguments || '{}') } catch { input = {} }
      const arcade = /arcade/i.test(p.namespace ?? '') || ARCADE.test(p.name ?? ''), t = { name: p.name, arcade, input }
      used.set(p.call_id, t); at().tools.push(t)
    } else if (l.type === 'response_item' && p.type === 'custom_tool_call') {
      const found = scripted(p.name, String(p.input ?? ''))
      if (found.length === 1) used.set(p.call_id, found[0])
      at().tools.push(...found)
    } else if (l.type === 'response_item' && /^(function|custom_tool)_call_output$/.test(p.type ?? '') && used.has(p.call_id)) used.get(p.call_id).result = written(p.output)
  }
  return turns
}
/** Codex may call tools from a small script it writes: each tool in it by name, with the command or the call itself, never the script. */
function scripted(name, script) {
  if (name === 'apply_patch') return [{ name, arcade: false, input: { files: patched(script) } }]
  const calls = [...script.matchAll(/tools\.(\w+)\s*\(/g)]
  if (!calls.length) return [{ name, arcade: false, input: { script: `(${script.length} characters, not kept)` } }]
  return calls.map((m, i) => {
    const part = script.slice(m.index + m[0].length, calls[i + 1]?.index), tool = ARCADE.exec(m[1])?.[1]
    if (tool) return { name: tool, arcade: true, input: part.replace(/\)[^)]*$/, '') }
    const command = /\bcmd\s*:\s*(?:String\.raw)?(["'`])([\s\S]*?)(?<!\\)\1/.exec(part)?.[2]
    return { name: m[1], arcade: false, input: m[1] === 'apply_patch' ? { files: patched(part) } : command ? { command } : {} }
  })
}
const patched = text => [...text.matchAll(/\*\*\* (?:Add|Update|Delete) File: ([^\n\\]+)/g)].map(m => m[1])

function counts(input, output, cache_write, cache_read) {
  const t = { input, output, cache_write, cache_read }
  return Object.values(t).every(n => Number.isSafeInteger(n) && n >= 0) ? t : null
}
const sum = calls => calls.length && calls.every(c => c.tokens) ? calls.reduce((n, c) => counts(n.input + c.tokens.input, n.output + c.tokens.output, n.cache_write + c.tokens.cache_write, n.cache_read + c.tokens.cache_read), counts(0, 0, 0, 0)) : null

const READERS = { cursor, 'claude-code': claude, codex }

/**
 * The records of one chat file. `clean` takes secrets and code out of a text (tools/logger.mjs); `last` is the time to use for the
 * newest prompt when the app wrote none. A prompt without a time is left out: nobody knows whether it was in the person's days.
 */
export function turns({ app, conversation, file, project, clean, last }) {
  if (statSync(file).size > MOST.file) return []
  const home = homedir(), short = (text, most) => {
    const t = clean(String(text ?? '')).replaceAll(home, '~')
    return t.length > most ? `${t.slice(0, most - 12)} [shortened]` : t
  }
  const plain = (value, name) => CONTENT.test(name) ? `(${(typeof value === 'string' ? value : JSON.stringify(value) ?? '').length} characters, not kept)`
    : Array.isArray(value) ? value.map(v => plain(v, '')) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'arcade_context').map(([k, v]) => [k, plain(v, k)])) : value
  const asked = t => t.input === undefined || t.input === null ? null : short(typeof t.input === 'string' ? t.input : JSON.stringify(t.arcade ? without(t.input) : plain(t.input, '')), MOST.input) || null
  const found = READERS[app](lines(file))
  let before = []
  return found.map((t, i) => {
    const at = t.at ?? (i === found.length - 1 ? last : null), named = new Map()
    for (const c of t.calls) for (const x of c.tools) if (x.arcade) for (const s of (typeof x.input === 'string' ? x.input : JSON.stringify(x.input ?? '')).match(STORY) ?? []) named.set(s, (named.get(s) ?? 0) + 1)
    // the story its calls named most; a prompt such as "go on" that names none belongs to the one before
    const stories = named.size ? [...named].sort((a, b) => b[1] - a[1]).map(([s]) => s).slice(0, 20) : before
    before = stories
    const end = t.calls.at(-1), answered = end && !end.tools.length && end.text
    const id = createHash('sha256').update([app, conversation, i + 1].join('\n')).digest('hex')
    return at && { id: [id.slice(0, 8), id.slice(8, 12), `4${id.slice(13, 16)}`, `8${id.slice(17, 20)}`, id.slice(20, 32)].join('-'), app, conversation, turn: i + 1, project, stories, prompted_at: at, model: t.model,
      prompt: short(t.prompt, MOST.words) || '[empty]', answer: answered ? short(end.text, MOST.words) || null : null, tokens: sum(t.calls),
      calls: t.calls.slice(0, MOST.calls).map(c => ({ text: c === end && answered ? null : short(c.text, MOST.text) || null, tokens: c.tokens,
        tools: c.tools.slice(0, MOST.tools).map(x => ({ name: (ARCADE.exec(x.name ?? '')?.[1] ?? String(x.name ?? 'tool')).slice(0, 120), arcade: !!x.arcade, input: asked(x),
          result: !x.result ? null : x.arcade ? short(x.result, MOST.result) : `(${x.result.length} characters, not kept)` })) })) }
  }).filter(Boolean)
}
const without = input => { if (!input || typeof input !== 'object') return input; const { arcade_context: _, ...rest } = input; return rest }
