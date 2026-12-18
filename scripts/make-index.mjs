#!/usr/bin/env node
/**
 * 生成 DSH 插件市场索引 index.json（Format 1），并按市场索引规则自检。
 *
 * 用法：
 *   node scripts/make-index.mjs --commit=<40位sha> [--url=https://github.com/<owner>/<repo>] [选项]
 * 选项：--out=index.json  --icon=inline|url  --timestamp=<unix秒>  --dry-run  --selftest
 *
 * 只用 node 内置模块；校验规则对齐 @deepseek-ai/dsh-plugin-market-index 的 parseMarketIndex。
 */
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = path.resolve(HERE, '..')
const LANGUAGE_ID = /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]\/)?[a-z0-9][a-z0-9._~-]*$/
const NUMERIC = '(?:0|[1-9]\\d*)'
const PRERELEASE_PART = '(?:' + NUMERIC + '|\\d*[a-zA-Z-][0-9a-zA-Z-]*)'
const SEMVER = new RegExp('^' + NUMERIC + '\\.' + NUMERIC + '\\.' + NUMERIC + '(?:-' + PRERELEASE_PART + '(?:\\.' + PRERELEASE_PART + ')*)?(?:\\+[0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*)?$')
const COMMIT = /^[0-9a-f]{40}$/
const PATH_SEGMENT = /^[A-Za-z0-9._@+-]+$/
const DATA_ICON = /^data:(?:image\/svg\+xml|image\/png|image\/jpeg|image\/webp);base64,([A-Za-z0-9+/]*={0,2})$/
const MAX_INLINE_ICON_BYTES = 32 * 1024
const MAX_PUBLISH_TIMESTAMP = 1e11

class IndexError extends Error {}
function bad(at, reason) { throw new IndexError(at + ' ' + reason) }
function isObj(v) { return typeof v === 'object' && v !== null && !Array.isArray(v) }
function nonEmptyString(v, at) { if (typeof v !== 'string' || v.trim() === '') bad(at, 'must be a non-empty string'); return v }

function checkLocalized(value, at) {
  if (typeof value === 'string') return nonEmptyString(value, at)
  if (!isObj(value)) bad(at, 'must be a string or an object keyed by language')
  for (const [lang, text] of Object.entries(value)) {
    if (!LANGUAGE_ID.test(lang)) bad(at + '.' + lang, 'language id must be lowercase')
    nonEmptyString(text, at + '.' + lang)
  }
  if (!Object.hasOwn(value, 'en')) bad(at, 'must contain en')
  return value
}

function checkPackagePath(value, at) {
  const text = nonEmptyString(value, at)
  for (const seg of text.split('/')) if (seg === '.' || seg === '..' || !PATH_SEGMENT.test(seg)) bad(at, 'segments must be letters/digits/._@+- without . or ..')
  return text
}

function checkHttpUrl(value, at) {
  const text = nonEmptyString(value, at)
  let url
  try { url = new URL(text) } catch { bad(at, 'must be an absolute URL') }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') bad(at, 'must use https: or http:')
  if (url.username !== '' || url.password !== '') bad(at, 'must not contain credentials')
  if (text.includes('?') || text.includes('#')) bad(at, 'must not contain a query or fragment')
  return url
}

function checkGitUrl(value, at) {
  const text = nonEmptyString(value, at)
  let url
  try { url = new URL(text) } catch { bad(at, 'must be an absolute URL') }
  if (url.protocol !== 'https:') bad(at, 'must use https:')
  if (url.username !== '' || url.password !== '') bad(at, 'must not contain credentials')
  if (text.includes('?') || text.includes('#')) bad(at, 'must not contain a query or fragment')
  if (url.href !== text) bad(at, 'must be a canonical URL')
  if (!/^(?:\/[^/]+){2,}$/.test(url.pathname)) bad(at, 'must name a repository with at least two path segments')
  if (/\.(?:tgz|tar\.gz)$/i.test(url.pathname)) bad(at, 'must name a repository, not a tarball')
  return url
}

