#!/usr/bin/env node
/** 交付自检：包结构、记忆根一致性、mock ctx 注册与三个工具冒烟。输出 自检/结果.json */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { loadManifest, selectCollections, collectTextFiles, resolveRoot } from '../lib/store.js'
import * as plugin from '../index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(here, '..')
const rootArg = process.argv.find((a) => a.startsWith('--root='))
const root = resolveRoot(rootArg ? rootArg.slice('--root='.length) : process.env.DSH_MEMORY_EIGHT_ROOT)

const checks = []
function check(name, pass, detail) { checks.push({ name, pass: Boolean(pass), detail }); if (!pass) console.error('FAIL', name, detail ?? '') }

const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'))
check('package.json name/version', typeof pkg.name === 'string' && /^[a-z0-9][a-z0-9._-]*$/.test(pkg.name) && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(pkg.version || ''), pkg.name + '@' + pkg.version)
check('package.json is publishable', pkg.private !== true && pkg.license === 'MIT' && Boolean(pkg.repository), 'private=' + pkg.private)
check('type module', pkg.type === 'module')
check('engines.dsh declared', typeof pkg.engines?.dsh === 'string' && pkg.engines.dsh.length > 0, pkg.engines?.dsh)
check('bundle patch exists', fs.existsSync(path.join(pkgRoot, pkg.dsh.bundle.patch)))
check('exports . / locale / icon', pkg.exports['.'] === './index.js' && pkg.exports['./locale/*.json'] && pkg.exports['./icon'] === './icon.svg')
for (const f of ['index.js', 'lib/store.js', 'scripts/init.mjs', 'scripts/make-index.mjs', 'tests/store.test.mjs', 'README.md', 'LICENSE', 'docs/DETAIL.md', 'docs/preview.svg', 'locale/zh.json', 'locale/en.json', 'icon.svg', 'cordis.patch.yml', '.gitignore']) check('file ' + f, fs.existsSync(path.join(pkgRoot, f)))
const zh = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'locale/zh.json'), 'utf8'))
const en = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'locale/en.json'), 'utf8'))
check('locale zh meta', typeof zh.meta?.title === 'string' && typeof zh.meta?.description === 'string')
check('locale en meta', typeof en.meta?.title === 'string' && typeof en.meta?.description === 'string')
check('icon size <= 256KiB', fs.statSync(path.join(pkgRoot, 'icon.svg')).size <= 256 * 1024)
const detailShape = (rel) => {
  const text = fs.readFileSync(path.join(pkgRoot, rel), 'utf8').trim().split(/\r?\n/)
  return text.length === 1 && /^!\[[^\]]*\]\(preview\.svg\)$/.test(text[0])
}
check('file docs/DETAIL.zh.md', fs.existsSync(path.join(pkgRoot, 'docs/DETAIL.zh.md')))
check('detail page is one image line (en)', detailShape('docs/DETAIL.md'))
check('detail page is one image line (zh)', detailShape('docs/DETAIL.zh.md'))
check('locale detail paths resolve', [zh, en].every((l) => typeof l.meta?.detail === 'string' && fs.existsSync(path.join(pkgRoot, l.meta.detail))), String(zh.meta?.detail) + ' / ' + String(en.meta?.detail))
check('preview svg carries no text nodes', !/<text|foreignObject|<script|@import/i.test(fs.readFileSync(path.join(pkgRoot, 'docs/preview.svg'), 'utf8')))
if (fs.existsSync(path.join(pkgRoot, '.git'))) {
  const tracked = new Set(execFileSync('git', ['ls-files'], { cwd: pkgRoot, encoding: 'utf8' }).trim().split('\n'))
  const declared = [zh.meta?.detail, en.meta?.detail].filter(Boolean)
  check('declared detail docs are committed', declared.every((d) => tracked.has(d)), declared.filter((d) => !tracked.has(d)).join(','))
  const shipped = ['index.js', 'lib/store.js', 'package.json', 'README.md', 'LICENSE', 'icon.svg', 'cordis.patch.yml', 'docs/DETAIL.md', 'docs/DETAIL.zh.md', 'docs/preview.svg', 'locale/zh.json', 'locale/en.json', 'scripts/init.mjs', 'scripts/verify.mjs', 'scripts/make-index.mjs', 'tests/store.test.mjs', 'index.json']
  check('every shipped file is committed', shipped.every((f) => tracked.has(f)), shipped.filter((f) => !tracked.has(f)).join(','))
}

