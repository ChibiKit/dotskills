<div align="center">

# dotskills

**为编程智能体准备的可移植技能、钩子和本地记忆。**<br/>
一次安装，支持五个宿主，无需必填配置。

[![Release](https://img.shields.io/github/v/release/ChibiKit/dotskills?color=4f5d75)](https://github.com/ChibiKit/dotskills/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-4f5d75)](../../LICENSE)
[![Node.js 22.16+ or 24+](https://img.shields.io/badge/node-22.16%2B%20%7C%2024%2B-4f5d75)](https://nodejs.org)
[![Hosts: 5](https://img.shields.io/badge/hosts-5-ef8354)](#支持的宿主)
[![Docs: Wiki](https://img.shields.io/badge/docs-wiki-ef8354)](https://github.com/ChibiKit/dotskills/wiki)

[English](../../README.md) | [한국어](README.ko.md) | [日本語](README.ja.md) | 简体中文 | [繁體中文](README.zh-TW.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md)

[快速开始](#快速开始) · [支持的宿主](#支持的宿主) · [主要功能](#主要功能) · [架构](#架构) · [Wiki](https://github.com/ChibiKit/dotskills/wiki)

</div>

![安装程序配置 Claude Code、Codex CLI、Antigravity、OpenCode 和 Grok CLI。五者都调用共用的 Node.js 钩子处理程序。处理程序使用带 context.db、模块地图索引和 runtime.db 的 Rust 引擎、两级决策记忆，以及项目中的 GUIDE.md 和 JOURNAL.md。](../diagrams/architecture.svg)

> 本文译自[英文 README](../../README.md)。如有出入，以英文版为准。Wiki 为英文。

## 为什么用 dotskills

编程智能体会忘记已经定下的事，让日志占满上下文，还会留下用完的工作树。如果同时用几个智能体，
每个都得手动配置。dotskills 在你的电脑上一次做完这些事，并应用到找到的所有智能体。

| 任务 | 不用 dotskills | 使用 dotskills |
|---|---|---|
| 阅读很长的测试或构建日志 | 日志占用上下文，直到宿主自身的上限 | `context-mode` 只把错误和简短摘要交给智能体，全文默认在 48 小时内可以用 SQLite FTS5 搜索 |
| 遵守以前的决定 | 翻旧对话或笔记 | `decision-memory` 分两步提醒：会话开始时给出一行摘要，调用工具前只给出与该调用匹配的记录。关键记录每个会话会拦下调用一次 |
| 更改决定 | 旧决定反复出现 | `--replaces` 让旧决定失效，`dm.mjs check` 列出仍在引用它的未完成清单项 |
| 找到该打开的文件 | 读完整张模块地图 | `map query --with-guide` 最多返回三个文件。在本仓库中，要读的内容减少了 97.9% |
| 了解项目的用途 | 从 README 和代码里自己拼凑 | 一张不超过 3 KB 的 `GUIDE.md` 说明卡，写明用途、入口文件、验证方法、不变条件和常见错误 |
| 改动后选择测试 | 全部运行，或者凭感觉挑 | `test-affected` 列出改动可能影响的测试。拿不准时选中全部测试 |
| 检查对 dotskills 自身的提交 | 每次都运行钩子、技能、说明卡和 CLI 测试 | `eval-gate` 只在提交涉及这些部分时才运行 |
| 选择 AI 模型 | 依赖智能体的记忆 | 可选插件 `master-prompt` 要求当天核实四项：是否真的可用、商业许可、硬件与单价、语言和领域是否合适 |
| 开始新的 Claude Code 会话 | 重新解释试过什么 | 如果项目里有 `JOURNAL.md`，钩子会恢复其中的内容 |
| 推送后清理 | 手动删除已合并的工作树 | 只删除已合并且干净的工作树，拿不准的会保留 |
| 配置多个智能体 | 逐个修改宿主的钩子设置 | 一次 `install` 配置所有找到的宿主，最多五个。每个设置文件都一步替换完成，`uninstall` 可以还原 |

实测对比见[基准测试](#不用-dotskills-vs-使用-dotskills)。

核心没有遥测，核心插件也不会把你的数据发到别处。技能可以用任何语言的提示来使用，[回复语言](#回复语言)也可以自己指定。
命令输出默认是英文；设置 `DOTSKILLS_LANG=ko` 或系统区域为韩语时，输出为韩文。大部分技能正文目前仍是韩文。

## 支持的宿主

安装程序会检测你有哪些宿主，没有的会跳过。

| 功能 | Claude Code | Codex CLI | Antigravity | OpenCode ¹ | Grok CLI |
|---|:---:|:---:|:---:|:---:|:---:|
| `context-mode` | 用摘要替换输出 | 附加摘要 ² | 用摘要替换输出 | 用摘要替换输出 | 用摘要替换输出 |
| `decision-memory` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `verify-harness` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `blind-audit` | ✅ | ✅ | ✅ | — | ✅ ³ |
| `maintenance`：推送后的工作树 | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `maintenance`：旧临时文件夹 | ✅ | ✅ ⁴ | — | — | — |
| `project-journal`、`modular-build` | ✅ | — | — | — | — |
| 可选：按需使用的技能 ⁵ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 可选：`parallel-orchestration` | ✅ | ✅ | — | — | — |
| 可选：`gortex` | ✅ | ✅ ⁴ | ✅ | — | — |
| 可选：`jev` | ✅ | — | ✅ | — | ✅ ³ |
| 你自己的插件 | ✅ | ✅ | ✅ | ✅ | ✅ |

¹ OpenCode 的钩子需要已有的 `opencode.json`。如果没有，请新建一个内容为 `{}` 的文件。<br/>
² Codex 会保留原始输出，所以 `context-mode` 在那里不能节省上下文。<br/>
³ 在交互式会话中，Grok CLI 只在你信任的文件夹里运行钩子。每个项目运行一次 `/hooks-trust`。<br/>
⁴ 在 Codex 中，这些钩子来自 dotskills 插件市场。先运行一次 `codex plugin marketplace add https://github.com/chibikit/dotskills.git`，再重新运行 `install`。<br/>
⁵ `daily-simplify`、`humanizer-ko`、`impeccable`、`master-prompt`、`task-observer`、`visual-briefing`。

| 平台 | 状态 | 引擎 |
|---|---|---|
| Windows 11，x64 | 主要平台，测试和基准测试都在这里运行 | 预编译，或用 Rust 构建 |
| Windows 10，x64 | 与 Windows 11 使用相同代码，未单独测试 | 预编译，或用 Rust 构建 |
| macOS 和 Linux，x64 和 arm64 | 已有相应代码，本次发布未测试 | 预编译，或用 Rust 构建 |

文件位置和各宿主的限制见 [Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts)。

## 快速开始

需要 Git 和 Node.js。22.x 请用 22.16 或更高版本，否则请用 24 或更高版本。Node.js 23 缺少
`decision-memory` 所需的 SQLite 全文搜索。安装程序会下载适用于 Windows、macOS 或 Linux 的预编译引擎，并核对 SHA-256。
没有适合你电脑的引擎时，会用 [Rust](https://rustup.rs) 构建。`context-mode`、hub 和临时文件夹清理需要引擎。其他核心插件只需要 Node.js。

```sh
# Clone somewhere permanent. The installed commands refer back to this folder.
git clone https://github.com/ChibiKit/dotskills.git
cd dotskills

node scripts/cli.mjs install --dry-run   # preview, changes nothing
node scripts/cli.mjs install
node scripts/cli.mjs doctor              # check the result
```

安装后的命令会一直引用这个文件夹，请克隆到不会移动或删除的位置。重启智能体并打开一个 Git 仓库，核心插件就可以用了。

把 `~/.dotskills/bin` 加入 `PATH` 后，在任何文件夹都能用 `dotskills <command>` 运行命令。这个程序就是引擎。
如果引擎没能安装，请改为在克隆的文件夹中运行 `npm link`。`context`、`tmp-clean`、`hub`、`map index` 和 `map query` 需要原生引擎。
`map check` 无需引擎即可运行。卸载会保留你的决策、日志和设置。
卸载、升级方法和各系统的说明见 [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started) 和[故障排除](../reference/troubleshooting.md)。

### 检查指令文件

```sh
dotskills doctor --instructions          # 只读检查
dotskills instructions                   # 仅预览，不做任何修改
dotskills instructions --only <IDs>      # 更改 ID 后请重新预览并使用新哈希。
dotskills instructions --apply --only <IDs> --plan <hash>
dotskills instructions --restore <ID>
```

`doctor --instructions` 在一屏内检查五个宿主的顶层指令文件，列出重复、冲突、残留内容和损坏的标记，并且不写入任何内容。用 `--json` 查看完整结果。

`instructions` 默认只做预览。要应用修改，请传入预览中给出的 ID 和计划哈希。写入前会先备份文件，未选中的内容保持原样；如果文件在此期间发生变化或标记损坏，则不写入任何内容。`--restore` 接收应用 ID，应用之后你改过的文件会保留不动。提示信息使用 [CLI 的输出语言](#cli-的输出语言)。

## 主要功能

### v2.1.0 新功能

- **预编译引擎。** 发布版包含适用于 Windows、macOS 和 Linux 的引擎。只有自己构建时才需要 Rust。
  见[引擎安装](../reference/troubleshooting.md#engine-installation)。
- **工作流防护。** 在使用 hub 的项目中，`hub-workflow-guard` 会在智能体工作前检查四件事：议题、已批准的规格、最新的简报和路径归属。
  其他项目不受影响。见[防护规则](../reference/guardrails.md#hub-workflow-guard)。
- **英文和韩文 CLI。** 每个命令都有 `--help`。只运行 `dotskills` 会显示帮助，退出码为 0。缺少参数、命令未知或选项未知时，退出码为 2。
  `hub` 和直接运行的引擎有[例外](../reference/cli.md#exit-codes)。见 [CLI 参考](../reference/cli.md)。
- **来自真实提交的证据。** `R2Pass` 和 `Done` 需要仓库中真实存在的提交，以及针对当前内容的评审。
  在 Git 仓库之外，只检查提交 ID 的格式。见[证据](../reference/hub.md#evidence)。

### 技能

七个核心插件默认开启。九个可选插件在你需要时再开启：

```sh
dotskills enable visual-briefing
dotskills install
```

| 核心插件 | 用途 |
|---|---|
| `context-mode` | 把很长的命令输出存在本地，只给智能体简短摘要。需要引擎 |
| `decision-memory` | 记录项目决策，并把当前有效的决策重新告诉智能体 |
| `project-journal` | 跨会话保留发现、走不通的路和下一步 |
| `modular-build` | 维护模块地图，并提示过大的文件。`guide check` 和 `map query --with-guide` 见[项目卡片与 PR 评估](../guide.md) |
| `verify-harness` | 检查文档中的命令是否与代码一致，并阻止硬编码的密钥 |
| `blind-audit` | 协调独立评审。项目启用之前不会运行 |
| `maintenance` | 删除过期的临时文件夹和已合并的工作树 |

| 可选插件 | 用途 |
|---|---|
| `daily-simplify` | 根据本地证据提出清理建议，只读 |
| `gortex` | 代码图工具。会从 GitHub 下载第三方二进制文件 |
| `humanizer-ko` | 修改读起来像机器写的韩文 |
| `impeccable` | 设计、点评和打磨用户界面。首次运行会下载约 22 MB 的第三方引擎，并核对 SHA-256 |
| `jev` | 把你提交判断的文本发送给外部模型。没有 API 密钥也能用：按 Jev、OpenAI Decisions、小型 API 模型、已登录的订阅制 CLI 的顺序自动回退，CLI 只用小型模型、不带钩子地运行一次。全都不可用时返回 `degraded` 结果 |
| `master-prompt` | 在每个宿主的全局指令中加入一组通用工作规则。其中一条要求在选择 AI 模型之前，当天核实是否可用、商用许可、成本和语言适配 |
| `parallel-orchestration` | 指导如何把工作分给多个智能体 |
| `task-observer` | 把反复出现的麻烦变成技能改进 |
| `visual-briefing` | 在一页上比较已核实的变更 |

你也可以加入自己的插件，见 [Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog)。

### 钩子

钩子在会话的固定时刻运行，所以不依赖智能体记住规则。它们会把决策加入提示、缩短工具输出，或拒绝某次调用。

- `verify-harness` 会阻止把 API 密钥、令牌或个人主目录路径写进源文件的编辑。**在 Rust 项目中，它还会阻止编写 Python 文件。**
  这一行为[可以更改](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard)。
- `verify-harness` 的 Python 钩子 `py-guard` 不看工作目录，而是从要修改的文件向上查找，以最近的项目文件为准。因此，Rust 仓库中自带项目文件的 Python 应用不会被阻止。可以把 `~/.dotskills/py-allow.json` 中的 `mode` 设为 `off`、`rust-only`、`auto`（默认）或 `always`，也可以用 `dotskills hub serve` 页面上的**防护规则**按钮编辑同一个文件。从 v2.1.0 起，同一文件夹中同时有 `Cargo.toml` 和 `pyproject.toml` 的 maturin 或 PyO3 包也不会被阻止。
- 在使用 hub 的项目中，`hub-workflow-guard` 会拒绝工作，直到已有议题、其规格已批准、简报为最新，并且路径不归其他议题所有。没有 hub 的项目不受影响。见[防护规则](../reference/guardrails.md)。
- `decision-memory` 会拒绝输出全部环境变量的 shell 命令，以及输出 `OPENAI_API_KEY` 这类名称表明是机密的变量值的命令。它适用于 PowerShell、POSIX shell，以及 `node`、`bun`、`deno` 和 Python 的单行代码。查看变量名或检查是否已设置的命令仍可使用。它用来防止失误，不是沙箱。
- `maintenance` 只删除干净、已合并且没有被使用的工作树。在项目根目录放一个空的 `.dotskills-protect` 文件，就会对该项目关闭清理。
- `dotskills hook-mode rust` 把决策钩子交给 Rust 引擎处理，`dotskills hook-mode js` 可以立即切回。默认是 `js`。

所有钩子及其限制见 [Hooks and Guardrails](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails)。

### 决策记忆

决策存放在本地 SQLite 数据库中，每个仓库一个，该仓库的所有工作树共用。

```sh
dm="$HOME/.dotskills/decision-memory/scripts/dm.mjs"
# "add" prints the id of the new record. Use that id with --replaces.
node "$dm" add decision --text "Use SQLite for local state"
node "$dm" add decision --text "Use Postgres for shared state" --replaces <id>
node "$dm" search "state"
node "$dm" check
```

被替换的决策不再出现在搜索、摘要或提示中。钩子分两步使用这些记录：

1. 会话开始时，只加入编号和一行摘要组成的列表，不超过 2 KB。
2. 工具运行前，只使用范围匹配的记录。严重、安全或破坏性操作类的记录会在每个会话中阻止一次调用，其余的作为上下文加入。

等级和范围这样填写：`--grade destructive --scope "git push"`。每次提示时加入相关决策的做法不变。
中文的词之间没有空格，所以很少能自动找到相关决策，这时请用 `dm.mjs search`。

### 上下文模式

当命令输出达到约 8 KB 时，`context-mode` 会把全文存入本地 SQLite FTS5 索引。智能体看到的是错误、摘要和一个 `run_id`，其余内容可以搜索：

```sh
dotskills context search --run <run_id> "TypeError"
dotskills context stats
```

两种存储的用法见
[Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode)。

### 项目地图与测试选择

这些命令让智能体少读代码、少跑测试。它们默认可用，不会执行你没有要求的操作。

```sh
dotskills map index
dotskills map query hook bridge --with-guide
dotskills guide check --root <project>
dotskills test-affected --root <project> --base main --explain
dotskills eval-gate --base main --dry-run
```

- `map` 在本地索引中记录每个文件的用途。查询最多返回三个文件，不必读完整张地图。
- `guide` 检查 `GUIDE.md`，也就是一张不超过 3 KB 的项目说明卡。
- `test-affected` 列出一次改动可能影响的 Rust、JavaScript、TypeScript 和 Python 测试。无法确定时会选中全部测试。
- `eval-gate` 用于修改 dotskills 本身。只有提交涉及钩子、技能、说明卡或 CLI 时，才会运行相应的测试。

## dotskills hub

hub 与无需 API 密钥的 `jev` 回退一同在 v2.0.0 中加入。v2.0.0 与 v1.x 的钩子、技能和 CLI 工作流兼容。
可选插件 `jev` 有两处有意的行为变更：提问时没有可用后端，退出码为 0 而不是 3；遇到 `.env*` 等机密文件时拒绝发送，退出码为 2。详见[更新日志](../../CHANGELOG.md)。

`dotskills hub` 是你和智能体共用的本地工作区，用来管理规格和议题。规格、议题和产物清单存储在 SQLite 中，原件保存在 `.dotskills/hub-artifacts/`。完整备份时，请先停止 hub，再一起复制数据库和该文件夹。有两种查看方式：

- **给人看：** 一个网页，包含规格编辑器、看板和产物画廊。
- **给智能体看：** 当前任务的简短简报，按 token 预算裁剪。

SQLite 是唯一的数据源，使用 WAL 模式，并用 FTS5 查找相似的规格。hub 是 Rust 引擎的一部分，不增加任何 Cargo 依赖。不带引擎的安装没有它。

### 开始使用 hub

在 `nodes.json` 中写下功能要遵守的规则：

```json
[
  { "kind": "Requirement", "title": "Search notes", "body": "Return matches while offline" },
  { "kind": "Invariant", "title": "Privacy", "body": "Never send note text to a server" }
]
```

创建规格和议题，认领文件，然后读取简报：

```sh
dotskills hub init
dotskills hub spec propose --title "Offline search" --north-star "Search works without a network" --nodes-json nodes.json
dotskills hub spec approve SPEC-1
dotskills hub issue create --spec SPEC-1 --title "Add the index" --goal "Index notes with FTS5" \
  --owns "src/search/**" --verify-cmd "npm test" --assignee builder
dotskills hub claim --issue HUB-1 --agent builder --owns "src/search/**"
dotskills hub issue move HUB-1 --to InProgress
dotskills hub brief --agent builder
```

附上评审者给出的证据，完成议题：

```sh
dotskills hub issue move HUB-1 --to R1Review
dotskills hub brief HUB-1                      # prints the current brief_hash
dotskills hub stamp --issue HUB-1 --stage R2Pass --sha <commit> --test-cmd "npm test" --test-summary "42 passed" \
  --reviewer <reviewer-model> --author <author-model> --brief-hash <brief_hash>
dotskills hub issue move HUB-1 --to R2Pass
dotskills hub issue move HUB-1 --to Done       # also releases the claims
```

在 `http://127.0.0.1:4317/` 打开网页：

```sh
dotskills hub serve --port 4317
```

数据库位于当前文件夹的 `.dotskills/hub.sqlite`，产物放在 `.dotskills/hub-artifacts`。`init` 不会修改 `.gitignore`。如果不想提交它们，
请自行添加 `.dotskills/hub.sqlite*` 和 `.dotskills/hub-artifacts/`。除非传入 `--root` 或 `--db`，每个 Git 工作树都有自己的数据库。

### 界面语言、搜索与升级

网页支持 English、한국어、日本語、简体中文、繁體中文、Español、Français 和 Deutsch，默认跟随浏览器语言，也可以在顶部栏切换。查找相似规格时还会使用 FTS5 `trigram` 索引，因此能找到韩语、日语和中文的复合词以及不带空格的文本。

> **升级是单向的。** v2.0.1 或更高版本第一次打开 `hub.sqlite` 时，会在保留数据的同时把结构从版本 1 升级到 2。此后 v2.0.0 会拒绝打开该文件。如需能够回退，请在没有任何程序使用 hub 时，先复制 `.dotskills/hub.sqlite*`。

### 命令

| 命令 | 用途 |
|---|---|
| `init` | 创建数据库 |
| `spec create` | 用 `--title` 和 `--north-star` 创建空规格 |
| `spec propose` | 先查找相似规格和相互矛盾的规则，再创建带节点的规格 |
| `spec revise <id>` | 保存新版本。需要 `--note`。可带 `--title`、`--north-star`、`--add-node` 或 `--nodes-json` |
| `spec conflicts` | 列出冲突。用 `--spec`、`--status open` 或 `--status resolved` 筛选 |
| `spec resolve-conflict <id>` | 关闭冲突。需要 `--action supersede`、`keep-existing` 或 `amend`，以及 `--note`。`amend` 还需要 `--amended-text`，如果新文本仍与规则矛盾则会拒绝 |
| `spec approve <id>` | 批准规格。存在未解决的规则冲突时会拒绝 |
| `spec add-node <id>` | 用 `--kind`、`--title` 和 `--body` 添加一个节点。`--immutable` 会将其锁定 |
| `spec list`、`spec show <id>` | 查看规格 |
| `issue create` | 需要 `--title` 和 `--goal`。还可带 `--spec`、`--parent`、`--priority`、`--assignee`、`--owns`、`--reads`、`--needs`、`--fails` 和 `--verify-cmd` |
| `issue list`、`issue show <id>` | 查看议题。`list` 可用 `--status` 和 `--spec` 筛选 |
| `issue move <id> --to <status>` | 在状态流转允许且证据齐全时移动议题 |
| `issue add-constraint <id>` | 用 `--title` 和 `--body` 添加永久规则 |
| `claim` | 用 `--issue`、`--agent`、`--owns` 和 `--reads` 认领路径。`--release` 归还 |
| `event` | 用 `--agent`、`--kind` 和 `--summary` 添加一条日志 |
| `checkpoint [<id>]` | 记录检查点。需要 `--auto`（Git `HEAD` 和未提交文件的名称）或 `--note`，也可以同时使用。省略 ID 时，使用 `--agent` 指定智能体的议题，或进行中最紧急的议题 |
| `stamp` | 记录议题的评审证据 |
| `brief [<id>]` | 输出指定议题、`--agent` 指定智能体的议题，或进行中最紧急议题的简报。ID 也可以用 `--issue` 指定，`checkpoint` 同样如此，但只能指定一次 |
| `artifact add`、`artifact list` | 保存和列出 HTML、SVG、PNG、JPEG、WebP、JSON、Markdown 和纯文本文件。`add` 需要 `--file` 和 `--title` |
| `import-linear --file <export.json>` | 从 Linear 导出文件导入项目、议题和评论。不发起网络请求 |
| `serve` | 启动网页。`--port` 默认是 4317。默认端口被占用时，会改用空闲端口并输出地址。用 `--port` 指定的端口必须空闲 |

- `--owns`、`--reads`、`--needs` 和 `--fails` 接受逗号分隔的列表。在 `--owns` 和 `--reads` 中，花括号内的逗号属于路径，例如 `src/{a,b}.rs`。
- `--nodes-json` 和 `--add-node` 接受 JSON 或 JSON 文件路径。
- 使用 `--base-version` 和 `--base-nodes` 时，如果你读取之后有人改了规格，`spec revise`、`spec approve` 和 `spec add-node` 会以 `STALE_BRIEF` 失败。见[同时编辑](../reference/hub.md#editing-a-spec-at-the-same-time)。
- 除 `brief` 和 `serve` 外，结果都是 JSON。`--json` 将其输出在一行。
- 只运行 `dotskills` 或使用 `--help` 会显示帮助，退出码为 0。缺少子命令或参数、命令未知或选项未知时为 2。hub 操作失败时，会把带 `code` 的 JSON 写到 stderr，退出码为 1；缺少 hub 的必需选项（`missing_argument`）时也是如此。直接运行引擎程序时，没有命令以 2 退出，错误的 hub 选项以 1 退出。见[退出码](../reference/cli.md#exit-codes)。
- 议题状态为 `Todo`、`InProgress`、`R1Review`、`R1Fix`、`R2Pass`、`Done` 或 `Canceled`。
- `import-linear` 按 Linear ID 匹配项目，按标识符匹配议题。再次导入时，只更新导出文件中有变化的内容，其余跳过。带 `--verify` 时会将 hub 与导出文件比对，若有差异则什么都不保存。不比对 `updatedAt`，因为在 hub 中编辑议题也会改变它。

### 互不矛盾的规格

`spec propose` 不调用模型，直接把提案与 hub 中的现有内容比较：

- **`SIMILAR_FOUND`：** 最多列出五个相似规格，且不创建任何内容。修订其中一个，或加上 `--force-new` 重新执行。
- **`CONFLICT_DETECTED`：** 提案与现有规则矛盾。它会保存为草稿，冲突解决前无法批准。

这项检查比较关键词以及“禁止”“允许”之类的词，支持英语、韩语、日语、简体中文、繁体中文、西班牙语、法语和德语。其他语言或团队用语
可以写在 `DOTSKILLS_HUB_FORBID_WORDS` 和 `DOTSKILLS_HUB_ALLOW_WORDS` 中，用逗号分隔，也可以写进 `hub.config.json` 的 `forbidWords` 和
`allowWords` 列表。两处的词都会加入内置词汇。检查可能漏掉矛盾，也可能误报无害的内容，请查看结果。

### 压缩后仍然保留的简报

智能体压缩上下文时，任务细节可能在摘要中丢失。简报不取自摘要，而是从数据库生成，并在第一行声明它优先于摘要：

```text
[HUB-OVER-SUMMARY] Hub structured task overrides compacted summary on any conflict
brief_hash: <64 hex digits>
```

- **预算。** 预算等于模型的上下文窗口乘以比例，比例默认是 2%。可用 `--context-window` 和 `--budget-ratio` 修改，或用 `--budget-tokens`
  直接指定 token 数。token 数按字节数除以 4 估算。最先丢弃近期事件和产物。目标、所有权路径、约束、不变量和最新检查点即使超出预算
  也绝不丢弃或缩短。`truncated` 和 `dropped_sections` 会列出省略的内容。加上 `--strict-budget` 后，超出预算时命令会以
  `budget_too_small` 失败。不知道上下文窗口大小时，只省略近期活动，命令照常成功。
- **格式。** 默认是 `--format compact`。`--format json` 输出纯 JSON。
- 宿主可能根据自身的长度限制进一步缩短 CLI 简报。

- **过期的任务。** 议题、所引用规格的最新获批版本的内容、适用规则、进度或所有权路径发生变化时，`brief_hash` 也会变化。用 `--brief-hash` 把它传给 `issue move` 或 `stamp`，
  若任务已经改变，命令会以 `STALE_BRIEF` 失败并返回新的哈希。 草稿用 `baseVersion` 检测编辑冲突。
- **自动注入。** 在 Claude Code 中，`project-journal` 钩子会在会话开始时和压缩后加入简报。用 `DOTSKILLS_AGENT` 指定使用谁的任务。
  没有智能体名称时，取进行中最紧急的议题。
- **检查点。** 同一组钩子会在压缩前自动记录相当于 `dotskills hub checkpoint <issue-id> --auto` 的快照（HEAD 和未提交的文件），
  压缩后的 `[HUB-OVER-SUMMARY]` 简报会恢复最新的检查点。
- **口头决定。** 使用 hub 的项目，简报里会带一行提醒：对话中的决定或规则有变化时，要立即记录下来。
- **开销。** 钩子向上查找 `.dotskills/hub.sqlite`，直到 Git 根目录。找不到时，不会为简报或检查点启动引擎。
  设置 `DOTSKILLS_SKIP_HOOKS=1` 会关闭包括它在内的所有 dotskills 钩子。

### 设置

每项设置依次从环境变量、数据库旁的 `hub.config.json` 和默认值中读取。错误的值会被忽略。命令行选项优先于以上各项。最后三项只用于钩子。

| 环境变量 | `hub.config.json` | 默认值 |
|---|---|---|
| `DOTSKILLS_CONTEXT_WINDOW` | `contextWindow` | - |
| `DOTSKILLS_HUB_BRIEF_RATIO` | `briefBudgetRatio` | 0.02 |
| `DOTSKILLS_HUB_PORT` | `port` | 4317 |
| `DOTSKILLS_HUB_SIMILAR_LIMIT` | `similarLimit` | 5 |
| `DOTSKILLS_HUB_MIN_OVERLAP` | `minOverlap` | 0.5 |
| `DOTSKILLS_HUB_FORBID_WORDS` | `forbidWords` | - |
| `DOTSKILLS_HUB_ALLOW_WORDS` | `allowWords` | - |
| `DOTSKILLS_HUB_BRIEF_STAMPS_LIMIT` | `briefStampsLimit` | 5 |
| `DOTSKILLS_HUB_BRIEF_EVENTS_LIMIT` | `briefEventsLimit` | 8 |
| `DOTSKILLS_HUB_BRIEF_ARTIFACTS_LIMIT` | `briefArtifactsLimit` | 5 |
| `DOTSKILLS_HUB_CHECKPOINT_MAX_FILES` | `checkpointMaxFiles` | 50 |
| `DOTSKILLS_HUB_BRIEF_TIMEOUT_MS` | - | 1800 |
| `DOTSKILLS_HUB_CHECKPOINT_TIMEOUT_MS` | - | 5000 |
| `DOTSKILLS_HUB_MAX_BUFFER` | - | 16777216 |

### hub 强制执行的规则

- **认领。** 一次认领要么拿到全部路径，要么一个也拿不到。与其他议题所有的路径重叠时，会以 `claim_conflict` 拒绝。绝对路径和 `..`
  也会被拒绝。认领只用于协调使用 hub 的智能体，不会锁定磁盘上的文件。
- **证据。** `R2Pass` 需要一个通过的 `R2Pass` 戳记，其中包含提交、测试命令，以及一位不是所记作者的评审者。`Done` 需要该戳记或
  一个通过的 `DoneProof` 戳记。以最新的证据为准：提交必须真实存在于 Git 仓库中，评审过的内容没有变化（`briefScopeHash`），
  并且之后没有失败的检查。hub 不运行测试。
- **永久规则。** `issue add-constraint` 添加的规则和用 `--immutable` 添加的节点不能编辑或删除。用 `supersede` 解决冲突时，旧规则
  会保留，但标记为已被替换。
- **依赖。** 会形成环的 `--needs` 列表会被拒绝。

### 网页的安全性

- 服务器只监听 `127.0.0.1`。`--host` 不接受其他地址，带有外部 `Host` 请求头的请求会被拒绝。
- 没有登录。本机上任何能访问该端口的程序都可以使用 hub。
- 每次更改都需要 `X-Dotskills-Token` 请求头。令牌在每次启动时重新生成。外部的 `Origin` 或 `Referer` 同样会被拒绝。
- 请求体上限为 2 MiB，上传产物时为 20 MiB。
- HTML 和 SVG 产物通过带沙箱限制的 Content Security Policy 提供。其中的脚本可以运行，但访问不到 hub 页面、令牌和 API。
- 产物文件名由服务器决定，存储路径指向产物文件夹之外时会被拒绝。

## 架构

```mermaid
flowchart LR
    agent["你的智能体<br/>(5 个宿主)"] -->|"会话、提示、<br/>工具和停止事件"| hooks["钩子处理程序<br/>Node.js"]
    hooks -->|"大段输出"| engine["引擎<br/>Rust"]
    engine --> context[("context.db<br/>SQLite FTS5")]
    hooks -->|"决策"| decisions[("decision-memory<br/>SQLite")]
    hooks -->|"发现"| journal["JOURNAL.md"]
    hooks -->|"摘要、相关决策<br/>或拒绝"| agent
```

引擎、两个数据库、你的设置和安装状态都在 `~/.dotskills` 中。日志留在你的仓库里。详情见
[Architecture](https://github.com/ChibiKit/dotskills/wiki/Architecture)。

## 推荐配置

从第 1 级开始。当未经评审的错误或等待的代价超过多运行几个智能体的成本时，再升一级。

1. **单个智能体。** 一个使用核心插件的智能体。运行 `install` 后就是这样。
2. **实现者和盲审者。** 新开的第二个会话在不了解第一个会话思路的情况下评审差异。两轮后停止。可以用 `blind-audit` 强制执行这个流程。
3. **三层结构。** 你只和一个协调者对话。每个独立领域有自己的编排者，工作者在各自的工作树中工作，每一轮都换新的评审者。
   dotskills 只提供指导，不会替你启动智能体。

![用户与协调者对话。协调者把工作分配给各领域的编排者，编排者在隔离的工作树中运行工作者，并把每份差异交给新的盲审者。](../diagrams/orchestration-3layer.svg)

| 级别 | 实测 | 预期效果（未测量） |
|---|---|---|
| 1. 单个智能体 | 三个生成的样本字节数减少 93.5% 到 96.1%（Codex 除外）。100 个受保护文件夹中误删 0 个 | 任务可用的上下文更多，重复解释更少 |
| 2. 盲审者 | 无基准测试 | 在合并前发现问题。评审要多花令牌和时间 |
| 3. 三层结构 | 无基准测试 | 独立任务可以并行，不用等待。总令牌数通常会增加 |

## 基准测试

![不用与使用 dotskills 的对比：测试日志减少 93.5%，构建日志减少 94.2%，JSON 响应减少 96.1%，查找模块减少 97.9%。对只改文档的提交，eval-gate 会跳过测试。生产环境单体仓库中每轮 token 数减少 53% 到 60%。](../diagrams/benchmark-savings.svg)

### 不用 dotskills vs 使用 dotskills

| 任务 | 不用 dotskills | 使用 dotskills | 差异 |
|---|---|---|---:|
| 阅读有 2 个失败的测试日志 | 24,957 B | `context-mode` 摘要：1,618 B | −93.5% |
| 阅读有 1 个错误的构建日志 | 15,246 B | `context-mode` 摘要：887 B | −94.2% |
| 阅读有 1 个异常项的 JSON 响应 | 27,332 B | `context-mode` 摘要：1,065 B | −96.1% |
| 在本仓库中查找模块 | 读完 `MODULE_MAP.md`：16,668 B，约 4,167 个 token | `map query --with-guide`：358 B，约 90 个 token，25.2 ms | −97.9% |
| 在有 10 个测试的生成项目中选择测试 | 10 个全部运行 | `test-affected` 在只改文档时选 0 个，改一个模块选 1 个，改共享模块选 3 个 | 取决于改动 |
| 检查只改文档的 dotskills 提交 | 每次提交都运行全部四组测试（钩子、技能、说明卡、CLI）：5,196.5 ms（在改了技能的提交上用 `eval-gate` 测得） | 只改了文档，`eval-gate` 跳过测试：162.8 ms | −96.9% |
| 配置五个宿主 | 逐个修改宿主的钩子设置 | 一次 `install`，每个设置文件最多写入一次 | 未计时 |
| 在生产环境单体仓库中工作 96 天 | 每轮 446K–531K 个 token | 12 月下旬每轮 210K 个 token | −53% 到 −60%，[实地观测](#实地测量96-天生产日志) |

- **日志。** 样本是重复内容很多的生成数据，压缩效果好。内容多样的输出减少得没有这么多。Codex 保留原始输出，在这里没有节省。
- **地图。** 大小是五次查询的中位数，返回结果为 115 到 505 B。时间测的是得到这个大小的那次查询。
- **`eval-gate`。** 两个时间都是运行 `eval-gate` 测得的，只是提交不同。5,196.5 ms 的提交改了技能，四组测试（五个测试文件）全部运行，
  相当于每次提交都完整检查的开销。162.8 ms 的提交只改了文档，因此跳过了测试。
- **测量条件。** 以 1.46.0 版在 Windows 11 x64、64 GB 内存、Node.js 26.15.1、Rust 1.101.0 上测量。测试选择的数量用 1.46.1 重新统计。
  时间为中位数，因机器而异。除最后一行外，token 数按字节数除以 4 估算。

### `test-affected` 能跳过多少

- **在生成项目中，** 10 个测试可跳过 7 到 10 个。只要有一个 JavaScript 文件用计算出的名称加载模块，改动任何 JavaScript 模块都会
  运行全部 10 个测试，即使改动没有影响到那个文件，因为这个名称可能指向任何模块。
- **在 dotskills 自身，一个也没有跳过。** 最近 20 个提交每次都选中了全部测试，因为其中有文件用计算出的名称加载模块。
  它宁可全部运行，也不漏掉测试。
- **在生产环境单体仓库中，** 跳过率还没有测量，下面的实地测量也不包含这一项。

想自己测量，请在克隆的文件夹中运行下面的命令。它需要 Rust，不会改动你的设置或记录。全部结果见
[Wiki](https://github.com/ChibiKit/dotskills/wiki/Benchmarks)。

```sh
node benchmarks/run-bench.mjs
```

## 实地测量（96 天生产日志）

会话日志来自一个大型生产环境单体仓库，时间从 2026 年 9 月下旬到 12 月下旬：共 96 天，10,000 多个提交，1M 多行代码。
每轮平均 token 数从使用 dotskills 之前的 446K–531K，降到全面并行工作的 12 月下旬的 210K，减少 53% 到 60%。

| 时期 | 每轮 token | 每会话轮数 | 每提交 token | 并行会话 | 提交 | token 总数 |
|---|---:|---:|---:|---:|---:|---:|
| 使用 dotskills 之前 | 446K–531K | — | — | — | — | — |
| 12 月上旬 | 301K | — | — | — | — | — |
| 12 月中旬 | 242K | 142 | 10.30M | 167 | 556 | 5.72B |
| 12 月下旬 | 210K | 55 | 7.48M | 479 | 734 | 5.49B |

K 表示千，M 表示百万，B 表示十亿。“—”表示没有公布数值。

从 12 月中旬到下旬，每会话轮数减少 61%，每提交 token 减少 27%，token 总数减少 4%。并行会话增加到 2.9 倍，提交增加 32%。
`context-mode` 让 87.3 MB 的命令输出和测试日志没有进入上下文。

- **这不是受控实验。** 数据来自实际工作，工作内容的变化和多个模型分担任务也会影响结果。
- **没有 11 月的数据，** 因为清理旧日志后剩下的会话太少。
- **提示缓存命中率** 在 12 月下旬从 98.4% 降到 95.5%，当时工作被拆成了更多并行会话。

## 回复语言

dotskills 不设定智能体用什么语言回复。如果回复的语言不对，请使用下面的一种方法。

### 方法 1：在指令文件中加一行

大多数情况下这就够了。在所用宿主的全局指令文件中加一行：

| 宿主 | 文件 |
|---|---|
| Claude Code | `~/.claude/CLAUDE.md` |
| Codex CLI | `~/.codex/AGENTS.md` |
| Antigravity | `~/.gemini/GEMINI.md` |
| OpenCode | `~/.config/opencode/AGENTS.md` |
| Grok CLI | `~/.grok/AGENTS.md` |

```text
始终用简体中文回复我。代码、命令、路径和标识符保持原样。
```

### 方法 2：重复规则的个人覆盖层

在长会话中，智能体可能又换回别的语言。本地插件可以在每条消息中加入规则。
它放在本仓库之外的数据文件夹中，更新不会改动它。

1. 创建 `~/.dotskills/local-plugins/reply-language/`，放入以下四个文件。

   `SKILL.md`

   ```markdown
   ---
   name: reply-language
   description: Language rule for replies shown to the user.
   ---
   The hook in this folder adds the rule to every message.
   ```

   `.claude-plugin/plugin.json`

   ```json
   { "name": "reply-language", "version": "1.0.0", "description": "Language rule for replies" }
   ```

   `hooks/hooks.json`

   ```json
   {
     "hooks": {
       "UserPromptSubmit": [
         { "hooks": [{ "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/hooks-handlers/on-prompt.mjs\"", "timeout": 5 }] }
       ]
     }
   }
   ```

   `hooks-handlers/on-prompt.mjs`，在 `RULE` 中写你的规则

   ```js
   const RULE = "始终用简体中文回复我。";
   console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: RULE } }));
   ```

2. 在 `~/.dotskills/config.json` 中登记：

   ```json
   { "version": 1, "localPlugins": [{ "name": "local/reply-language", "source": "folder" }] }
   ```

3. 运行 `dotskills install`，然后开始新会话。

如果还想拒绝语言不对的回复，请添加一个 `Stop` 钩子，读取 `last_assistant_message` 并输出
`{"decision": "block", "reason": "..."}`。请限制阻止的次数，以免会话陷入循环。

### CLI 的输出语言

帮助、错误和报告默认是英文。`DOTSKILLS_LANG` 为 `ko`，或未设置该值且系统区域为韩语时，使用韩文。
`DOTSKILLS_LANG=en` 始终输出英文。这项设置不会改变智能体回复的语言。见[输出语言](../reference/cli.md#output-language)。

### 仍依赖韩文的部分

- 大部分技能正文、钩子的消息，以及安装程序和引擎的部分输出。
- `decision-memory` 提醒智能体记录决策时，只能识别韩文表达。记录和搜索可以使用任何语言。
  日文和中文的词之间没有空格，因此很少能自动找到相关决策。这时请使用 `dm.mjs search`。
- `humanizer-ko` 只修改韩文。

## 文档

以下页面在仓库中，与你克隆的版本一致（英文）：

| 参考页面 | 内容 |
|---|---|
| [CLI](../reference/cli.md) | 命令、选项、退出码和输出语言 |
| [Hub](../reference/hub.md) | 议题状态、证据、同时编辑和数据库升级 |
| [Guardrails](../reference/guardrails.md) | `hub-workflow-guard` 和 `py-guard` |
| [Troubleshooting](../reference/troubleshooting.md) | 引擎安装、多个宿主和常见错误 |
| [Project cards and PR evals](../guide.md) | `GUIDE.md`、`test-affected` 和 `eval-gate` |

更多背景见 Wiki：

| Wiki 页面 | 内容 |
|---|---|
| [Home](https://github.com/ChibiKit/dotskills/wiki) | 总览和阅读顺序 |
| [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started) | 各系统的安装、升级和卸载 |
| [Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts) | 各宿主的安装位置和限制 |
| [CLI Reference](https://github.com/ChibiKit/dotskills/wiki/CLI-Reference) | 命令、选项、退出码和配置 |
| [Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog) | 全部 16 个插件，以及如何自己编写 |
| [Hooks and Guardrails](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails) | 钩子事件、阻止规则和项目保护 |
| [Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode) | 记录决策和搜索已保存的输出 |
| [Architecture](https://github.com/ChibiKit/dotskills/wiki/Architecture) | 组件、数据流和安全规则 |
| [Benchmarks](https://github.com/ChibiKit/dotskills/wiki/Benchmarks) | 实测对比、测量条件和命令 |
| [Troubleshooting and FAQ](https://github.com/ChibiKit/dotskills/wiki/Troubleshooting-and-FAQ) | 诊断方法和已知限制 |
| [Contributing](https://github.com/ChibiKit/dotskills/wiki/Contributing) | 测试、约定和翻译规则 |

## 参与贡献

大的改动请先开 issue 再动手。拉取请求需要附带测试。提交前请运行下面的命令，测试数据中请使用虚构的路径和名称：

```sh
node scripts/test-all.mjs
cargo test --locked --manifest-path engine/Cargo.toml
```

如何修改翻译，见[贡献指南](https://github.com/ChibiKit/dotskills/wiki/Contributing#translations)。

## 许可证

[MIT](../../LICENSE)。第三方材料遵循各自的许可证，列在 [NOTICE](../../NOTICE) 中。SVG 图遵循
[diagram-design](https://github.com/cathrynlavery/diagram-design)（MIT）的样式规则。
