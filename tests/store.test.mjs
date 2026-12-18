import test from 'node:test'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadManifest, selectCollections, collectTextFiles, searchMemory, readMemoryFile, resolveRoot } from '../lib/store.js'
import * as plugin from '../index.js'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-eight-test-'))
  fs.mkdirSync(path.join(root, '甲库'), { recursive: true })
  fs.mkdirSync(path.join(root, '乙库'), { recursive: true })
  fs.writeFileSync(path.join(root, '甲库', 'a.md'), '第一行\n三层八库 记忆\n第三行 三层\n第四行 tail\n')
  fs.writeFileSync(path.join(root, '甲库', 'b.txt'), '三层 在这里\n')
  fs.writeFileSync(path.join(root, '乙库', 'c.md'), '乙库 只有 三层\n')
  fs.writeFileSync(path.join(root, '甲库', 'skip.bak-20260101'), '三层八库 备份不该被检索\n')
  const manifest = {
    schema: 'test/manifest', generatedAt: '2026-01-01T00:00:00.000Z', root,
    libraries: [
      { id: 'alpha', name: '甲库', paths: ['甲库'], entry: '甲库/a.md', description: '甲', files: 3, bytes: 10 },
      { id: 'beta', name: '乙库', paths: ['乙库'], entry: '乙库/c.md', description: '乙', files: 1, bytes: 5 },
    ],
    support: [],
  }
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest))
  return root
}

test('loadManifest: ok / missing / invalid', () => {
  const root = fixture()
  assert.equal(loadManifest(root).ok, true)
  assert.equal(loadManifest(path.join(root, 'nope')).code, 'NOT_INITIALIZED')
  const bad = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-eight-bad-'))
  fs.writeFileSync(path.join(bad, 'manifest.json'), '{oops')
  assert.equal(loadManifest(bad).code, 'INVALID_MANIFEST')
})

test('selectCollections: id / 中文名 / all / unknown throws', () => {
  const root = fixture()
  const m = loadManifest(root).manifest
  assert.equal(selectCollections(m, 'all').length, 2)
  assert.equal(selectCollections(m, 'alpha')[0].name, '甲库')
  assert.equal(selectCollections(m, '乙库')[0].id, 'beta')
  assert.throws(() => selectCollections(m, '不存在'), /未找到库/)
})

test('collectTextFiles: skips .bak backups and non-text extensions', () => {
  const root = fixture()
  fs.writeFileSync(path.join(root, '甲库', 'img.png'), 'x')
  const files = collectTextFiles(root, ['甲库'])
  assert.deepEqual(files.map((f) => f.rel), ['甲库/a.md', '甲库/b.txt'])
})

test('searchMemory: AND terms, library filter, limit/truncated', () => {
  const root = fixture()
  const m = loadManifest(root).manifest
  const both = searchMemory(root, m, { query: '三层 八库' })
  assert.equal(both.hits.length, 1)
  assert.equal(both.hits[0].rel, '甲库/a.md')
  assert.equal(both.hits[0].line, 2)
  assert.equal(both.truncated, false)
  const onlyThree = searchMemory(root, m, { query: '三层' })
  assert.equal(onlyThree.hits.length, 4)
  const beta = searchMemory(root, m, { query: '三层', library: '乙库' })
  assert.equal(beta.hits.length, 1)
  assert.equal(beta.hits[0].rel, '乙库/c.md')
  const capped = searchMemory(root, m, { query: '三层', limit: 1 })
  assert.equal(capped.hits.length, 1)
  assert.equal(capped.truncated, true)
  assert.throws(() => searchMemory(root, m, { query: '   ' }), /query 不能为空/)
})

test('readMemoryFile: offset/limit, line numbers, escape rejected', () => {
  const root = fixture()
  const r = readMemoryFile(root, '甲库/a.md', { offset: 2, limit: 1 })
  assert.equal(r.totalLines, 4)
  assert.equal(r.start, 2)
  assert.equal(r.end, 2)
  assert.match(r.text, /2│ 三层八库 记忆/)
  assert.throws(() => readMemoryFile(root, '../etc/passwd'), /越出记忆根/)
  assert.throws(() => readMemoryFile(root, '甲库'), /这是目录/)
  assert.throws(() => readMemoryFile(root, 'missing.md'), /文件不存在/)
})

