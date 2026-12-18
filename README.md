# dsh-memory-eight

Three-tier, eight-library memory for DeepSeek Harness — a Host plugin (bundle) that turns a folder of plain Markdown into the agent's long-term memory.

- **Resident tier** — the memory root's `记忆库/MEMORY.md` (rules plus routing; keep it short) is injected into every session's system prompt.
- **Retrieval tier** — `memory_search` scans the whole memory root line by line; there is no index to build or rebuild.
- **Detail tier** — `memory_overview` maps the eight libraries, `memory_read` opens one file.

The eight libraries are ordinary directories inside one memory root: discipline (纪律库), memory (记忆库), experience (经验库), knowledge (知识库), skills (技能库), experts (专家库), projects (项目库), plugins (插件库). The set is **described by `manifest.json`, not hardcoded**, so renaming or adding a library is a manifest edit, not a code change.

UI metadata ships in both English and Chinese under `locale/`; `scripts/init.mjs` creates the Chinese directory defaults.

## What it registers

| Resource | Purpose |
|---|---|
| tool `memory_overview` | Map of the eight libraries (purpose, entry file, file count, size); pass `library` to list that library's text files |
| tool `memory_search` | Case-insensitive full-text search; space-separated terms must all appear on the same line; `library` scopes the search |
| tool `memory_read` | Read one file with line numbers; `offset` and `limit` page through large files |
| command `/memory` | `/memory status`, `/memory search <terms>`, `/memory read <path>`, `/memory help` |
| system prompt section | `memory-eight:resident` — the raw text of `记忆库/MEMORY.md`, inserted without template interpolation |

## Install

1. **From a market index**: Settings → Plugins → add the index address `git+https://github.com/mozunking/dsh-memory-eight.git`, then install **Eight-library memory** from Discover.
2. **From an install spec** (commit-pinned, no index required):
   `dsh-memory-eight@git+https://github.com/mozunking/dsh-memory-eight.git#c9fe8d768e2d7f27dc0b423db5e447441a2791d7`
   Regenerate after a release with `node scripts/make-index.mjs --commit=<40-sha>` — it prints this spec.
3. **From a checkout**: add the folder to your profile's `dependencies` as a `link:` path and list it in `bundles`.

Then enable the bundle in Settings → Plugins and initialize a memory root:

```sh
node scripts/init.mjs                        # creates $DSH_HOME/memory with the eight libraries
node scripts/init.mjs --root=~/my/memory     # or any directory you prefer
```

The default memory root is `$DSH_HOME/memory` (`~/.dsh/memory` when `DSH_HOME` is unset). Point the plugin elsewhere with the bundle row's config:

```yaml
- insert:
    - id: memory-eight
      name: dsh-memory-eight
      config:
        root: "~/my/memory"
        residentFiles:                       # optional extra files appended to the resident section
          - 知识库/current-focus.md
```

## Safety properties

- **Read-only at runtime.** The three tools never write, move, or delete anything in the memory root. `scripts/init.mjs` is the only writer, and it skips existing files unless you pass `--force`.
- **No network, no third-party dependencies.** Node built-ins only (`node:fs`, `node:path`, `node:os`, `node:url`). Nothing is uploaded; there is no telemetry.
- **Confined to the root.** `memory_read` rejects paths that escape the memory root, refuses binary and >32 MB files, and walking skips `.git`, `node_modules`, `*.bak`, and `*~`.
- **Your memory stays yours.** The published package contains code, metadata, docs, and the icon only — never a memory root.

## Development

```sh
node --test                                   # 9 tests: manifest loading, library selection, search, path escape, apply(), init.mjs
node scripts/verify.mjs --root=/tmp/mr-demo   # delivery self-check: package layout, redaction scan, tool smoke
node scripts/make-index.mjs --commit=<40-sha> # regenerate index.json for the market
```

`scripts/verify.mjs` fails if any packaged text file contains a machine-local absolute path, a credential-shaped token, or a personal identifier, so the public artifact stays clean by construction.

## Layout

```
index.js                 plugin entry: apply(ctx, config)
lib/store.js             memory root reading: manifest, walking, search, bounded read
scripts/init.mjs         create an eight-library memory root
scripts/verify.mjs       delivery self-check (writes 自检/结果.json, gitignored)
scripts/make-index.mjs   generate index.json for a DSH market index
locale/{zh,en}.json      title, description, detail path for Plugin Manager
docs/DETAIL.md           detail page for Plugin Manager (one feature image)
docs/DETAIL.zh.md      Chinese detail page (chosen by locale/zh.json meta.detail)
docs/preview.svg       the feature image used by both detail pages
icon.svg                 bundle icon
index.json               DSH market index for this repository
```

## 中文速览

给 DeepSeek Harness 用的长期记忆插件：把一个纯文本目录变成「三层八库」——常驻层（`记忆库/MEMORY.md` 注入系统提示）、检索层（`memory_search` 全文扫描）、明细层（`memory_overview` 与 `memory_read`），外加 `/memory` 命令。八库就是记忆根下的八个目录，集合由 `manifest.json` 描述，改名增删不必动代码。运行期全程只读、零第三方依赖、不联网；初始化跑 `node scripts/init.mjs`。

## FAQ

- **How is this different from DSH's own memory?** DSH keeps session history and workspace instructions; this bundle keeps the plain-text long-term memory you edit yourself, across sessions.
- **Can I use fewer than eight libraries?** Yes — edit `manifest.json` in the memory root; the map, search, and reads follow it.
- **Switching memory roots?** Change the bundle's `root` config (or set `DSH_MEMORY_EIGHT_ROOT`); no reinstall needed.
- **What happens when I disable it?** The resident section, the three tools, and `/memory` disappear. Files in the memory root are untouched.

## License

MIT — see [LICENSE](LICENSE).
