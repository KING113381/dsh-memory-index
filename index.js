/**
 * dsh-memory-index — a read-only, cross-workspace memory index for DeepSeek Harness.
 *
 * It indexes two memory stores that do not see each other by default:
 *   1. the dsh-memory repository (memory/, soul/, handoff/, projects/, log/)
 *   2. DS Bot's own, group and team memory (only Markdown, never snapshots or journals)
 *
 * This plugin never writes to either store. The index lives in memory and is rebuilt
 * for each tool call, so there is no index file to go stale and nothing to clean up.
 * There are no write tools in this phase; write capability is intentionally absent.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'memory-index'
export const inject = ['tools', 'systemPrompt']

export const VERSION = '0.1.0'

const SEARCH_DEFAULT = 8
const SEARCH_MAX = 20
const READ_DEFAULT = 6000
const READ_MAX = 7000
const MAX_DOC_BYTES = 512 * 1024

const MAIN_SCOPES = [
  ['memory', '记忆'],
  ['soul', '偏好'],
  ['handoff', '交接'],
  ['projects', '项目'],
  ['log', '对话'],
]

const SECTION_TEXT = [
  '## 跨工作区总记忆索引（只读）',
  '',
  '`memory_index_search` 可以跨工作区搜发哥的总记忆：dsh-memory 的 memory、soul、handoff、projects、log，以及 DS Bot 的 own、group、team 记忆。',
  '碰到「之前」「上次」「你记得吗」或要沿用旧做法，先调用 `memory_index_search`；命中后用 `memory_index_read` 按结果里的 id 读原文。',
  '会话自己的记忆工具只覆盖自己那一份（如 bot_recall / read_own_chat / 当前工作区），搜不到不代表没有记录。索引只读，不会修改、复制或新增原记忆。',
].join('\n')

function defaultDshHome() {
  return process.env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh')
}

function defaultMainRoot(home) {
  return path.join(path.dirname(home), 'Documents', 'deepseek-harness', 'default-workspace', 'dsh-memory')
}

function cleanPath(value) {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text === '' ? undefined : path.resolve(text)
}

/** Resolve the three roots. Explicit config wins; the rest follows the current DSH home. */
export function resolveOptions(config = {}) {
  const home = defaultDshHome()
  return {
    mainRoot: cleanPath(config.mainRoot) ?? cleanPath(process.env.DSH_MEMORY_INDEX_MAIN_ROOT) ?? path.resolve(defaultMainRoot(home)),
    botMemoryRoot: cleanPath(config.botMemoryRoot) ?? path.join(home, 'bot', 'memory'),
    botStateFile: cleanPath(config.botStateFile) ?? path.join(home, 'bot', 'state.json'),
  }
}

function walkMarkdown(dir, skipDirs = new Set()) {
  const out = []
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) continue
      out.push(...walkMarkdown(full, skipDirs))
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      out.push(full)
    }
  }
  return out
}

function readMarkdown(file) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > MAX_DOC_BYTES) return null
    return fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '')
  } catch {
    return null
  }
}

function frontmatter(text) {
  if (!text.startsWith('---\n')) return {}
  const end = text.indexOf('\n---', 4)
  if (end < 0) return {}
  const fields = {}
  for (const line of text.slice(4, end).split('\n')) {
    const match = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line)
    if (match) fields[match[1]] = match[2].trim().replace(/^['"]|['"]$/g, '')
  }
  return fields
}

function firstHeading(text) {
  const match = /^#\s+(.+)$/m.exec(text)
  return match ? match[1].trim() : ''
}

function shortId(id) {
  return id.length > 14 ? `${id.slice(0, 10)}…` : id
}

function readState(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    const bots = Array.isArray(parsed.bots)
      ? Object.fromEntries(parsed.bots.map(bot => [bot.id, bot]))
      : (parsed.bots ?? {})
    return { bots, rooms: parsed.rooms ?? {} }
  } catch {
    return { bots: {}, rooms: {} }
  }
}

