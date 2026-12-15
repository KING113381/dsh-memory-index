import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  apply,
  buildIndex,
  createTools,
  formatSearch,
  queryTerms,
  resolveOptions,
  searchIndex,
} from '../index.js'

const here = path.dirname(fileURLToPath(import.meta.url))

function write(root, rel, text) {
  const file = path.join(root, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
  return file
}

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-index-test-'))
  const mainRoot = path.join(root, 'dsh-memory')
  const botMemoryRoot = path.join(root, 'bot', 'memory')
  const botStateFile = path.join(root, 'bot', 'state.json')

  write(mainRoot, 'memory/kit.md', [
    '---',
    'type: project',
    'name: kit',
    'description: 工具包装在哪',
    '---',
    '',
    'Tabbit 浏览器已装，CLI 在 C:\\Tools\\tabbit-cli.exe，Windows 上用 CMD 输入重定向。',
    '',
  ].join('\n'))
  write(mainRoot, 'memory/other.md', '# 今天吃什么\n\n随便。\n')
  write(mainRoot, 'soul/soul.md', '# Soul\n\n先给方案，点头再动手。\n')
  write(mainRoot, 'handoff/CURRENT.md', '# 交接\n\nnext: 把跨工作区总记忆索引接上。\n')
  write(mainRoot, 'projects/xianyu.md', '# 闲鱼项目\n\n选品雷达。\n')
  write(mainRoot, 'log/2026-12-15.md', '# 2026-12-15\n\n发哥说：先搜现成。\n')
  write(mainRoot, 'memory/long.md', `# 长文\n\n${'甲'.repeat(1500)}尾巴-唯一标识\n`)
  write(mainRoot, 'memory/bom.md', '\uFEFF---\ntype: reference\ndescription: 带 BOM 的条目\n---\n\nbom-title-sentinel\n')
  write(mainRoot, 'env/keys.env', 'TOP_SECRET_TOKEN=do-not-index-this\n')

  write(botMemoryRoot, 'bots/session-chief/MEMORY.md', [
    '# Memory',
    '',
    '- 用户曾提出「不开 AdsPower 客户端也能用」的诉求；chief-only-fact [id: d297; added: 2026-12-14]',
    '',
  ].join('\n'))
  write(botMemoryRoot, 'bots/session-chief/topic-earlier.md', '# Earlier\n\n这一段是 Chief 的主题记忆 topic-marker-chief。\n')
  write(botMemoryRoot, 'bots/session-private/MEMORY.md', '# Memory\n\nprivate-memory-sentinel\n')
  write(botMemoryRoot, 'groups/session-group/MEMORY.md', '# Memory\n\n- 用户抖音号 78546421362 的旧号不做儿童动画 [id: a715]\n')
  write(botMemoryRoot, 'team/MEMORY.md', '# Memory\n\n- 团队共享：先搜再写 team-marker-only\n')
  write(botMemoryRoot, 'snapshots/session-x.seen', 'snapshot-sentinel\n')
  write(path.join(root, 'bot'), 'state.json', JSON.stringify({
    bots: {
      'session-chief': { id: 'session-chief', name: 'Chief' },
      'session-private': { id: 'session-private', name: '私密助手', private: true },
    },
    rooms: { 'session-group': { id: 'session-group', name: '抖音运营组' } },
  }))

  return {
    root,
    mainRoot,
    botMemoryRoot,
    botStateFile,
    options: resolveOptions({ mainRoot, botMemoryRoot, botStateFile }),
  }
}

function snapshotDir(root) {
  const out = {}
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(full)
      else if (entry.isFile()) {
        const bytes = fs.readFileSync(full)
        out[path.relative(root, full)] = crypto.createHash('sha256').update(bytes).digest('hex')
      }
    }
  }
  visit(root)
  return out
}

test('resolveOptions accepts explicit roots', () => {
  const fixture = makeFixture()
  assert.equal(fixture.options.mainRoot, fixture.mainRoot)
  assert.equal(fixture.options.botMemoryRoot, fixture.botMemoryRoot)
  assert.equal(fixture.options.botStateFile, fixture.botStateFile)
})

