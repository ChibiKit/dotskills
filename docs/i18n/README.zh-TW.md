<div align="center">

# dotskills

**為程式設計代理準備的可攜式技能、掛鉤與本機記憶。**<br/>
一次安裝，支援五種宿主，沒有必填設定。

[![Release](https://img.shields.io/github/v/release/ChibiKit/dotskills?color=4f5d75)](https://github.com/ChibiKit/dotskills/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-4f5d75)](../../LICENSE)
[![Node.js 22.16+ or 24+](https://img.shields.io/badge/node-22.16%2B%20%7C%2024%2B-4f5d75)](https://nodejs.org)
[![Hosts: 5](https://img.shields.io/badge/hosts-5-ef8354)](#支援的宿主)
[![Docs: Wiki](https://img.shields.io/badge/docs-wiki-ef8354)](https://github.com/ChibiKit/dotskills/wiki)

[English](../../README.md) | [한국어](README.ko.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | 繁體中文 | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md)

[快速開始](#快速開始) · [支援的宿主](#支援的宿主) · [主要功能](#主要功能) · [架構](#架構) · [Wiki](https://github.com/ChibiKit/dotskills/wiki)

</div>

![安裝程式會設定 Claude Code、Codex CLI、Antigravity、OpenCode 和 Grok CLI。五者都呼叫共用的 Node.js 掛鉤處理程式，處理程式使用附有 SQLite FTS5 儲存區的 Rust 引擎，並讀取決策記憶。](../diagrams/architecture.svg)

> 本文譯自[英文 README](../../README.md)。內容若有出入，以英文版為準。Wiki 為英文。

## 為什麼用 dotskills

程式設計代理會忘記已經決定的事，讓記錄檔塞滿上下文，還會留下用完的工作樹。同時用好幾個代理時，
每一個都得手動設定。dotskills 在你的電腦上一次處理好這些事，並套用到找到的所有代理。

| 工作 | 使用前 | 使用後 |
|---|---|---|
| 閱讀很長的測試或建置記錄 | 記錄佔用上下文，直到宿主本身的上限 | 代理只收到錯誤和簡短摘要，全文在保存期限內（預設 48 小時）可以搜尋 |
| 回想過去的決定 | 翻找舊對話或筆記 | 相關決定會加到你的提示裡 |
| 更改決定 | 舊決定一再出現 | `--replaces` 讓舊決定失效，`dm.mjs check` 會列出仍在引用它的未完成清單項目 |
| 開始新的 Claude Code 工作階段 | 重新說明試過什麼 | 專案裡如果有 `JOURNAL.md`，掛鉤會還原其中的內容 |
| 推送後清理 | 手動刪除已合併的工作樹 | 只刪除已合併且乾淨的工作樹，無法確定的會保留 |
| 設定多個代理 | 逐一修改各宿主的掛鉤設定 | 一次 `install` 就設定好所有找到的宿主，`uninstall` 可以還原 |

實測比較請見[效能評測](#使用前後比較)。

核心沒有遙測，核心外掛也不會把你的資料傳到別處。目前大部分技能內文和指令輸出是韓文。
技能可以用任何語言的提示來使用，[回覆語言](#回覆語言)也可以自己指定。

## 支援的宿主

安裝程式會偵測你有哪些宿主，沒有的會略過。

| 功能 | Claude Code | Codex CLI | Antigravity | OpenCode ¹ | Grok CLI |
|---|:---:|:---:|:---:|:---:|:---:|
| `context-mode` | 以摘要取代輸出 | 附加摘要 ² | 以摘要取代輸出 | 以摘要取代輸出 | 以摘要取代輸出 |
| `decision-memory` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `verify-harness` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `blind-audit` | ✅ | ✅ | ✅ | — | ✅ ³ |
| `maintenance`：推送後的工作樹 | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `maintenance`：舊的暫存資料夾 | ✅ | ✅ ⁴ | — | — | — |
| `project-journal`、`modular-build` | ✅ | — | — | — | — |
| 選用：需要時才用的技能 ⁵ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 選用：`parallel-orchestration` | ✅ | ✅ | — | — | — |
| 選用：`gortex` | ✅ | ✅ ⁴ | ✅ | — | — |
| 選用：`jev` | ✅ | — | ✅ | — | ✅ ³ |
| 你自己的外掛 | ✅ | ✅ | ✅ | ✅ | ✅ |

¹ OpenCode 的掛鉤需要已存在的 `opencode.json`。如果沒有，請建立一個內容為 `{}` 的檔案。<br/>
² Codex 會保留原始輸出，所以 `context-mode` 在那裡無法節省上下文。<br/>
³ 在互動式工作階段中，Grok CLI 只在你信任的資料夾裡執行掛鉤。每個專案執行一次 `/hooks-trust`。<br/>
⁴ 在 Codex 中，這些掛鉤來自 dotskills 外掛市集。先執行一次 `codex plugin marketplace add https://github.com/chibikit/dotskills.git`，再重新執行 `install`。<br/>
⁵ `daily-simplify`、`humanizer-ko`、`impeccable`、`master-prompt`、`task-observer`、`visual-briefing`。

| 平台 | 狀態 | 引擎 |
|---|---|---|
| Windows 11，x64 | 主要平台，測試和效能評測都在這裡執行 | 以 Rust 建置 |
| Windows 10，x64 | 與 Windows 11 使用相同程式碼，未另外測試 | 以 Rust 建置 |
| macOS 和 Linux，x64 和 arm64 | 已有對應程式碼，這一版未測試 | 以 Rust 建置 |

檔案位置和各宿主的限制請見 [Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts)。

## 快速開始

需要 Git 和 Node.js。22.x 請用 22.16 以上版本，否則請用 24 以上版本。Node.js 23 缺少
`decision-memory` 所需的 SQLite 全文搜尋。想用 `context-mode` 和暫存資料夾清理，還要安裝
[Rust](https://rustup.rs)：目前沒有發布預先建置的引擎，安裝程式會在你的電腦上建置。其他核心外掛只需要 Node.js。

```sh
# Clone somewhere permanent. The installed commands refer back to this folder.
git clone https://github.com/ChibiKit/dotskills.git
cd dotskills

node scripts/cli.mjs install --dry-run   # preview, changes nothing
node scripts/cli.mjs install
node scripts/cli.mjs doctor              # check the result
```

安裝後的指令會一直參照這個資料夾，請複製到不會搬動或刪除的位置。重新啟動代理並開啟一個 Git 儲存庫，就能使用核心外掛。

想用 `dotskills` 代替 `node scripts/cli.mjs`，請把 `~/.dotskills/bin` 加入 `PATH`。這個程式就是引擎，
所以只有安裝時有 Rust 才會存在。`dotskills uninstall` 會還原安裝，並保留你的決策、日誌和設定。
升級方式和各作業系統的說明請見 [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started)。

## 主要功能

### 技能

七個核心外掛預設啟用。九個選用外掛等你需要時再啟用：

```sh
dotskills enable visual-briefing
dotskills install
```

| 核心外掛 | 用途 |
|---|---|
| `context-mode` | 把很長的指令輸出存在本機，只給代理簡短摘要。需要引擎 |
| `decision-memory` | 記錄專案決策，並把目前有效的決策重新告訴代理 |
| `project-journal` | 跨工作階段保留發現、行不通的路和下一步 |
| `modular-build` | 維護模組地圖，並提醒過大的檔案 |
| `verify-harness` | 檢查文件裡的指令是否與程式碼相符，並阻擋寫死的密鑰 |
| `blind-audit` | 協調獨立審查。專案啟用之前不會運作 |
| `maintenance` | 刪除過期的暫存資料夾和已合併的工作樹 |

| 選用外掛 | 用途 |
|---|---|
| `daily-simplify` | 依據本機證據提出整理建議，唯讀 |
| `gortex` | 程式碼圖工具。會從 GitHub 下載第三方執行檔 |
| `humanizer-ko` | 修改讀起來像機器寫的韓文 |
| `impeccable` | 設計、評論和打磨使用者介面。第一次執行會下載約 22 MB 的第三方引擎，並核對 SHA-256 |
| `jev` | 把你送交判斷的文字傳到外部 API。需要你自己的金鑰 |
| `master-prompt` | 在每個宿主的全域指示中加入一組共用工作規則。其中一條要求在選擇 AI 模型之前，當天查證是否可用、商用授權、成本和語言適配 |
| `parallel-orchestration` | 說明如何把工作分給多個代理 |
| `task-observer` | 把反覆出現的麻煩變成技能改進 |
| `visual-briefing` | 在一頁中比較已查證的變更 |

你也可以加入自己的外掛，請見 [Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog)。

### 掛鉤

掛鉤在工作階段的固定時間點執行，所以不必靠代理記住規則。它們會把決策加入提示、縮短工具輸出，或拒絕某次呼叫。

- `verify-harness` 會阻擋把 API 金鑰、權杖或個人家目錄路徑寫進原始檔的編輯。**在非 Python 專案中，它也會阻擋撰寫 Python 檔案。**
  這個行為[可以更改](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard)。
- `maintenance` 只刪除乾淨、已合併且沒有人在使用的工作樹。在專案根目錄放一個空的 `.dotskills-protect` 檔案，就會對該專案停用清理。
- `node scripts/cli.mjs hook-mode rust` 把決策掛鉤交給 Rust 引擎處理，`node scripts/cli.mjs hook-mode js` 可以立即切回。預設是 `js`。

所有掛鉤及其限制請見 [Hooks and Guardrails](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails)。

### 決策記憶

決策存放在本機 SQLite 資料庫，每個儲存庫一個，由該儲存庫的所有工作樹共用。

```sh
dm="$HOME/.dotskills/decision-memory/scripts/dm.mjs"
# "add" prints the id of the new record. Use that id with --replaces.
node "$dm" add decision --text "Use SQLite for local state"
node "$dm" add decision --text "Use Postgres for shared state" --replaces <id>
node "$dm" search "state"
node "$dm" check
```

被取代的決策不會再出現在搜尋、摘要或提示裡。掛鉤分兩步使用這些記錄：

1. 工作階段開始時，只加入由編號和一行摘要組成的清單，不超過 2 KB。
2. 工具執行前，只使用範圍相符的記錄。嚴重、安全性或破壞性操作的記錄會在每個工作階段阻擋一次呼叫，其餘的當作上下文加入。

等級和範圍這樣填寫：`--grade destructive --scope "git push"`。每次提示時加入相關決策的做法不變。
中文的詞之間沒有空格，所以很少能自動找到相關決策，這時請用 `dm.mjs search`。

### 上下文模式

指令輸出達到約 8 KB 時，`context-mode` 會把全文存入本機的 SQLite FTS5 索引。代理看到的是錯誤、摘要和一個 `run_id`，其餘內容可以搜尋：

```sh
dotskills context search --run <run_id> "TypeError"
dotskills context stats
```

兩種儲存區的用法請見
[Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode)。

### 專案地圖與測試選擇

這些指令讓代理少讀程式碼、少跑測試。它們預設可用，不會執行你沒有要求的動作。

```sh
dotskills map index
dotskills map query hook bridge --with-guide

node scripts/cli.mjs guide check --root <project>
node scripts/cli.mjs test-affected --root <project> --base main --explain
node scripts/cli.mjs eval-gate --base main --dry-run
```

後三個指令和 `hook-mode` 請在複製下來的資料夾執行。引擎程式 `dotskills` 目前還不支援它們。

- `map` 在本機索引中記錄每個檔案的用途。查詢最多回傳三個檔案，不必讀完整張地圖。
- `guide` 檢查 `GUIDE.md`，也就是一張不超過 3 KB 的專案說明卡。
- `test-affected` 列出一次變更可能影響的 Rust、JavaScript、TypeScript 和 Python 測試。無法確定時會選取全部測試。
- `eval-gate` 用於修改 dotskills 本身。只有提交動到掛鉤、技能、說明卡或 CLI 時，才會執行對應的測試。

## 架構

```mermaid
flowchart LR
    agent["你的代理<br/>(5 種宿主)"] -->|"工作階段、提示、<br/>工具和停止事件"| hooks["掛鉤處理程式<br/>Node.js"]
    hooks -->|"大量輸出"| engine["引擎<br/>Rust"]
    engine --> context[("context.db<br/>SQLite FTS5")]
    hooks -->|"決策"| decisions[("decision-memory<br/>SQLite")]
    hooks -->|"發現"| journal["JOURNAL.md"]
    hooks -->|"摘要、相關決策<br/>或拒絕"| agent
```

引擎、兩個資料庫、你的設定和安裝狀態都在 `~/.dotskills`。日誌留在你的儲存庫裡。詳情請見
[Architecture](https://github.com/ChibiKit/dotskills/wiki/Architecture)。

## 建議配置

從第 1 級開始。等到未經審查的錯誤或等待的代價，超過多執行幾個代理的成本時，再往上一級。

1. **單一代理。** 一個使用核心外掛的代理。執行 `install` 之後就是這樣。
2. **實作者和盲審者。** 新開的第二個工作階段在不知道第一個工作階段想法的情況下審查差異。兩輪後停止。可以用 `blind-audit` 強制執行這個流程。
3. **三層架構。** 你只和一個協調者對話。每個獨立領域有自己的編排者，工作者在各自的工作樹裡工作，每一輪都換新的審查者。
   dotskills 只提供指引，不會替你啟動代理。

![使用者與協調者對話。協調者把工作分配給各領域的編排者，編排者在隔離的工作樹中執行工作者，並把每份差異交給新的盲審者。](../diagrams/orchestration-3layer.svg)

| 級別 | 實測 | 預期效果（未測量） |
|---|---|---|
| 1. 單一代理 | 三個產生的樣本位元組數減少 93.5% 到 96.1%（Codex 除外）。100 個受保護資料夾中誤刪 0 個 | 工作可用的上下文更多，重複說明更少 |
| 2. 盲審者 | 沒有評測 | 在合併前發現問題。審查要多花權杖和時間 |
| 3. 三層架構 | 沒有評測 | 獨立工作可以同時進行，不必等待。總權杖數通常會增加 |

## 效能評測

![context-mode 將測試記錄減少 93.5%，建置記錄減少 94.2%，JSON 回應減少 96.1%。清理沒有誤刪受保護的資料夾。](../diagrams/benchmark-savings.svg)

| `context-mode` 樣本 | 原始 | 摘要 | 減少 |
|---|---:|---:|---:|
| 測試記錄，2 個失敗 | 24,957 B | 1,618 B | 93.5% |
| 建置記錄，1 個錯誤 | 15,246 B | 887 B | 94.2% |
| JSON 回應，1 個異常項目 | 27,332 B | 1,065 B | 96.1% |

樣本是重複內容很多的產生記錄，壓縮效果好。內容多樣的輸出不會減少這麼多。想自己測量，請在複製下來的資料夾執行下面的指令。
它需要 Rust，不會更動你的設定或記錄：

```sh
node benchmarks/run-bench.mjs
```

### 使用前後比較

| 工作 | 使用前 | dotskills 1.46.0 | 差異 |
|---|---|---|---:|
| 閱讀有 2 個失敗的測試記錄 | 24,957 B 進入上下文 | 摘要 1,618 B，全文可用 SQLite FTS5 搜尋 | −93.5% |
| 在本儲存庫中尋找模組 | 讀完 `MODULE_MAP.md`：16,668 B，約 4,167 個 token | `map query --with-guide`：358 B，約 90 個 token，25.2 ms | −97.9% |
| 在有 10 個測試的產生專案中選擇測試 | 10 個全部執行 | `test-affected` 在只改文件時選 0 個，改一個模組選 1 個，改共用模組選 3 個 | 視變更而定 |
| 用 `eval-gate` 檢查 dotskills 提交 | 改了技能時執行掛鉤、技能、說明卡和 CLI 測試：5,196.5 ms | 只改了文件時略過：162.8 ms | −96.9% |
| 設定五個宿主 | 逐一修改各宿主的掛鉤設定 | 一次 `install`，每個設定檔最多寫入一次 | 未計時 |

地圖一列是五次查詢的中位數，回傳結果為 115 到 505 B。時間量的是大小為中位數的那一次查詢。`eval-gate` 一列比較的是改了技能的提交和只改了文件的提交，並非同一提交在使用前後的對比。在產生的專案中，只要有一個檔案用計算出的名稱載入模組，10 個測試就會全部選取。
**dotskills 本身就是這種專案：到 1.46.0 為止的最近 20 個提交，`test-affected` 每次都選了全部測試。** 能省多少取決於程式碼載入模組的方式。

### 從 1.44.4 到 1.46.0

| 項目 | 1.44.4 | 1.46.0 | 變化 |
|---|---:|---:|---:|
| 工作階段開始時的掛鉤指令數，核心外掛 | 4 | 1 | −75% |
| 工作階段開始到所有掛鉤結束 | 153.2 ms | 85.0 ms | −44.5% |
| 重複的決策檢查，1,000 筆決策和 500 個未完成項目 | 19.16 ms | 3.74 ms | −80.5% |
| `node scripts/cli.mjs --help` | 73.9 ms | 55.7 ms | −24.6% |
| 六個大型 `SKILL.md` 合計 | 95,617 B | 9,717 B | −89.8% |
| 工作階段狀態檔案數，產生的資料，5% 為近期檔案 | 37,801 | 1,891 | −95.0% |
| `context.db`，產生的資料，260 筆已存輸出 | 93.9 MB | 16.5 MB | −82.4% |
| Rust 掛鉤狀態儲存，30 個程序，15,000 次操作 | — | 鎖定錯誤 0 次，中位數 0.08 ms | 新增 |

最後三列來自引擎內建的測試，使用產生的資料。狀態檔案減少，是因為 7 天未使用的工作階段會被刪除。`context.db` 變小，是因為索引不再重複儲存內文，
而且 20 MiB 的上限只保留最近使用的 79 筆輸出。

測量環境：Windows 11 x64，64 GB 記憶體，Node.js 26.15.1，Rust 1.101.0。時間為中位數，會因機器而異。token 數以位元組數除以 4 估算。
全部結果和指令請見 [Wiki](https://github.com/ChibiKit/dotskills/wiki/Benchmarks)。

96 天正式環境紀錄的實地測量結果請見[英文 README](../../README.md#field-measurements-96-day-production-log)。

## 回覆語言

dotskills 不會設定代理用什麼語言回覆。如果回覆的語言不對，請在所用宿主的全域指示檔加上一行：

| 宿主 | 檔案 |
|---|---|
| Claude Code | `~/.claude/CLAUDE.md` |
| Codex CLI | `~/.codex/AGENTS.md` |
| Antigravity | `~/.gemini/GEMINI.md` |
| OpenCode | `~/.config/opencode/AGENTS.md` |
| Grok CLI | `~/.grok/AGENTS.md` |

```text
請一律以繁體中文回覆我。程式碼、指令、路徑和識別名稱保持原樣。
```

如果長時間的工作階段中語言又變了，可以做一個在每則訊息加入規則的
[本機外掛](../../README.md#option-2-a-personal-overlay-that-repeats-the-rule)（英文說明）。

## 文件

| Wiki 頁面 | 內容 |
|---|---|
| [Home](https://github.com/ChibiKit/dotskills/wiki) | 總覽和閱讀順序 |
| [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started) | 各作業系統的安裝、升級和解除安裝 |
| [Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts) | 各宿主的安裝位置和限制 |
| [CLI Reference](https://github.com/ChibiKit/dotskills/wiki/CLI-Reference) | 指令、選項、結束代碼和設定 |
| [Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog) | 全部 16 個外掛，以及如何自己撰寫 |
| [Hooks and Guardrails](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails) | 掛鉤事件、阻擋規則和專案保護 |
| [Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode) | 記錄決策和搜尋已儲存的輸出 |
| [Architecture](https://github.com/ChibiKit/dotskills/wiki/Architecture) | 元件、資料流和安全規則 |
| [Benchmarks](https://github.com/ChibiKit/dotskills/wiki/Benchmarks) | 實測比較、測量條件和指令 |
| [Troubleshooting and FAQ](https://github.com/ChibiKit/dotskills/wiki/Troubleshooting-and-FAQ) | 診斷方法和已知限制 |
| [Contributing](https://github.com/ChibiKit/dotskills/wiki/Contributing) | 測試、慣例和翻譯規則 |

## 參與貢獻

較大的變更請先開 issue 再動手。拉取請求需要附上測試。送出前請執行下面的指令，測試資料中請使用虛構的路徑和名稱：

```sh
node scripts/test-all.mjs
cargo test --locked --manifest-path engine/Cargo.toml
```

如何修改翻譯，請見[貢獻指南](https://github.com/ChibiKit/dotskills/wiki/Contributing#translations)。

## 授權條款

[MIT](../../LICENSE)。第三方素材依各自的授權條款，列在 [NOTICE](../../NOTICE)。SVG 圖依照
[diagram-design](https://github.com/cathrynlavery/diagram-design)（MIT）的樣式規則繪製。
