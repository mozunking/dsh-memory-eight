/**
 * dsh-memory-eight · 记忆根读取与检索（纯 node: 内置模块，无第三方依赖）
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

export const MANIFEST_NAME = 'manifest.json'

const TEXT_EXTENSIONS = new Set([
  '.md', '.mdx', '.markdown', '.txt', '.text', '.rst',
  '.json', '.jsonl', '.jsonc', '.csv', '.tsv',
  '.py', '.sh', '.bash', '.zsh', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.html', '.htm', '.css', '.xml', '.sql', '.vue',
])

const SKIP_DIR_NAMES = new Set(['.git', 'node_modules', '.DS_Store', '__pycache__', '.venv'])

export function dshHome() {
  const fromEnv = process.env.DSH_HOME
  return fromEnv !== undefined && fromEnv.trim() !== '' ? fromEnv : path.join(os.homedir(), '.dsh')
}

export function defaultRoot() {
  return path.join(dshHome(), 'memory')
}

export function resolveRoot(raw) {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (value === '') return defaultRoot()
  if (value === '~') return os.homedir()
  if (value.startsWith('~/')) return path.resolve(path.join(os.homedir(), value.slice(2)))
  return path.resolve(value)
}

export function isSkippableName(name) {
  return name.includes('.bak') || name.endsWith('~') || name.startsWith('.DS_Store')
}

export function isTextPath(relOrAbs) {
  return TEXT_EXTENSIONS.has(path.extname(relOrAbs).toLowerCase())
}

/** 读 manifest；不抛错，而是返回带 code 的结果。 */
export function loadManifest(root) {
  const file = path.join(root, MANIFEST_NAME)
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return { ok: false, code: 'NOT_INITIALIZED', message: `记忆根里没有 manifest.json：${file}` }
    }
    return { ok: false, code: 'READ_FAILED', message: `读 manifest.json 失败：${error instanceof Error ? error.message : String(error)}` }
  }
  let parsed
  try { parsed = JSON.parse(raw) } catch (error) {
    return { ok: false, code: 'INVALID_MANIFEST', message: `manifest.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}` }
  }
  if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.libraries)) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'manifest.json 缺少 libraries 数组' }
  }
  return { ok: true, manifest: parsed }
}

export function allCollections(manifest) {
  const libraries = Array.isArray(manifest.libraries) ? manifest.libraries : []
  const support = Array.isArray(manifest.support) ? manifest.support : []
  return [...libraries.map((x) => ({ ...x, isLibrary: true })), ...support.map((x) => ({ ...x, isLibrary: false }))]
}

/** 按 id / 中文名 / 目录名 找一个 collection；'all' 表示全部。 */
export function selectCollections(manifest, selector) {
  const all = allCollections(manifest)
  const raw = typeof selector === 'string' ? selector.trim() : ''
  if (raw === '' || raw === 'all' || raw === '全部' || raw === '八库') return all
  const lower = raw.toLowerCase()
  const hit = all.find((c) => String(c.id).toLowerCase() === lower || c.name === raw || (Array.isArray(c.paths) && c.paths.includes(raw)))
  if (!hit) throw new Error(`未找到库「${raw}」。可用：` + all.map((c) => `${c.name}=${c.id}`).join('，'))
  return [hit]
}

/** 递归列出 root 下文本文件：返回 [{rel, abs, size}]，rel 用 / 分隔。 */
export function collectTextFiles(root, paths, opts = {}) {
  const out = []
  const maxFileBytes = opts.maxFileBytes === undefined ? 16 * 1024 * 1024 : opts.maxFileBytes
  const seen = new Set()
  function addFile(abs, stat) {
    const rel = path.relative(root, abs).split(path.sep).join('/')
    if (seen.has(rel)) return
    seen.add(rel)
    out.push({ rel, abs, size: stat.size })
  }
  function walk(abs) {
    let ents
    try { ents = fs.readdirSync(abs, { withFileTypes: true }) } catch { return }
    for (const ent of ents) {
      if (SKIP_DIR_NAMES.has(ent.name) || isSkippableName(ent.name)) continue
      const child = path.join(abs, ent.name)
      if (ent.isDirectory()) walk(child)
      else if (ent.isFile() && isTextPath(ent.name)) {
        let st
        try { st = fs.statSync(child) } catch { continue }
        if (st.size > maxFileBytes) continue
        addFile(child, st)
      }
    }
  }
  for (const rel of paths || []) {
    const abs = path.resolve(root, rel)
    let st
    try { st = fs.statSync(abs) } catch { continue }
    if (st.isDirectory()) walk(abs)
    else if (st.isFile()) addFile(abs, st)
  }
  out.sort((a, b) => a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0)
  return out
}