const loaded = loadManifest(root)
check('memory root initialized', loaded.ok, loaded.ok ? root : loaded.message)
if (loaded.ok) {
  const m = loaded.manifest
  check('8 libraries declared', m.libraries.length === 8, String(m.libraries.length))
  for (const lib of m.libraries) {
    const p0 = path.join(root, (lib.paths || [])[0] || '')
    check('library present: ' + lib.id, (lib.paths || []).every((p) => fs.existsSync(path.join(root, p))), lib.paths?.join(','))
    check('library entry exists: ' + lib.id, Boolean(lib.entry) && fs.existsSync(path.join(root, lib.entry)), lib.entry)
    let n = 0
    for (const p of lib.paths || []) n += collectTextFiles(root, [p]).length
    check('library has text files: ' + lib.id, n > 0, String(n))
  }
  for (const s of m.support || []) check('support present: ' + s.id, (s.paths || []).some((p) => fs.existsSync(path.join(root, p))), s.paths?.join(','))
}

const defs = {}; let section; let command; let injected
const ctx = {
  logger: { info() {}, error() {} },
  systemPrompt: { section(s) { section = s; return () => {} } },
  tools: { register(t) { defs[t.name] = t; return () => {} } },
  inject(deps, cb) { injected = deps; cb({ commands: { register(c) { command = c } } }) },
}
plugin.apply(ctx, {})
check('registers 3 tools', Object.keys(defs).sort().join(',') === 'memory_overview,memory_read,memory_search', Object.keys(defs).join(','))
check('registers resident section', section?.name === 'memory-eight:resident' && section.interpolate === false)
check('registers /memory command', command?.name === 'memory')
check('injects commands optionally', Array.isArray(injected) && injected.includes('commands'))

const signal = new AbortController().signal
const overview = await defs.memory_overview.execute({}, { signal })
check('memory_overview output', typeof overview === 'string' && overview.includes('三层八库') && overview.includes('知识库'), overview.slice(0, 80))
const hit = await defs.memory_search.execute({ query: '三层八库', limit: 3 }, { signal })
check('memory_search output', typeof hit === 'string' && /memory_search「三层八库」/.test(hit), hit.slice(0, 120))
const rd = await defs.memory_read.execute({ path: '记忆库/MEMORY.md', limit: 3 }, { signal })
check('memory_read output', typeof rd === 'string' && rd.includes('MEMORY.md') && rd.includes('第 1–3 行'), rd.slice(0, 120))
check('resident section text nonempty', typeof section.text({}) === 'string' && section.text({}).includes('MEMORY.md'))
check('/memory status', command.handler({ rawInput: 'status' }).kind === 'success')
check('/memory search', command.handler({ rawInput: 'search 三层八库' }).kind === 'success')