test('buildIndex covers both stores and excludes private, archive and non-memory files', () => {
  const fixture = makeFixture()
  const index = buildIndex(fixture.options)
  const ids = index.docs.map(doc => doc.id)
  assert.ok(ids.includes('dsh-memory/memory/kit.md'))
  assert.ok(ids.includes('dsh-memory/soul/soul.md'))
  assert.ok(ids.includes('dsbot/bots/session-chief/MEMORY.md'))
  assert.ok(ids.includes('dsbot/bots/session-chief/topic-earlier.md'))
  assert.ok(ids.includes('dsbot/groups/session-group/MEMORY.md'))
  assert.ok(ids.includes('dsbot/team/MEMORY.md'))
  assert.ok(!ids.some(id => id.includes('session-private')))
  assert.ok(!ids.some(id => id.includes('snapshots')))
  assert.ok(!ids.some(id => id.includes('keys.env')))
  const everything = index.docs.map(doc => doc.text).join('\n')
  assert.ok(!everything.includes('private-memory-sentinel'))
  assert.ok(!everything.includes('do-not-index-this'))
  assert.deepEqual(index.issues, [])
})

test('search finds a dsh-memory fact and a DS Bot memory fact from one index', () => {
  const fixture = makeFixture()
  const index = buildIndex(fixture.options)

  const tabbit = searchIndex(index, 'tabbit')
  assert.equal(tabbit.hits[0].doc.id, 'dsh-memory/memory/kit.md')
  assert.ok(tabbit.hits[0].snippet.includes('tabbit-cli.exe'))
  assert.equal(tabbit.partial, false)

  const adspower = searchIndex(index, 'AdsPower')
  assert.equal(adspower.hits[0].doc.id, 'dsbot/bots/session-chief/MEMORY.md')
  assert.match(adspower.hits[0].doc.label, /Chief/)

  const group = searchIndex(index, '78546421362')
  assert.equal(group.hits[0].doc.id, 'dsbot/groups/session-group/MEMORY.md')
  assert.match(group.hits[0].doc.label, /抖音运营组/)

  const team = searchIndex(index, 'team-marker-only')
  assert.equal(team.hits[0].doc.id, 'dsbot/team/MEMORY.md')

  const bom = searchIndex(index, 'bom-title-sentinel')
  assert.equal(bom.hits[0].doc.title, '带 BOM 的条目')
})

test('all query terms are required when possible, with partial matches as a fallback', () => {
  const fixture = makeFixture()
  const index = buildIndex(fixture.options)
  assert.deepEqual(queryTerms('  Tabbit　CLI，浏览器 '), ['tabbit', 'cli', '浏览器'])
  const both = searchIndex(index, 'Tabbit CLI')
  assert.equal(both.hits[0].doc.id, 'dsh-memory/memory/kit.md')
  assert.equal(both.partial, false)
  const partial = searchIndex(index, 'tabbit 完全不会命的词')
  assert.equal(partial.partial, true)
  assert.equal(partial.hits[0].doc.id, 'dsh-memory/memory/kit.md')
  assert.match(formatSearch(index, 'tabbit 完全不会命的词', partial), /部分匹配/)
  const none = formatSearch(index, '完全没有这种内容', searchIndex(index, '完全没有这种内容'))
  assert.match(none, /没有搜到/)
})

test('context snippet stays small even when the matching line is huge', () => {
  const fixture = makeFixture()
  const index = buildIndex(fixture.options)
  const result = searchIndex(index, '尾巴-唯一标识')
  assert.equal(result.hits[0].doc.id, 'dsh-memory/memory/long.md')
  assert.ok(result.hits[0].snippet.length <= 340)
  assert.ok(result.hits[0].snippet.includes('尾巴-唯一标识'))
})