function botLabel(rel, state) {
  const parts = rel.split('/')
  if (parts[0] === 'bots') {
    const id = parts[1] ?? ''
    const bot = state.bots[id]
    return `DS Bot · ${bot?.name || shortId(id)} 的记忆`
  }
  if (parts[0] === 'groups') {
    const id = parts[1] ?? ''
    const room = state.rooms[id]
    return `DS Bot · 群「${room?.name || shortId(id)}」记忆`
  }
  if (parts[0] === 'team') return 'DS Bot · 团队记忆'
  return `DS Bot · ${rel}`
}

function isPrivateBot(bot) {
  return bot?.private === true || bot?.privacy === true
}

/**
 * Build the read-only index. Reads Markdown only, follows no symlinks, and never writes.
 * @returns {{docs: Array, issues: string[], state: {bots: object, rooms: object}}}
 */
export function buildIndex(options) {
  const docs = []
  const issues = []
  const state = readState(options.botStateFile)

  if (!options.mainRoot || !fs.existsSync(options.mainRoot)) {
    issues.push(`找不到 dsh-memory 根目录：${options.mainRoot || '(未配置)'}`)
  } else {
    for (const [scope, label] of MAIN_SCOPES) {
      const dir = path.join(options.mainRoot, scope)
      if (!fs.existsSync(dir)) continue
      for (const file of walkMarkdown(dir, new Set(['archive']))) {
        const text = readMarkdown(file)
        if (text === null) continue
        const rel = path.relative(options.mainRoot, file).split(path.sep).join('/')
        const fm = frontmatter(text)
        docs.push({
          id: `dsh-memory/${rel}`,
          group: 'dsh-memory',
          kind: scope,
          label: `dsh-memory · ${label}`,
          title: (fm.description || firstHeading(text) || path.basename(rel, '.md')).slice(0, 160),
          description: fm.description || '',
          path: file,
          text,
        })
      }
    }
  }

  if (!options.botMemoryRoot || !fs.existsSync(options.botMemoryRoot)) {
    issues.push(`找不到 DS Bot 记忆目录：${options.botMemoryRoot || '(未配置)'}`)
  } else {
    const root = options.botMemoryRoot
    const add = (group) => {
      for (const file of walkMarkdown(path.join(root, group), new Set(['archive']))) {
        const rel = path.relative(root, file).split(path.sep).join('/')
        const parts = rel.split('/')
        if (group === 'bots' && isPrivateBot(state.bots[parts[1]])) continue
        if (group === 'groups' && state.rooms[parts[1]]?.private === true) continue
        const text = readMarkdown(file)
        if (text === null) continue
        docs.push({
          id: `dsbot/${rel}`,
          group: 'dsbot',
          kind: group,
          label: botLabel(rel, state),
          title: `${botLabel(rel, state)} · ${parts.at(-1)}`.slice(0, 160),
          description: '',
          path: file,
          text,
        })
      }
    }
    for (const group of ['bots', 'groups', 'team']) add(group)
  }

  docs.sort((a, b) => a.id.localeCompare(b.id))
  return { docs, issues, state }
}

function normalizeText(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').normalize('NFKC').toLowerCase()
}

export function queryTerms(query) {
  const raw = String(query ?? '').trim()
  if (raw === '') return []
  return [...new Set(normalizeText(raw).split(/[\s,，。；;、]+/u).filter(Boolean))]
}

function countOccurrences(haystack, needle) {
  let count = 0
  let at = 0
  while (needle.length > 0) {
    const found = haystack.indexOf(needle, at)
    if (found < 0) break
    count += 1
    at = found + needle.length
  }
  return count
}

function contextSnippet(text, terms) {
  const lower = text.toLowerCase()
  let at = -1
  for (const term of terms) {
    const found = lower.indexOf(term.toLowerCase())
    if (found >= 0 && (at < 0 || found < at)) at = found
  }
  if (at < 0) {
    return { line: 1, snippet: text.replace(/\s+/g, ' ').trim().slice(0, 200) }
  }
  const line = text.slice(0, at).split('\n').length
  const from = Math.max(0, at - 100)
  const to = Math.min(text.length, at + 180)
  const body = text.slice(from, to).replace(/\s+/g, ' ').trim()
  return {
    line,
    snippet: `${from > 0 ? '… ' : ''}${body}${to < text.length ? ' …' : ''}`,
  }
}

/**
 * Rank documents by how many query terms they contain. All terms are required when
 * possible; if none match all, partial matches are returned with `partial: true`.
 */
