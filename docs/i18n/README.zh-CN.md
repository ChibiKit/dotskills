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

![安装程序配置 Claude Code、Codex CLI、Antigravity、OpenCode 和 Grok CLI。五者都调用共用的 Node.js 钩子处理程序，后者使用带 SQLite FTS5 存储的 Rust 引擎，并读取决策记忆。](../diagrams/architecture.svg)

> 本文译自[英文 README](../../README.md)。如有出入，以英文版为准。Wiki 为英文。

## 为什么用 dotskills

编程智能体会忘记已经定下的事，让日志占满上下文，还会留下用完的工作树。如果同时用几个智能体，
每个都得手动配置。dotskills 在你的电脑上一次做完这些事，并应用到找到的所有智能体。

| 任务 | 使用前 | 使用后 |
|---|---|---|
| 阅读很长的测试或构建日志 | 日志占用上下文，直到宿主自身的上限 | 智能体只收到错误和简短摘要，全文在保存期内（默认 48 小时）可以搜索 |
| 回想以前的决定 | 翻旧对话或笔记 | 相关决定会加到你的提示中 |
| 更改决定 | 旧决定反复出现 | `--replaces` 让旧决定失效，`dm.mjs check` 列出仍在引用它的未完成清单项 |
| 开始新的 Claude Code 会话 | 重新解释试过什么 | 如果项目里有 `JOURNAL.md`，钩子会恢复其中的内容 |
| 推送后清理 | 手动删除已合并的工作树 | 只删除已合并且干净的工作树，拿不准的会保留 |
| 配置多个智能体 | 逐个修改宿主的钩子设置 | 一次 `install` 配置所有找到的宿主，`uninstall` 可以还原 |