test('apply: registers 3 read-only tools, resident section, /memory command', async () => {
  const root = fixture()
  fs.mkdirSync(path.join(root, '记忆库'), { recursive: true })
  fs.writeFileSync(path.join(root, '记忆库', 'MEMORY.md'), '常驻层内容 {{not-a-variable}}\n')
  const tools = {}
  let section; let command
  const ctx = {
    logger: { info() {}, error() {} },
    systemPrompt: { section(s) { section = s; return () => {} } },
    tools: { register(t) { tools[t.name] = t; return () => {} } },
    inject(deps, cb) { cb({ commands: { register(c) { command = c } } }) },
  }
  plugin.apply(ctx, { root })
  assert.deepEqual(Object.keys(tools).sort(), ['memory_overview', 'memory_read', 'memory_search'])
  assert.equal(section.name, 'memory-eight:resident')
  assert.equal(section.interpolate, false)
  assert.match(section.text({}), /常驻层内容/)
  assert.ok(section.text({}).includes(root))
  assert.equal(command.name, 'memory')
  const overview = await tools.memory_overview.execute({}, { signal: new AbortController().signal })
  assert.match(overview, /三层八库 · DSH 记忆根/)
  assert.match(overview, /甲库（alpha）/)
  const hit = await tools.memory_search.execute({ query: '三层 八库' }, { signal: new AbortController().signal })
  assert.match(hit, /甲库\/a.md:2/)
  const rd = await tools.memory_read.execute({ path: '甲库/a.md', limit: 1 }, { signal: new AbortController().signal })
  assert.match(rd, /第 1–1 行/)
  assert.equal(command.handler({ rawInput: 'status' }).kind, 'success')
  assert.equal(command.handler({ rawInput: 'search 三层' }).kind, 'success')
  assert.equal(command.handler({ rawInput: 'nonsense' }).kind, 'error')
  assert.equal(typeof tools.memory_overview.output.render, 'function')
  const rendered = tools.memory_overview.output.render({}, overview)
  assert.deepEqual(rendered, [{ type: 'text', text: overview }])
})

test('uninitialized root: tools return init hint instead of throwing', async () => {
  const tools = {}; let section
  const ctx = {
    logger: { info() {}, error() {} },
    systemPrompt: { section(s) { section = s; return () => {} } },
    tools: { register(t) { tools[t.name] = t; return () => {} } },
    inject(deps, cb) { cb({ commands: { register() {} } }) },
  }
  plugin.apply(ctx, { root: path.join(os.tmpdir(), 'memory-eight-does-not-exist-xyz') })
  const out = await tools.memory_overview.execute({}, { signal: new AbortController().signal })
  assert.match(out, /尚未初始化/)
  assert.match(out, /init\.mjs/)
  assert.equal(section.text({}), '')
})

test('resolveRoot: env default and ~ expansion', () => {
  const before = process.env.DSH_HOME
  try {
    process.env.DSH_HOME = '/tmp/dsh-test-home'
    assert.equal(resolveRoot(''), '/tmp/dsh-test-home/memory')
  } finally {
    if (before === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = before
  }
  assert.equal(resolveRoot('~/x'), path.join(os.homedir(), 'x'))
})
test('scripts/init.mjs: creates an eight-library root the tools can read', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-eight-init-'))
  const script = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'scripts', 'init.mjs')
  const run = (extra) => spawnSync(process.execPath, [script, '--root=' + root, ...extra], { encoding: 'utf8' })
  const first = run([])
  assert.equal(first.status, 0, first.stderr)
  assert.equal(loadManifest(root).ok, true)
  const manifest = loadManifest(root).manifest
  assert.equal(manifest.libraries.length, 8)
  assert.ok(manifest.libraries.every((lib) => lib.files >= 1), 'every library has an entry document')
  assert.ok(fs.existsSync(path.join(root, '记忆库', 'MEMORY.md')))
  const second = run([])
  assert.equal(second.status, 0, second.stderr)
  const reused = JSON.parse(second.stdout.slice(0, second.stdout.lastIndexOf('}') + 1))
  assert.deepEqual(reused.created, [], 'second run must not rewrite anything')
  assert.ok(reused.skipped.includes('manifest.json'))
})