export function searchIndex(index, query, { limit = SEARCH_DEFAULT } = {}) {
  const terms = queryTerms(query)
  if (terms.length === 0) return { terms, hits: [], partial: false, total: 0 }
  const wanted = Math.max(1, Math.min(SEARCH_MAX, Number.isFinite(limit) ? Math.trunc(limit) : SEARCH_DEFAULT))
  const hits = []
  for (const doc of index.docs) {
    const haystack = normalizeText([doc.title, doc.description, doc.text].join('\n'))
    const titleHaystack = normalizeText(`${doc.title}\n${doc.description}`)
    let matched = 0
    let occurrences = 0
    let titleHits = 0
    for (const term of terms) {
      const count = countOccurrences(haystack, term)
      if (count > 0) matched += 1
      occurrences += count
      titleHits += countOccurrences(titleHaystack, term)
    }
    if (matched === 0) continue
    const score = matched * 100 + Math.log1p(occurrences) * 10 + titleHits * 15
    hits.push({ doc, matched, score, ...contextSnippet(doc.text, terms) })
  }
  const exact = hits.filter(hit => hit.matched === terms.length)
  const pool = exact.length > 0 ? exact : hits
  pool.sort((a, b) => b.matched - a.matched || b.score - a.score || a.doc.id.localeCompare(b.doc.id))
  return {
    terms,
    hits: pool.slice(0, wanted),
    partial: exact.length === 0 && hits.length > 0,
    total: pool.length,
  }
}

export function formatSearch(index, query, result) {
  if (result.hits.length === 0) {
    return [
      `总记忆只读索引：没有搜到「${String(query).trim()}」。`,
      `索引覆盖 dsh-memory（memory、soul、handoff、projects、log）与 DS Bot 的 own / group / team 记忆，共 ${index.docs.length} 份文档。`,
      '可以只搜一个关键词或换一个说法；这里没搜到不等于没有记录。工作区文件请用文件搜索，DS Bot 历史消息请用 read_own_chat。',
    ].join('\n')
  }
  const lines = [
    `总记忆只读索引 · 搜索「${result.terms.join(' ')}」 · 命中 ${result.total} 份文档${result.partial ? '（没有文档同时包含全部关键词，以下是部分匹配）' : ''}`,
    '',
  ]
  result.hits.forEach((hit, i) => {
    lines.push(`${i + 1}. [${hit.doc.label}] ${hit.doc.title}`)
    lines.push(`   id: ${hit.doc.id} · 第 ${hit.line} 行`)
    lines.push(`   ${hit.snippet}`)
    lines.push('')
  })
  if (result.total > result.hits.length) lines.push(`只列了前 ${result.hits.length} 份。`)
  lines.push('用 memory_index_read 传 id 读原文；只读索引，不改原记忆。')
  return lines.join('\n')
}

export function formatStatus(options, index) {
  const count = (predicate) => index.docs.filter(predicate).length
  const main = index.docs.filter(doc => doc.group === 'dsh-memory')
  const mainParts = MAIN_SCOPES.map(([scope, label]) => `${label} ${count(doc => doc.group === 'dsh-memory' && doc.kind === scope)}`)
  const dsbotParts = [
    `bot ${count(doc => doc.kind === 'bots')}`,
    `群 ${count(doc => doc.kind === 'groups')}`,
    `团队 ${count(doc => doc.kind === 'team')}`,
  ]
  const lines = [
    `总记忆只读索引 v${VERSION} · 共 ${index.docs.length} 份文档`,
    `- dsh-memory：${main.length} 份（${mainParts.join('，')}）`,
    `- DS Bot 记忆：${count(doc => doc.group === 'dsbot')} 份（${dsbotParts.join('，')}）`,
    `根目录：${options.mainRoot}`,
    `DS Bot 记忆：${options.botMemoryRoot}`,
    '只读：每次查询在内存里重建索引，不落盘，不修改原记忆；本版本不注册任何写记忆的工具。',
  ]
  if (index.issues.length > 0) lines.push(`注意：${index.issues.join('；')}`)
  return lines.join('\n')
}

function textOutput() {
  return {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: String(value) }],
  }
}

function clampInteger(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(number)))
}