function semverParts(v) {
  const [main, pre = ''] = v.split('-', 2)
  const nums = main.split('.').map(Number)
  const buildless = v.split('+')[0]
  return { nums, pre: buildless.includes('-') ? buildless.slice(buildless.indexOf('-') + 1).split('.') : [], buildless }
}
/** 返回 >0 表示 a 优先级别更高；只用于校验 versions 是否降序。 */
function rcompare(a, b) {
  const pa = semverParts(a), pb = semverParts(b)
  for (let i = 0; i < 3; i++) { if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] - pb.nums[i] }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0
  if (pa.pre.length === 0) return 1
  if (pb.pre.length === 0) return -1
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i], y = pb.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y)
    if (nx && ny) { const d = Number(x) - Number(y); if (d !== 0) return d } else if (nx) return -1
    else if (ny) return 1
    else if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

function checkDeclarations(value, at, meta) {
  const out = {}
  if (value === undefined) return out
  if (!isObj(value)) bad(at, 'must be an object keyed by id')
  for (const [id, member] of Object.entries(value)) {
    if (id === '') bad(at, 'must not declare an empty id')
    if (!isObj(member)) bad(at + '.' + id, 'must be an object')
    checkLocalized(member.title, at + '.' + id + '.title')
    if (meta === 'sortKey' && member.order !== 'asc' && member.order !== 'desc') bad(at + '.' + id + '.order', 'must be asc or desc')
    out[id] = member
  }
  return out
}

function checkSource(value, at) {
  if (!isObj(value)) bad(at, 'must be an object')
  if (value.type === 'npm') return { type: 'npm' }
  if (value.type !== 'git') bad(at + '.type', 'must be npm or git')
  nonEmptyString(value.commit, at + '.commit')
  if (!COMMIT.test(value.commit)) bad(at + '.commit', 'must be a lowercase 40-hex commit SHA')
  checkGitUrl(value.url, at + '.url')
  if (value.path !== undefined) checkPackagePath(value.path, at + '.path')
  return value
}

function checkVersion(value, at) {
  if (!isObj(value)) bad(at, 'must be an object')
  nonEmptyString(value.version, at + '.version')
  if (!SEMVER.test(value.version)) bad(at + '.version', 'must be an exact SemVer version')
  const t = value.publishTimestamp
  if (typeof t !== 'number' || !Number.isInteger(t) || t < 0 || t >= MAX_PUBLISH_TIMESTAMP) bad(at + '.publishTimestamp', 'must be an integer Unix second in [0, 1e11)')
  checkSource(value.source, at + '.source')
  if (value.engines !== undefined) {
    if (!isObj(value.engines)) bad(at + '.engines', 'must be an object')
    if (value.engines.dsh !== undefined) {
      const range = nonEmptyString(value.engines.dsh, at + '.engines.dsh')
      if (range.startsWith('workspace:')) bad(at + '.engines.dsh', 'must not be a workspace: range')
    }
  }
  return value
}

function checkIcon(value, at, indexUrl) {
  const text = nonEmptyString(value, at)
  if (text.startsWith('data:')) {
    const m = DATA_ICON.exec(text)
    if (!m || m[1] === '') bad(at, 'must be a base64 SVG/PNG/JPEG/WebP data URL')
    const bytes = m[1].length / 4 * 3 - (m[1].endsWith('==') ? 2 : m[1].endsWith('=') ? 1 : 0)
    if (bytes > MAX_INLINE_ICON_BYTES) bad(at, 'inline icon exceeds 32 KiB decoded')
    return text
  }
  let url
  try { url = new URL(text, indexUrl) } catch { bad(at, 'must be a URL reference') }
  if (indexUrl.protocol.startsWith('git+') && !text.startsWith('https://')) bad(at, 'git indexes require an absolute https or inline icon URL')
  if (url.protocol !== 'https:') bad(at, 'icon must resolve to https')
  return url.href
}

