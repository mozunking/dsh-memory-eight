#!/usr/bin/env node
/**
 * 初始化一个「三层八库」记忆根：建八库目录、写各库说明页、生成 MEMORY.md 模板与 manifest.json。
 * 用法：node scripts/init.mjs [--root <路径>] [--force] [--dry-run]
 * 默认记忆根 = $DSH_HOME/memory（未设 DSH_HOME 时是 ~/.dsh/memory）。
 * 只写自己创建的骨架文件：已存在的文件默认跳过，--force 才覆盖 manifest.json 与说明页。
 */
import fs from 'node:fs'
import path from 'node:path'
import { collectTextFiles, defaultRoot, resolveRoot, MANIFEST_NAME } from '../lib/store.js'

const args = process.argv.slice(2)
const rootArg = args.find((a) => a.startsWith('--root='))
const root = resolveRoot(rootArg ? rootArg.slice('--root='.length) : process.env.DSH_MEMORY_EIGHT_ROOT)
const force = args.includes('--force')
const dryRun = args.includes('--dry-run')

/** 八库定义：目录名、id、一句话职责、该写什么。 */
const LIBRARIES = [
  { id: 'discipline', name: '纪律库', role: '跨任务通用的硬规则与优先级；正文一份，其他层只引用不改写。', topics: '哪些动作必须先取证、先问清、先过闸；改动与交付的底线。' },
  { id: 'memory', name: '记忆库', role: '常驻层与每日日志；MEMORY.md 是每轮注入系统的摘要，细则不放这里。', topics: '身份与现状摘要、到各库的路由、按日期追加的任务日志。' },
  { id: 'experience', name: '经验库', role: '教训与做法：某类任务怎么干、怎么不返工。', topics: '一类任务一个专项文件，带日期与可复现条件。' },
  { id: 'knowledge', name: '知识库', role: '事实与索引：查一个值、找一份文件从这里进。', topics: '本机事实、专题口径、材料索引；写事实不写意见。' },
  { id: 'skills', name: '技能库', role: '可复用技能：带步骤的做法，按需加载。', topics: '每项技能一个目录，入口写触发条件与流程。' },
  { id: 'experts', name: '专家库', role: '角色卡与专家包：某领域的判断方式与红线。', topics: '角色定位、输出格式、该领域的必查清单。' },
  { id: 'projects', name: '项目库', role: '项目台账：做过什么、在哪、当前状态。', topics: '一项目一行：名称、路径、入口、验收状态。' },
  { id: 'plugins', name: '插件库', role: '外部能力清单：装了什么、能做什么、来源与版本。', topics: '插件、技能、连接器的能力边界与升级记录。' },
]

const MEMORY_TEMPLATE = [
  '# MEMORY.md — 常驻层（建议不超过 48 行，细则不写这里）',
  '',
  '> 本文件由 dsh-memory-eight 注入每个会话的系统提示，只放规则摘要与路由。',
  '',
  '## 我是谁 / 当前状况',
  '',
  '- 一到三行，写会变的事实；细节进知识库。',
  '',
  '## 路由（命中即查对应库，别把细则抄回这里）',
  '',
  '| 要做的事 | 去哪 |',
  '|---|---|',
  '| 查一个值、找一份文件 | 知识库/ |',
  '| 某类任务的做法与教训 | 经验库/ |',
  '| 通用规则与优先级 | 纪律库/ |',
  '| 可复用流程 | 技能库/、专家库/ |',
  '| 做过的项目与状态 | 项目库/ |',
  '| 已装外部能力 | 插件库/ |',
].join('\n')

function readmeFor(lib) {
  return [
    '# ' + lib.name + '（' + lib.id + '）',
    '',
    lib.role,
    '',
    '该写进来的内容：' + lib.topics,
    '',
    '- 位置：记忆根下的 ' + lib.name + '/ 目录。',
    '- 检索：memory_overview 看八库地图，memory_search 传库 id 或中文名，memory_read 读整份文件。',
  ].join('\n') + '\n'
}

function has(rel) { return fs.existsSync(path.join(root, rel)) }

const writes = []
for (const lib of LIBRARIES) {
  writes.push({ kind: 'dir', rel: lib.name })
  writes.push({ kind: 'file', rel: lib.name + '/00-说明.md', body: readmeFor(lib) })
}
writes.push({ kind: 'dir', rel: '记忆库/日志' })
writes.push({ kind: 'file', rel: '记忆库/MEMORY.md', body: MEMORY_TEMPLATE + '\n' })

const created = []
const skipped = []
for (const item of writes) {
  if (item.kind === 'dir') {
    if (!dryRun) fs.mkdirSync(path.join(root, item.rel), { recursive: true })
    continue
  }
  if (has(item.rel) && !force) { skipped.push(item.rel); continue }
  if (!dryRun) {
    const abs = path.join(root, item.rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, item.body)
  }
  created.push(item.rel)
}

if (!dryRun) fs.mkdirSync(root, { recursive: true })
const manifestRel = MANIFEST_NAME
if (has(manifestRel) && !force) {
  skipped.push(manifestRel)
} else {
  const libraries = LIBRARIES.map((lib) => {
    const files = dryRun ? [] : collectTextFiles(root, [lib.name])
    return {
      id: lib.id, name: lib.name, paths: [lib.name], entry: lib.name + '/00-说明.md', description: lib.role,
      files: files.length, bytes: files.reduce((n, f) => n + f.size, 0),
    }
  })
  const manifest = { schema: 'dsh-memory-eight/manifest', generatedAt: new Date().toISOString(), root, libraries, support: [] }
  if (!dryRun) fs.writeFileSync(path.join(root, manifestRel), JSON.stringify(manifest, null, 2) + '\n')
  created.push(manifestRel)
}

console.log(JSON.stringify({ root, isDefaultRoot: root === defaultRoot(), dryRun, created, skipped }, null, 2))
if (!dryRun) console.log('下一步：启用本插件（设置 → 插件），或把插件 config 的 root 指向上面的记忆根；会话里用 /memory status 核对八库。')