// 脱敏闸：包里任何文本文件都不许出现本机私有路径、旧库根或个人标识。
// 规则串由片段拼出，让这个文件本身也能被自己的扫描覆盖（不留盲区）。
const frag = (...parts) => parts.join('')
const CRED_TOKENS = [frag('gh', 'p_', '_[A-Za-z0-9]'), frag('gh', 'o_', '_[A-Za-z0-9]'), frag('github_', 'pat_'), frag('sk', '-[A-Za-z0-9]'), frag('AK', 'IA'), 'BEGIN [A-Z ]*PRIVATE KEY', 'Bearer [A-Za-z0-9._-]']
const FORBIDDEN = [
  [/^\/Users\/[A-Za-z0-9._-]+/, '本机绝对路径'],
  [new RegExp(frag('work', 'buddy'), 'i'), '旧库根痕迹'],
  [new RegExp(frag('@example', '\\.com')), '占位邮箱'],
  [new RegExp(frag('\\b', 'zj', 'z\\b')), '个人代称'],
  [new RegExp(frag('\\bh', 'fy', '\\b')), '本机用户名'],
  [new RegExp('(?:' + CRED_TOKENS.join('|') + ')'), '疑似凭据'],
]
const SCAN_SKIP = new Set(['.git', 'node_modules', '自检', '.DS_Store'])
function scanFiles(dir, rel) {
  const out = []
  let ents
  try { ents = fs.readdirSync(path.join(dir), { withFileTypes: true }) } catch { return out }
  for (const ent of ents) {
    if (SCAN_SKIP.has(ent.name)) continue
    const abs = path.join(dir, ent.name)
    const r = rel === '' ? ent.name : rel + '/' + ent.name
    if (ent.isDirectory()) out.push(...scanFiles(abs, r))
    else if (ent.isFile() && out.constructor === Array) {
      let st
      try { st = fs.statSync(abs) } catch { continue }
      if (st.size <= 2 * 1024 * 1024) out.push({ rel: r, abs })
    }
  }
  return out
}
const findings = []
for (const f of scanFiles(pkgRoot, '')) {
  let text
  try { text = fs.readFileSync(f.abs, 'utf8') } catch { continue }
  if (text.includes('\u0000')) continue
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    for (const [re, label] of FORBIDDEN) {
      if (re.test(lines[i])) findings.push(f.rel + ':' + (i + 1) + ' ' + label)
    }
  }
}
check('no private traces in package', findings.length === 0, findings.slice(0, 5).join(' | ') || 'scanned ' + scanFiles(pkgRoot, '').length + ' files')

// 市场索引一致性：index.json 由 scripts/make-index.mjs 生成，未生成时只提示不判失败。
const indexPath = path.join(pkgRoot, 'index.json')
if (fs.existsSync(indexPath)) {
  const idx = JSON.parse(fs.readFileSync(indexPath, 'utf8'))
  const entry = (idx.plugins || []).find((p) => p.name === pkg.name)
  check('index.json has this package', Boolean(entry), entry ? entry.name : (idx.plugins || []).map((p) => p.name).join(','))
  const latest = entry && entry.versions && entry.versions[0]
  check('index version matches package', latest && latest.version === pkg.version, latest && latest.version)
  check('index engines matches package', latest && latest.engines && latest.engines.dsh === pkg.engines.dsh, latest && latest.engines && latest.engines.dsh)
  check('index git source pinned', latest && latest.source && latest.source.type === 'git' && /^[0-9a-f]{40}$/.test(latest.source.commit || ''), latest && latest.source && latest.source.commit)
  check('index icon is absolute or inline', typeof entry.icon === 'string' && (entry.icon.startsWith('https://') || entry.icon.startsWith('data:image/svg+xml;base64,')), entry && String(entry.icon).slice(0, 40))
} else {
  check('index.json generated', true, 'index.json 未生成：发布前跑 node scripts/make-index.mjs')
}
const summary = { pass: checks.every((c) => c.pass), checkedAt: new Date().toISOString(), root, checks: checks.map((c) => ({ ...c, pass: c.pass, detail: c.detail === undefined ? null : String(c.detail).slice(0, 200) })) }
const outDir = path.join(pkgRoot, '自检')
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, '结果.json'), JSON.stringify(summary, null, 2) + '\n')
console.log(JSON.stringify({ pass: summary.pass, total: checks.length, failed: checks.filter((c) => !c.pass).map((c) => c.name) }))
process.exit(summary.pass ? 0 : 1)
