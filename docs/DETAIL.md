# 三层八库记忆 · Eight-Library Memory

![三层八库记忆示意](preview.svg)

## 它解决什么问题

会话一长，模型就忘了你昨天定的规矩；把规则塞进项目 `AGENTS.md`，又被一次性全文注入撑爆上下文。这个插件把记忆拆成三层，让**每轮只注入一页纸的摘要**，细节按需检索：

| 层 | 载体 | 何时用 |
|---|---|---|
| 常驻层 | 记忆根里的 `记忆库/MEMORY.md` | 每次会话自动注入系统提示，只放铁律与路由，建议 ≤48 行 |
| 检索层 | `memory_search` | 命中某个主题时，全文扫描拿「文件:行号 + 片段」 |
| 明细层 | `memory_overview` / `memory_read` | 先看八库地图，再读整份文件（带行号，可分页） |

「八库」是记忆根下的八个目录，各自职责单一：**纪律库**（跨任务硬规则）、**记忆库**（常驻摘要与日志）、**经验库**（做法与教训）、**知识库**（事实与索引）、**技能库**（可复用流程）、**专家库**（角色卡）、**项目库**（项目台账）、**插件库**（外部能力）。集合写在你记忆根的 `manifest.json` 里，**改名字、加库、删库都不用改代码**。

## 提供的能力

- 工具 `memory_overview`：八库地图（职责、入口文件、文件数、体积）；传 `library` 列该库的文本文件清单。
- 工具 `memory_search`：大小写不敏感的全文检索，空格分隔的多个词须在同一行全部命中；`library` 限定范围，`limit` 控制条数。
- 工具 `memory_read`：按相对记忆根的路径读整份文本，带行号；`offset` / `limit` 分段读大文件。
- 命令 `/memory`：`status` 看根与八库计数、`search <词>`、`read <路径>`、`help`。
- 系统提示段 `memory-eight:resident`：`记忆库/MEMORY.md` 原文注入（关闭模板插值，正文里的 `{{...}}` 不会被当作变量）。

## 安装与启用

1. 设置 → 插件 → 添加索引地址 `git+https://github.com/mozunking/dsh-memory-eight.git`，在 Discover 里安装本插件；或用插件管理器按固定 commit 的安装 spec 安装。
2. 启用后在插件目录初始化一个记忆根：

```sh
node scripts/init.mjs                      # 默认 $DSH_HOME/memory
node scripts/init.mjs --root=~/my/memory   # 指定目录；已存在的文件不会被覆盖
```

3. 会话里跑 `/memory status` 核对八库；往 `记忆库/MEMORY.md` 写两三行摘要，下一轮就会出现在系统提示里。

## 配置

```yaml
- insert:
    - id: memory-eight
      name: dsh-memory-eight
      config:
        root: "~/my/memory"          # 记忆根，默认 $DSH_HOME/memory，支持 ~ 展开
        residentFiles:               # 追加进常驻层的文件（相对记忆根），按顺序拼接
          - 知识库/current-focus.md
```

未设 `DSH_MEMORY_EIGHT_ROOT` 环境变量、也没写 `root` 时，使用 `$DSH_HOME/memory`。记忆根里没有 `manifest.json` 时，三个工具会返回初始化提示而不是报错。

## 边界（不会做的事）

- **不写**：运行期三个工具全程只读，不新建、不移动、不删除记忆根里的任何文件；唯一的写入口是 `scripts/init.mjs`，且默认跳过已存在文件。
- **不联网**：只用 `node:fs` / `node:path` / `node:os` / `node:url`，零第三方依赖，无遥测、无外部请求。
- **不出界**：`memory_read` 拒绝越出记忆根的路径；跳过 `.git`、`node_modules`、`*.bak`、`*~`；拒读二进制与 >32 MB 的文件。
- **不搬数据**：包里只有代码、元数据、文档与图标，不含任何人的记忆根。

## 自检

```sh
node --test                    # 9 项：manifest 读取、库选择、检索、越界拒绝、apply() 注册、init.mjs 幂等
node scripts/verify.mjs --root=/tmp/mr-demo   # 交付自检：包结构、脱敏扫描、三工具冒烟，输出 自检/结果.json
```

`verify.mjs` 会扫全包文本，出现本机绝对路径、凭据形状字符串或个人标识即判失败——公开产物保持干净是构造出来的，不是靠人工承诺。

## 常见问题

- **和 DSH 自带的记忆功能什么关系？** DSH 提供会话历史与工作区指令；本插件管的是**跨会话、你能自己编辑的纯文本长期记忆**，两者不冲突。
- **能只有三个库吗？** 能。把 `manifest.json` 的 `libraries` 改成你要的几个即可，工具与地图会跟着变。
- **切换记忆根？** 改插件 config 的 `root`（或设 `DSH_MEMORY_EIGHT_ROOT`），无需重装。
- **停用后文件还在吗？** 在。关闭插件只是撤掉常驻注入、三个工具与 `/memory` 命令。
