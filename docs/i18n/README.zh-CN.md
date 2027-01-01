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

把 `~/.dotskills/bin` 加入 `PATH` 后，在任何文件夹都能用 `dotskills <command>` 运行所有命令。这个程序就是引擎，
所以只有安装时有 Rust 才会存在。没有 Rust 时，请在克隆的文件夹中运行 `npm link`，得到的是同一个命令，
只是没有 `context`、`tmp-clean` 和 `map` 搜索。卸载会保留你的决策、日志和设置。
卸载、升级方法和各系统的说明见 [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started)。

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