function checkPlugin(value, at, meta, indexUrl) {
  if (!isObj(value)) bad(at, 'must be an object')
  const name = nonEmptyString(value.name, at + '.name')
  if (name.length > 214 || !PACKAGE_NAME.test(name)) bad(at + '.name', 'must be a valid npm package name')
  if (value.title !== undefined) checkLocalized(value.title, at + '.title')
  if (value.description !== undefined) checkLocalized(value.description, at + '.description')
  if (value.icon !== undefined) checkIcon(value.icon, at + '.icon', indexUrl)
  if (value.homepage !== undefined) checkHttpUrl(value.homepage, at + '.homepage')
  if (value.repository !== undefined) {
    if (!isObj(value.repository)) bad(at + '.repository', 'must be an object')
    checkHttpUrl(value.repository.url, at + '.repository.url')
    if (value.repository.directory !== undefined) checkPackagePath(value.repository.directory, at + '.repository.directory')
  }
  if (value.metadata !== undefined) {
    const m = value.metadata
    if (!isObj(m)) bad(at + '.metadata', 'must be an object')
    if (m.category !== undefined && m.category !== null && !Object.hasOwn(meta.categories, m.category)) bad(at + '.metadata.category', 'references undeclared category ' + JSON.stringify(m.category))
    if (m.keywords !== undefined && (!Array.isArray(m.keywords) || m.keywords.some((k) => typeof k !== 'string'))) bad(at + '.keywords', 'keywords must be an array of strings')
    if (Array.isArray(m.keywords) && new Set(m.keywords).size !== m.keywords.length) bad(at + '.metadata.keywords', 'must not repeat a keyword')
    if (m.labels !== undefined) {
      if (!Array.isArray(m.labels)) bad(at + '.metadata.labels', 'must be an array')
      for (const label of m.labels) if (!Object.hasOwn(meta.labels, label)) bad(at + '.metadata.labels', 'references undeclared label ' + JSON.stringify(label))
      if (new Set(m.labels).size !== m.labels.length) bad(at + '.metadata.labels', 'must not repeat a label')
    }
    if (m.sortKeys !== undefined) {
      if (!isObj(m.sortKeys)) bad(at + '.metadata.sortKeys', 'must be an object')
      for (const [id, v] of Object.entries(m.sortKeys)) {
        if (!Object.hasOwn(meta.sortKeys, id)) bad(at + '.metadata.sortKeys.' + id, 'references undeclared sort key')
        if (v !== null && (typeof v !== 'number' || !Number.isFinite(v))) bad(at + '.metadata.sortKeys.' + id, 'must be a finite number or null')
      }
    }
  }
  if (!Array.isArray(value.versions) || value.versions.length === 0) bad(at + '.versions', 'must be a non-empty array')
  const seen = new Set()
  for (let i = 0; i < value.versions.length; i++) {
    const v = checkVersion(value.versions[i], at + '.versions[' + i + ']')
    if (seen.has(v.version)) bad(at + '.versions[' + i + '].version', 'duplicates ' + v.version)
    seen.add(v.version)
    if (i > 0 && rcompare(value.versions[i - 1].version, v.version) <= 0) bad(at + '.versions', 'must be ordered from highest to lowest precedence')
  }
  return name
}

export function validateIndex(doc, indexUrl) {
  const base = new URL(indexUrl)
  if (!isObj(doc)) bad('$', 'must be an object')
  if (doc.format !== 1) bad('$.format', 'must be 1')
  const meta = {
    categories: checkDeclarations(doc.metadata && doc.metadata.categories, '$.metadata.categories'),
    labels: checkDeclarations(doc.metadata && doc.metadata.labels, '$.metadata.labels'),
    sortKeys: checkDeclarations(doc.metadata && doc.metadata.sortKeys, '$.metadata.sortKeys', 'sortKey'),
  }
  checkLocalized(doc.title, '$.title')
  if (doc.description !== undefined) checkLocalized(doc.description, '$.description')
  if (!Array.isArray(doc.plugins) || doc.plugins.length === 0) bad('$.plugins', 'must be a non-empty array')
  const names = new Set()
  for (let i = 0; i < doc.plugins.length; i++) {
    const n = checkPlugin(doc.plugins[i], '$.plugins[' + i + ']', meta, base)
    if (names.has(n)) bad('$.plugins[' + i + '].name', 'duplicates ' + n)
    names.add(n)
  }
  return doc
}