function clampInt(value, lo, hi, fallback) {
  const n = typeof value === 'number' ? Math.floor(value) : Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(n)) return fallback
  return Math.max(lo, Math.min(hi, n))
}

function makeSnippet(line, terms, budget = 180) {
  const trimmed = line.trim()
  if (trimmed.length <= budget * 2) return trimmed
  const lower = trimmed.toLowerCase()
  const first = terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0
  const start = Math.max(0, first - Math.floor(budget / 2))
  const end = Math.min(trimmed.length, start + budget)
  return (start > 0 ? '…' : '') + trimmed.slice(start, end) + (end < trimmed.length ? '…' : '')
}

/**
 * 全文检索：空白分词，全部词都要出现在同一行（AND，大小写不敏感）。
 * 返回 { hits: [{rel,line,snippet}], truncated, scanned }。
 */
export function searchMemory(root, manifest, { query, library = 'all', limit = 20 } = {}) {
  const terms = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) throw new Error('query 不能为空；多个词用空格分隔（AND）')
  if (terms.length > 12) throw new Error('query 词太多（最多 12 个词）')
  const cap = clampInt(limit, 1, 50, 20)
  const collections = selectCollections(manifest, library)
  // 按 manifest 的库顺序（八库在前、支撑在后）收集，命中自然按库优先排序
  const files = []
  const seen = new Set()
  for (const c of collections) {
    for (const p of c.paths || []) {
      for (const f of collectTextFiles(root, [p])) {
        if (seen.has(f.rel)) continue
        seen.add(f.rel)
        files.push(f)
      }
    }
  }
  const hits = []
  let scannedFiles = 0
  let scannedBytes = 0
  let truncated = false
  outer: for (const f of files) {
    let text
    try { text = fs.readFileSync(f.abs, 'utf8') } catch { continue }
    scannedFiles++
    scannedBytes += text.length
    const lines = text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const low = lines[i].toLowerCase()
      if (!terms.every((t) => low.includes(t))) continue
      if (hits.length >= cap) { truncated = true; break outer }
      hits.push({ rel: f.rel, line: i + 1, snippet: makeSnippet(lines[i], terms) })
    }
  }
  return { hits, truncated, scannedFiles, scannedBytes, collections: collections.map((c) => ({ id: c.id, name: c.name })) }
}

export function readMemoryFile(root, relPath, { offset = 1, limit = 200 } = {}) {
  const raw = String(relPath ?? '').trim()
  if (raw === '') throw new Error('path 不能为空：给一个相对记忆根的路径，如 经验库/notes.md')
  const normalized = raw.replace(/\\/g, '/')
  const candidate = path.resolve(root, normalized.startsWith('/') ? normalized : normalized)
  const rel = path.relative(root, candidate)
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`路径越出记忆根：${raw}`)
  let st
  try { st = fs.statSync(candidate) } catch { throw new Error(`文件不存在：${rel.split(path.sep).join('/')}`) }
  if (st.isDirectory()) throw new Error(`这是目录，请给具体文件：${rel.split(path.sep).join('/')}`)
  if (st.size > 32 * 1024 * 1024) throw new Error('文件太大（>32MB），拒绝一次读入')
  let text
  try { text = fs.readFileSync(candidate, 'utf8') } catch (error) { throw new Error(`读文件失败：${error instanceof Error ? error.message : String(error)}`) }
  const lines = text.split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  const total = lines.length
  const start = clampInt(offset, 1, Math.max(1, total), 1)
  const count = clampInt(limit, 1, 1000, 200)
  const end = Math.min(total, start + count - 1)
  const selected = lines.slice(start - 1, end)
  const body = selected.map((line, i) => `${String(start + i).padStart(5, ' ')}│ ${line}`).join('\n')
  return { rel: rel.split(path.sep).join('/'), totalLines: total, start, end, text: body, bytes: st.size }
}

/** 给 memory_overview 用的摘要对象（纯函数，便于测试）。 */
export function overviewModel(root, manifest) {
  return {
    root,
    generatedAt: manifest.generatedAt || '',
    schema: manifest.schema || '',
    libraries: (manifest.libraries || []).map((c) => ({ id: c.id, name: c.name, entry: c.entry || '', description: c.description || '', files: c.files ?? null, bytes: c.bytes ?? null })),
    support: (manifest.support || []).map((c) => ({ id: c.id, name: c.name, paths: c.paths || [], files: c.files ?? null, bytes: c.bytes ?? null })),
  }
}

export function humanBytes(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '?'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}