export function createTools(options) {
  const searchTool = {
    name: 'memory_index_search',
    description: '跨工作区只读检索总记忆：dsh-memory（memory、soul、handoff、projects、log）和 DS Bot 的 own / group / team 记忆。查过去的事、旧决定或上次的做法先用它；命中后用结果里的 id 调 memory_index_read 读原文。只读，不修改原记忆。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, description: '关键词，空格分隔表示同时包含；中文和英文都可以。' },
        limit: { type: 'integer', minimum: 1, maximum: SEARCH_MAX, description: '最多返回几条，默认 8，最多 20。' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: textOutput(),
    isConcurrencySafe: () => true,
    execute(args) {
      const query = String(args?.query ?? '').trim()
      if (query === '') throw new Error('memory_index_search: query 不能为空')
      const index = buildIndex(options)
      const result = searchIndex(index, query, { limit: clampInteger(args?.limit, SEARCH_DEFAULT, 1, SEARCH_MAX) })
      return formatSearch(index, query, result)
    },
  }

  const readTool = {
    name: 'memory_index_read',
    description: '读取 memory_index_search 找到的总记忆原文（只读）。传搜索结果里的 id；长文按字符偏移分段，返回里会说明下一次的 offset。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1, description: '搜索结果里的 id，例如 dsh-memory/memory/dsh-kit-install.md 或 dsbot/bots/…/MEMORY.md。' },
        offset: { type: 'integer', minimum: 0, description: '从第几个字符开始读，默认 0。' },
        limit: { type: 'integer', minimum: 200, maximum: READ_MAX, description: '本次最多读多少字符，默认 6000，最多 7000。' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    output: textOutput(),
    isConcurrencySafe: () => true,
    execute(args) {
      const id = String(args?.id ?? '').trim().replaceAll('\\', '/')
      const index = buildIndex(options)
      const doc = index.docs.find(item => item.id === id)
        ?? index.docs.find(item => item.id.toLowerCase() === id.toLowerCase())
      if (!doc) {
        return `没有找到 id 为「${id}」的总记忆文档。先用 memory_index_search 搜索，再把结果里的 id 传进来。`
      }
      const text = doc.text
      const offset = clampInteger(args?.offset, 0, 0, Math.max(0, text.length))
      if (offset >= text.length && text.length > 0) {
        return `offset ${offset} 已经到全文末尾（全文 ${text.length} 字符）。`
      }
      const limit = clampInteger(args?.limit, READ_DEFAULT, 200, READ_MAX)
      const end = Math.min(text.length, offset + limit)
      const startLine = text.slice(0, offset).split('\n').length
      const endLine = text.slice(0, end).split('\n').length
      const parts = [
        `[${doc.label}] ${doc.title}`,
        doc.path,
        `字符 ${offset}–${end} / ${text.length} · 第 ${startLine}–${endLine} 行`,
        '────────',
        text.slice(offset, end),
        '────────',
      ]
      if (end < text.length) parts.push(`还有 ${text.length - end} 字符，用 offset=${end} 继续读。`)
      else parts.push('已读到末尾。')
      return parts.join('\n')
    },
  }

  const statusTool = {
    name: 'memory_index_status',
    description: '查看跨工作区总记忆只读索引的覆盖情况：搜的是哪些目录、各有多少份文档、根目录是否可达。只读，不需要参数。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: textOutput(),
    isConcurrencySafe: () => true,
    execute() {
      return formatStatus(options, buildIndex(options))
    },
  }

  return [searchTool, readTool, statusTool]
}

export function apply(ctx, config = {}) {
  const options = resolveOptions(config)
  ctx.effect(() => {
    const disposers = []
    try {
      disposers.push(ctx.systemPrompt.section({
        name: 'dsh-memory-index',
        order: 10330,
        text: SECTION_TEXT,
        retirement: '跨工作区总记忆索引已停用，memory_index_* 工具不再可用。',
      }))
      for (const tool of createTools(options)) disposers.push(ctx.tools.register(tool))
    } catch (error) {
      for (const dispose of disposers.reverse()) {
        try { dispose?.() } catch { /* ignore cleanup failure */ }
      }
      throw error
    }
    return () => {
      for (const dispose of disposers.reverse()) {
        try { dispose?.() } catch { /* ignore cleanup failure */ }
      }
    }
  })
}