function argOf(name, def) {
  const hit = process.argv.slice(2).find((a) => a === '--' + name || a.startsWith('--' + name + '='))
  if (hit === undefined) return def
  return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : def
}
function hasFlag(name) { return process.argv.slice(2).includes('--' + name) }

function canonicalRepoUrl(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return null
  let text = raw.trim()
  if (text.startsWith('git+')) text = text.slice(4)
  if (text.startsWith('ssh://git@')) text = 'https://' + text.slice(10)
  else if (text.startsWith('git@') && text.includes(':')) text = 'https://' + text.replace('git@', '').replace(':', '/')
  if (text.endsWith('.git')) text = text.slice(0, -4)
  if (!text.startsWith('https://')) return null
  return text.replace(/\/+$/, '')
}

function gitHead() {
  try {
    const r = spawnSync('git', ['-C', PKG_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
    const out = (r.stdout || '').trim()
    return r.status === 0 && COMMIT.test(out) ? out : null
  } catch { return null }
}

export function buildIndex(options = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8'))
  const zh = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'locale/zh.json'), 'utf8')).meta
  const en = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'locale/en.json'), 'utf8')).meta
  const repoUrl = options.repoUrl || canonicalRepoUrl(pkg.repository && pkg.repository.url)
  if (!repoUrl) bad('$.plugins[0].versions[0].source.url', 'cannot derive repository url; pass --url=https://github.com/<owner>/<repo>')
  const commit = options.commit || gitHead()
  if (!commit || !COMMIT.test(commit)) bad('commit', 'pass --commit=<40-hex-sha> (the first commit must exist before index.json can point at it)')
  const iconSvg = fs.readFileSync(path.join(PKG_ROOT, 'icon.svg'))
  const icon = options.iconMode === 'url'
    ? 'https://raw.githubusercontent.com/' + repoUrl.slice('https://'.length) + '/' + (options.ref || 'main') + '/icon.svg'
    : 'data:image/svg+xml;base64,' + iconSvg.toString('base64')
  const doc = {
    format: 1,
    title: { en: 'Community plugin index', zh: '社区插件索引' },
    description: { en: 'Bundles published by this repository, installable in DeepSeek Harness.', zh: '本仓库发布的 DSH 插件包，可直接在 DeepSeek Harness 里安装。' },
    metadata: {
      categories: { knowledge: { title: { en: 'Knowledge & memory', zh: '知识与记忆' } } },
      labels: {
        'read-only': { title: { en: 'Read-only at runtime', zh: '运行期只读' } },
        'no-network': { title: { en: 'No network access', zh: '不联网' } },
      },
      sortKeys: { popularity: { title: { en: 'Popularity', zh: '热度' }, order: 'desc' } },
    },
    plugins: [{
      name: pkg.name,
      title: { en: en.title, zh: zh.title },
      description: {
        en: 'Resident three-tier memory for DSH: injects MEMORY.md into the system prompt and adds memory_overview, memory_search, memory_read plus /memory.',
        zh: '给 DSH 加常驻三层记忆：注入 记忆库/MEMORY.md，附 memory_overview / memory_search / memory_read 三个只读工具与 /memory 命令。',
      },
      icon,
      author: typeof pkg.author === 'string' ? pkg.author : (pkg.author && pkg.author.name) || 'mozunking',
      homepage: repoUrl,
      repository: { url: repoUrl },
      metadata: {
        category: 'knowledge',
        keywords: pkg.keywords || [],
        labels: ['read-only', 'no-network'],
        sortKeys: { popularity: 100 },
      },
      versions: [{
        version: pkg.version,
        publishTimestamp: options.timestamp,
        source: { type: 'git', url: repoUrl, commit },
        engines: (pkg.engines && pkg.engines.dsh) ? { dsh: pkg.engines.dsh } : {},
      }],
    }],
  }
  return doc
}