test('read tool returns original text, paginates, and rejects unknown or traversal ids', async () => {
  const fixture = makeFixture()
  const tools = Object.fromEntries(createTools(fixture.options).map(tool => [tool.name, tool]))
  assert.deepEqual(Object.keys(tools).sort(), ['memory_index_read', 'memory_index_search', 'memory_index_status'])

  const kit = await tools.memory_index_read.execute({ id: 'dsh-memory/memory/kit.md' })
  assert.match(kit, /tabbit-cli\.exe/)
  assert.match(kit, /已读到末尾/)

  const first = await tools.memory_index_read.execute({ id: 'dsh-memory/memory/long.md', offset: 0, limit: 300 })
  assert.match(first, /还有 \d+ 字符/)
  const nextOffset = Number(/offset=(\d+)/.exec(first)[1])
  const second = await tools.memory_index_read.execute({ id: 'dsh-memory/memory/long.md', offset: nextOffset, limit: 300 })
  assert.ok(second.includes('字符 300–600'))

  const missing = await tools.memory_index_read.execute({ id: '../../Windows/win.ini' })
  assert.match(missing, /没有找到/)
  assert.ok(!missing.includes('[fonts]'))
})

test('search, read and status do not change any byte of either memory store', async () => {
  const fixture = makeFixture()
  const before = snapshotDir(fixture.root)
  const tools = Object.fromEntries(createTools(fixture.options).map(tool => [tool.name, tool]))
  const found = await tools.memory_index_search.execute({ query: 'tabbit', limit: 5 })
  assert.match(found, /dsh-memory\/memory\/kit\.md/)
  assert.match(await tools.memory_index_status.execute({}), /跨工作区总记忆只读索引|总记忆只读索引/)
  await tools.memory_index_read.execute({ id: 'dsbot/team/MEMORY.md' })
  const after = snapshotDir(fixture.root)
  assert.deepEqual(after, before)
})

test('status counts both stores and reports a missing root without throwing', async () => {
  const fixture = makeFixture()
  const tools = Object.fromEntries(createTools(fixture.options).map(tool => [tool.name, tool]))
  const status = await tools.memory_index_status.execute({})
  assert.match(status, /dsh-memory：\d+ 份/)
  assert.match(status, /DS Bot 记忆：\d+ 份/)
  assert.match(status, /只读/)
  const broken = createTools({ ...fixture.options, mainRoot: path.join(fixture.root, 'not-there') })
  const missing = await broken.find(tool => tool.name === 'memory_index_status').execute({})
  assert.match(missing, /注意：找不到 dsh-memory 根目录/)
})

test('apply registers one prompt section and exactly three read-only tools', () => {
  const fixture = makeFixture()
  const sections = []
  const tools = new Map()
  const effects = []
  const ctx = {
    systemPrompt: {
      section(spec) {
        sections.push(spec)
        return () => sections.splice(sections.indexOf(spec), 1)
      },
    },
    tools: {
      register(tool) {
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      },
    },
    effect(callback) {
      effects.push(callback())
    },
  }
  apply(ctx, fixture.options)
  assert.equal(sections.length, 1)
  assert.match(sections[0].text, /memory_index_search/)
  assert.deepEqual([...tools.keys()].sort(), ['memory_index_read', 'memory_index_search', 'memory_index_status'])
  assert.ok([...tools.keys()].every(name => !/write|remember|forget|save/i.test(name)))
  // The effect cleanup unregisters what it registered.
  for (const dispose of effects) dispose()
  assert.equal(sections.length, 0)
  assert.equal(tools.size, 0)
})

test('the source contains no write-capable fs calls', () => {
  const source = fs.readFileSync(path.join(here, '..', 'index.js'), 'utf8')
  for (const forbidden of ['writeFileSync', 'appendFileSync', 'mkdirSync', 'unlinkSync', 'renameSync', 'copyFileSync', 'rmSync', 'createWriteStream']) {
    assert.ok(!source.includes(forbidden), `unexpected write API: ${forbidden}`)
  }
})
