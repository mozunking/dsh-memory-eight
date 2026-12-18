/**
 * dsh-memory-eight · 三层八库记忆（DSH Host 插件）
 *
 * 把「三层八库」式记忆体系接进 DSH：
 *   1) 把记忆根里的 常驻层（记忆库/MEMORY.md）注入系统提示；
 *   2) 注册 memory_overview / memory_search / memory_read 三个只读工具；
 *   3) 注册 /memory 斜杠命令。
 *
 * 只读：不写记忆根、不联网、不读记忆根之外的任何目录。数据根默认 $DSH_HOME/memory，可在插件 config 里改。
 * 零第三方依赖，只用 node: 内置模块。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  dshHome, defaultRoot, resolveRoot, loadManifest, allCollections, selectCollections,
  collectTextFiles, searchMemory, readMemoryFile, overviewModel, humanBytes, isTextPath,
} from './lib/store.js'

export const name = 'memory-eight'
// 两个服务在桌面版都常驻；缺任意一个时 Cordis 会让插件等待依赖，不会让 apply 抛错。
export const inject = ['tools', 'systemPrompt']

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CONTENT_OUTPUT = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: String(value) }],
}

function logLine(ctx, level, text) {
  try {
    if (ctx.logger && typeof ctx.logger[level] === 'function') ctx.logger[level](text)
    else if (level === 'error') console.error(text)
  } catch {}
}

function notInitializedText(root, reason) {
  return [
    `三层八库记忆根尚未初始化：${root}`,
    reason ? `原因：${reason}` : '',
    '初始化：在插件目录下运行  node scripts/init.mjs  （创建八库骨架与记忆根 manifest.json）',
    '或在插件配置里把 root 指向一个已有 manifest.json 的记忆根。',
  ].filter(Boolean).join('\n')
}

function loadOrThrow(root) {
  const loaded = loadManifest(root)
  if (!loaded.ok) throw new Error(notInitializedText(root, loaded.message))
  return loaded.manifest
}

function formatOverview(root, manifest, library, limit) {
  const model = overviewModel(root, manifest)
  const lines = []
  if (library !== undefined && String(library).trim() !== '') {
    const cols = selectCollections(manifest, library)
    const cap = Math.max(1, Math.min(500, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 100))
    for (const c of cols) {
      lines.push(`${c.name}（${c.id}）· ${c.isLibrary ? '八库' : '支撑'} · 入口：${c.entry || (c.paths || []).join(', ')}`)
      if (c.description) lines.push(c.description)
      const files = collectTextFiles(root, c.paths || [])
      if (files.length === 0) lines.push('  (没有文本文件)')
      for (const f of files.slice(0, cap)) lines.push(`  ${f.rel}  (${humanBytes(f.size)})`)
      if (files.length > cap) lines.push(`  … 还有 ${files.length - cap} 个文本文件未列出（提高 limit 或改用 memory_search）`)
    }
    return lines.join('\n')
  }
  lines.push(`三层八库 · DSH 记忆根：${model.root}`)
  lines.push(`manifest：${model.schema || '(未标)'} · 生成于 ${model.generatedAt || '(未标)'}`)
  lines.push('')
  lines.push('八库：')
  for (const l of model.libraries) {
    lines.push(`  ${l.name}（${l.id}）· ${l.files ?? '?'} 个文件 · ${humanBytes(l.bytes)} · 入口 ${l.entry || '—'}`)
    if (l.description) lines.push(`      ${l.description}`)
  }
  lines.push('')
  lines.push('支撑目录：' + model.support.map((s) => `${s.name}（${s.id}，${s.files ?? '?'} 文件）`).join('、'))
  lines.push('')
  lines.push('用法：memory_overview(library?) 看某库文件清单；memory_search(query, library?, limit?) 全文检索；memory_read(path, offset?, limit?) 读文件。')
  return lines.join('\n')
}

function formatSearch(result, query, library) {
  const lines = []
  lines.push(`memory_search「${query}」· ${library || 'all'} · ${result.hits.length} 条${result.truncated ? '（已截断）' : ''} · 扫描 ${result.scannedFiles} 文件 / ${humanBytes(result.scannedBytes)}`)
  if (result.hits.length === 0) {
    lines.push('没有命中。可换同义词、减少词数，或不限 library。')
    return lines.join('\n')
  }
  for (const hit of result.hits) lines.push(`${hit.rel}:${hit.line}\n    ${hit.snippet}`)
  if (result.truncated) lines.push('（还有更多命中未列出：缩小 query / library，或提高 limit）')
  return lines.join('\n')
}

function formatRead(r) {
  return [`文件：${r.rel} · 第 ${r.start}–${r.end} 行 / 共 ${r.totalLines} 行 · ${humanBytes(r.bytes)}`, r.text].join('\n')
}

function makeTools(root, ctx) {
  return [
    {
      name: 'memory_overview',
      description: '查看「三层八库」记忆体系的八库地图：每库做什么、入口在哪、多少文件、体积多少。传 library 可列该库的文本文件清单。第一次用记忆系统先调它。',
      parameters: {
        type: 'object',
        properties: {
          library: { type: 'string', description: '可选。库 id（如 knowledge）或中文名（如 知识库）；省略返回八库地图。' },
          limit: { type: 'number', description: '列某库文件清单时最多返回多少条，默认 100，最大 500。' },
        },
        additionalProperties: false,
      },
      output: CONTENT_OUTPUT,
      isConcurrencySafe: () => true,
      async execute(args) {
        const a = args && typeof args === 'object' ? args : {}
        const loaded = loadManifest(root)
        if (!loaded.ok) return notInitializedText(root, loaded.message)
        return formatOverview(root, loaded.manifest, a.library, a.limit)
      },
    },
    {
      name: 'memory_search',
      description: '在「三层八库」记忆根内全文检索（大小写不敏感；空格分隔的多个词需在同一行全部命中，AND）。返回 相对路径:行号 + 行内片段。可先 memory_overview 看八库地图。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '要搜的词；空格分隔多个词（同一行须全部命中）。' },
          library: { type: 'string', description: '可选。限定一个库：id 或中文名（如 knowledge / 知识库），默认全库。' },
          limit: { type: 'number', description: '最多返回条数，默认 20，最大 50。' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      output: CONTENT_OUTPUT,
      isConcurrencySafe: () => true,
      async execute(args) {
        const a = args && typeof args === 'object' ? args : {}
        const manifest = loadOrThrow(root)
        const result = searchMemory(root, manifest, { query: a.query, library: a.library, limit: a.limit })
        return formatSearch(result, String(a.query ?? ''), a.library)
      },
    },
    {
      name: 'memory_read',
      description: '读「三层八库」记忆根内的一个文件。path 相对记忆根（如 经验库/写编程经验.md），返回带行号的文本；大文件用 offset / limit 分段读。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对记忆根的路径，如 经验库/写编程经验.md；也接受落在记忆根内的绝对路径。' },
          offset: { type: 'number', description: '起始行号（1-based），默认 1。' },
          limit: { type: 'number', description: '最多读多少行，默认 200，最大 1000。' },
        },
        required: ['path'],
        additionalProperties: false,
      },
      output: CONTENT_OUTPUT,
      isConcurrencySafe: () => true,
      async execute(args) {
        const a = args && typeof args === 'object' ? args : {}
        const r = readMemoryFile(root, a.path, { offset: a.offset, limit: a.limit })
        return formatRead(r)
      },
    },
  ]
}

function buildResident(root, config) {
  const memFile = path.join(root, '记忆库', 'MEMORY.md')
  let text
  try { text = fs.readFileSync(memFile, 'utf8') } catch { return '' }
  if (text.trim() === '') return ''
  const extra = Array.isArray(config.residentFiles) ? config.residentFiles : []
  const parts = [text.trim()]
  for (const rel of extra) {
    try {
      const body = fs.readFileSync(path.resolve(root, String(rel)), 'utf8').trim()
      if (body) parts.push(body)
    } catch {}
  }
  parts.push('', `<!-- 三层八库记忆（DSH 插件 dsh-memory-eight）· 记忆根 ${root} -->`)
  parts.push('本机「三层八库」记忆已接入 DSH：看地图用 memory_overview，检索用 memory_search，读整份文件用 memory_read（path 相对记忆根）。')
  return parts.join('\n\n')
}

function commandHelp(root) {
  return [
    '三层八库记忆（dsh-memory-eight）',
    `记忆根：${root}`,
    '/memory status            — 八库地图',
    '/memory search <词>       — 全库全文检索（取前 10 条）',
    '/memory read <相对路径>   — 读一个文件的前 80 行',
    '/memory help              — 本帮助',
  ].join('\n')
}

function handleCommand(root, rawInput) {
  const trimmed = String(rawInput ?? '').trim()
  const [head, ...rest] = trimmed === '' ? ['status'] : trimmed.split(/\s+/)
  const sub = head.toLowerCase()
  const tail = rest.join(' ').trim()
  try {
    if (sub === 'help' || sub === '?' || sub === '-h' || sub === '--help') return { kind: 'success', text: commandHelp(root) }
    if (sub === 'status' || sub === 'overview' || sub === 'info') {
      const loaded = loadManifest(root)
      if (!loaded.ok) return { kind: 'error', text: notInitializedText(root, loaded.message) }
      return { kind: 'success', text: formatOverview(root, loaded.manifest) }
    }
    if (sub === 'search' || sub === 's') {
      if (tail === '') return { kind: 'error', text: '用法：/memory search <词>' }
      const manifest = loadOrThrow(root)
      const result = searchMemory(root, manifest, { query: tail, limit: 10 })
      return { kind: 'success', text: formatSearch(result, tail) }
    }
    if (sub === 'read' || sub === 'r') {
      if (tail === '') return { kind: 'error', text: '用法：/memory read <相对记忆根的路径>' }
      const r = readMemoryFile(root, tail, { offset: 1, limit: 80 })
      return { kind: 'success', text: formatRead(r) }
    }
    return { kind: 'error', text: `不认识的子命令「${sub}」。\n` + commandHelp(root) }
  } catch (error) {
    return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
  }
}

export function apply(ctx, config = {}) {
  const cfg = config && typeof config === 'object' ? config : {}
  const root = resolveRoot(cfg.root)

  // 1) 常驻层：每个会话的 system prompt 附带 记忆库/MEMORY.md（缺文件时不注入空段）
  try {
    ctx.systemPrompt.section({
      name: 'memory-eight:resident',
      order: 420,
      interpolate: false,
      text: () => buildResident(root, cfg),
      replacement: '三层八库·常驻层（记忆库/MEMORY.md）已更新。',
      retirement: '三层八库·常驻层不再注入；memory_* 工具仍可用。',
    })
  } catch (error) { logLine(ctx, 'error', `memory-eight: 注入常驻层失败：${error instanceof Error ? error.message : String(error)}`) }

  // 2) 三个只读工具
  for (const tool of makeTools(root, ctx)) {
    try { ctx.tools.register(tool) } catch (error) { logLine(ctx, 'error', `memory-eight: 注册 ${tool.name} 失败：${error instanceof Error ? error.message : String(error)}`) }
  }

  // 3) /memory 斜杠命令（commands 服务可选）
  try {
    ctx.inject(['commands'], (sub) => {
      try {
        sub.commands.register({
          definitionId: 'dsh-memory-eight',
          name: 'memory',
          description: '三层八库记忆：status / search <词> / read <路径>',
          input: { hint: '[status|search <词>|read <路径>]' },
          handler: (invocation) => handleCommand(root, invocation && invocation.rawInput !== undefined ? invocation.rawInput : ''),
        })
      } catch (error) { logLine(ctx, 'error', `memory-eight: 注册 /memory 失败：${error instanceof Error ? error.message : String(error)}`) }
    })
  } catch (error) { logLine(ctx, 'error', `memory-eight: 等待 commands 服务失败：${error instanceof Error ? error.message : String(error)}`) }

  logLine(ctx, 'info', `memory-eight: ready (root=${root}, dshHome=${dshHome()})`)
}