function installSpec(doc) {
  const v = doc.plugins[0].versions[0].source
  const repo = v.url.endsWith('.git') ? v.url : v.url + '.git'
  return 'git+' + repo + '#' + v.commit
}

const MUTATIONS = [
  ['non-1 format', (d) => { d.format = 2 }],
  ['title without en', (d) => { d.title = { zh: 'x' } }],
  ['uppercase language id', (d) => { d.title = { EN: 'x', en: 'x' } }],
  ['bad commit', (d) => { d.plugins[0].versions[0].source.commit = 'deadbeef' }],
  ['tarball source url', (d) => { d.plugins[0].versions[0].source.url = 'https://github.com/a/b.tgz' }],
  ['non-canonical source url', (d) => { d.plugins[0].versions[0].source.url = 'https://github.com/a/b/' }],
  ['undeclared label', (d) => { d.plugins[0].metadata.labels = ['nope'] }],
  ['timestamp as string', (d) => { d.plugins[0].versions[0].publishTimestamp = '1700000000' }],
  ['relative icon on git index', (d) => { d.plugins[0].icon = 'icon.svg' }],
  ['empty versions', (d) => { d.plugins[0].versions = [] }],
  ['duplicate plugin name', (d) => { d.plugins.push(JSON.parse(JSON.stringify(d.plugins[0]))) }],
]

function selftest(doc) {
  const results = []
  for (const [label, mutate] of MUTATIONS) {
    const clone = JSON.parse(JSON.stringify(doc))
    mutate(clone)
    let caught = null
    try { validateIndex(clone, 'git+https://github.com/a/b/index.json') } catch (e) { caught = e.message }
    results.push({ label, pass: caught !== null, error: caught })
  }
  return results
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoUrl = argOf('url', null) ? canonicalRepoUrl(argOf('url', '')) : null
  const options = {
    commit: argOf('commit', null) || gitHead(),
    repoUrl: repoUrl || undefined,
    iconMode: argOf('icon', 'inline'),
    ref: argOf('ref', 'main'),
    timestamp: Number(argOf('timestamp', String(Math.floor(Date.now() / 1000)))),
  }
  if (hasFlag('help')) {
    console.log('用法: node scripts/make-index.mjs [--commit=<40-hex>] [--url=https://github.com/<owner>/<repo>] [--icon=inline|url] [--ref=main] [--timestamp=<unix秒>] [--out=index.json] [--dry-run] [--selftest]')
  } else {
    let doc
    try { doc = buildIndex(options) } catch (e) { console.error('构建失败: ' + e.message); process.exit(1) }
    const indexUrl = 'git+' + (doc.plugins[0].versions[0].source.url) + '/index.json'
    try { validateIndex(doc, indexUrl) } catch (e) { console.error('索引校验失败: ' + e.message); process.exit(1) }
    const results = hasFlag('selftest') ? selftest(doc) : null
    if (results) for (const r of results) console.log((r.pass ? 'ok   ' : 'FAIL ') + r.label + (r.error ? ' -> ' + r.error : ' -> NOT CAUGHT'))
    const outFile = argOf('out', path.join(PKG_ROOT, 'index.json'))
    const text = JSON.stringify(doc, null, 2) + '\n'
    if (!hasFlag('dry-run')) fs.writeFileSync(outFile, text)
    console.log(JSON.stringify({
      ok: results ? results.every((r) => r.pass) : true,
      file: hasFlag('dry-run') ? null : outFile,
      bytes: Buffer.byteLength(text),
      plugins: doc.plugins.length,
      name: doc.plugins[0].name,
      version: doc.plugins[0].versions[0].version,
      commit: doc.plugins[0].versions[0].source.commit,
      indexAddress: doc.plugins[0].versions[0].source.url,
      installSpec: installSpec(doc),
    }))
    if (results && !results.every((r) => r.pass)) process.exit(1)
  }
}