实测对比见[基准测试](#使用前后对比)。

核心没有遥测，核心插件也不会把你的数据发到别处。目前大部分技能正文和命令输出是韩文。
技能可以用任何语言的提示来使用，[回复语言](#回复语言)也可以自己指定。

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
| Windows 11，x64 | 主要平台，测试和基准测试都在这里运行 | 用 Rust 构建 |
| Windows 10，x64 | 与 Windows 11 使用相同代码，未单独测试 | 用 Rust 构建 |
| macOS 和 Linux，x64 和 arm64 | 已有相应代码，本次发布未测试 | 用 Rust 构建 |

文件位置和各宿主的限制见 [Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts)。

## 快速开始

需要 Git 和 Node.js。22.x 请用 22.16 或更高版本，否则请用 24 或更高版本。Node.js 23 缺少
`decision-memory` 所需的 SQLite 全文搜索。如果要用 `context-mode` 和临时文件夹清理，还要安装
[Rust](https://rustup.rs)：目前没有发布预编译的引擎，安装程序会在你的电脑上构建。其他核心插件只需要 Node.js。

```sh
# Clone somewhere permanent. The installed commands refer back to this folder.
git clone https://github.com/ChibiKit/dotskills.git
cd dotskills

node scripts/cli.mjs install --dry-run   # preview, changes nothing
node scripts/cli.mjs install
node scripts/cli.mjs doctor              # check the result
```

安装后的命令会一直引用这个文件夹，请克隆到不会移动或删除的位置。重启智能体并打开一个 Git 仓库，核心插件就可以用了。

想用 `dotskills` 代替 `node scripts/cli.mjs`，请把 `~/.dotskills/bin` 加入 `PATH`。这个程序就是引擎，
所以只有安装时有 Rust 才会存在。`dotskills uninstall` 会还原安装，并保留你的决策、日志和设置。
升级方法和各系统的说明见 [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started)。

## 主要功能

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
| `modular-build` | 维护模块地图，并提示过大的文件 |
| `verify-harness` | 检查文档中的命令是否与代码一致，并阻止硬编码的密钥 |
| `blind-audit` | 协调独立评审。项目启用之前不会运行 |
| `maintenance` | 删除过期的临时文件夹和已合并的工作树 |

| 可选插件 | 用途 |
|---|---|
| `daily-simplify` | 根据本地证据提出清理建议，只读 |
| `gortex` | 代码图工具。会从 GitHub 下载第三方二进制文件 |
| `humanizer-ko` | 修改读起来像机器写的韩文 |
| `impeccable` | 设计、点评和打磨用户界面。首次运行会下载约 22 MB 的第三方引擎，并核对 SHA-256 |
| `jev` | 把你提交判断的文本发送到外部 API。需要你自己的密钥 |
| `master-prompt` | 在每个宿主的全局指令中加入一组通用工作规则。其中一条要求在选择 AI 模型之前，当天核实是否可用、商用许可、成本和语言适配 |
| `parallel-orchestration` | 指导如何把工作分给多个智能体 |
| `task-observer` | 把反复出现的麻烦变成技能改进 |
| `visual-briefing` | 在一页上比较已核实的变更 |

你也可以加入自己的插件，见 [Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog)。

### 钩子

钩子在会话的固定时刻运行，所以不依赖智能体记住规则。它们会把决策加入提示、缩短工具输出，或拒绝某次调用。

- `verify-harness` 会阻止把 API 密钥、令牌或个人主目录路径写进源文件的编辑。**在非 Python 项目中，它还会阻止编写 Python 文件。**
  这一行为[可以更改](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard)。
- `maintenance` 只删除干净、已合并且没有被使用的工作树。在项目根目录放一个空的 `.dotskills-protect` 文件，就会对该项目关闭清理。
- `node scripts/cli.mjs hook-mode rust` 把决策钩子交给 Rust 引擎处理，`node scripts/cli.mjs hook-mode js` 可以立即切回。默认是 `js`。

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

node scripts/cli.mjs guide check --root <project>
node scripts/cli.mjs test-affected --root <project> --base main --explain
node scripts/cli.mjs eval-gate --base main --dry-run
```

后三条命令和 `hook-mode` 请在克隆的文件夹中运行。引擎程序 `dotskills` 目前还不支持它们。

- `map` 在本地索引中记录每个文件的用途。查询最多返回三个文件，不必读完整张地图。
- `guide` 检查 `GUIDE.md`，也就是一张不超过 3 KB 的项目说明卡。
- `test-affected` 列出一次改动可能影响的 Rust、JavaScript、TypeScript 和 Python 测试。无法确定时会选中全部测试。
- `eval-gate` 用于修改 dotskills 本身。只有提交涉及钩子、技能、说明卡或 CLI 时，才会运行相应的测试。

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

![context-mode 将测试日志减少 93.5%，构建日志减少 94.2%，JSON 响应减少 96.1%。清理没有误删受保护的文件夹。](../diagrams/benchmark-savings.svg)

| `context-mode` 样本 | 原始 | 摘要 | 减少 |
|---|---:|---:|---:|
| 测试日志，2 个失败 | 24,957 B | 1,618 B | 93.5% |
| 构建日志，1 个错误 | 15,246 B | 887 B | 94.2% |
| JSON 响应，1 个异常项 | 27,332 B | 1,065 B | 96.1% |

样本是重复内容很多的生成日志，压缩效果好。内容多样的输出减少得没有这么多。想自己测量，请在克隆的文件夹中运行下面的命令。
它需要 Rust，不会改动你的设置或记录：

```sh
node benchmarks/run-bench.mjs
```

### 使用前后对比

| 任务 | 使用前 | dotskills 1.46.0 | 差异 |
|---|---|---|---:|
| 阅读有 2 个失败的测试日志 | 24,957 B 进入上下文 | 摘要 1,618 B，全文可用 SQLite FTS5 搜索 | −93.5% |
| 在本仓库中查找模块 | 读完 `MODULE_MAP.md`：16,668 B，约 4,167 个 token | `map query --with-guide`：358 B，约 90 个 token，25.2 ms | −97.9% |
| 在有 10 个测试的生成项目中选择测试 | 10 个全部运行 | `test-affected` 在只改文档时选 0 个，改一个模块选 1 个，改共享模块选 3 个 | 取决于改动 |
| 用 `eval-gate` 检查 dotskills 提交 | 改了技能时运行钩子、技能、说明卡和 CLI 测试：5,196.5 ms | 只改了文档时跳过：162.8 ms | −96.9% |
| 配置五个宿主 | 逐个修改宿主的钩子设置 | 一次 `install`，每个设置文件最多写入一次 | 未计时 |

地图一行是五次查询的中位数，返回结果为 115 到 505 B。时间测的是大小为中位数的那一次查询。`eval-gate` 一行比较的是改了技能的提交和只改了文档的提交，并非同一提交在使用前后的对比。在生成项目中，只要有一个文件用计算出的名称加载模块，10 个测试就会全部选中。
**dotskills 本身就是这种项目：截至 1.46.0 的最近 20 个提交，`test-affected` 每次都选中了全部测试。** 能省多少取决于代码加载模块的方式。

### 从 1.44.4 到 1.46.0

| 项目 | 1.44.4 | 1.46.0 | 变化 |
|---|---:|---:|---:|
| 会话开始时的钩子命令数，核心插件 | 4 | 1 | −75% |
| 会话开始到所有钩子结束 | 153.2 ms | 85.0 ms | −44.5% |
| 重复的决策检查，1,000 条决策和 500 个未完成项 | 19.16 ms | 3.74 ms | −80.5% |
| `node scripts/cli.mjs --help` | 73.9 ms | 55.7 ms | −24.6% |
| 六个大型 `SKILL.md` 合计 | 95,617 B | 9,717 B | −89.8% |
| 会话状态文件数，生成数据，5% 为近期文件 | 37,801 | 1,891 | −95.0% |
| `context.db`，生成数据，260 条已存输出 | 93.9 MB | 16.5 MB | −82.4% |
| Rust 钩子状态存储，30 个进程，15,000 次操作 | — | 锁冲突错误 0 次，中位数 0.08 ms | 新增 |

最后三行来自引擎自带的测试，使用生成数据。状态文件减少，是因为 7 天未使用的会话会被删除。`context.db` 变小，是因为索引不再重复保存正文，
而且 20 MiB 的上限只保留最近使用的 79 条输出。

测量环境：Windows 11 x64，64 GB 内存，Node.js 26.15.1，Rust 1.101.0。时间为中位数，因机器而异。token 数按字节数除以 4 估算。
全部结果和命令见 [Wiki](https://github.com/ChibiKit/dotskills/wiki/Benchmarks)。

96 天生产日志的实地测量结果见[英文 README](../../README.md#field-measurements-96-day-production-log)。

## 回复语言

dotskills 不设定智能体用什么语言回复。如果回复的语言不对，请在所用宿主的全局指令文件中加一行：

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

如果长会话中语言又变了，可以做一个在每条消息中加入规则的
[本地插件](../../README.md#option-2-a-personal-overlay-that-repeats-the-rule)（英文说明）。

## 文档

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
