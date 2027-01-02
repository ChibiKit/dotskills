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

![安裝程式會設定 Claude Code、Codex CLI、Antigravity、OpenCode 和 Grok CLI。五者都呼叫共用的 Node.js 掛鉤處理程式。處理程式使用附有 context.db、模組地圖索引和 runtime.db 的 Rust 引擎、兩階段的決策記憶，以及專案裡的 GUIDE.md 和 JOURNAL.md。](../diagrams/architecture.svg)

> 本文譯自[英文 README](../../README.md)。內容若有出入，以英文版為準。Wiki 為英文。

## 為什麼用 dotskills

程式設計代理會忘記已經決定的事，讓記錄檔塞滿上下文，還會留下用完的工作樹。同時用好幾個代理時，
每一個都得手動設定。dotskills 在你的電腦上一次處理好這些事，並套用到找到的所有代理。

| 工作 | 不用 dotskills | 使用 dotskills |
|---|---|---|
| 閱讀很長的測試或建置記錄 | 記錄佔用上下文，直到宿主本身的上限 | `context-mode` 只把錯誤和簡短摘要交給代理，全文預設在 48 小時內可以用 SQLite FTS5 搜尋 |
| 遵守過去的決定 | 翻找舊對話或筆記 | `decision-memory` 分兩步提醒：工作階段開始時給一行摘要，呼叫工具前只給符合該呼叫的記錄。關鍵記錄每個工作階段會擋下呼叫一次 |
| 更改決定 | 舊決定一再出現 | `--replaces` 讓舊決定失效，`dm.mjs check` 會列出仍在引用它的未完成清單項目 |
| 找到該開啟的檔案 | 讀完整張模組地圖 | `map query --with-guide` 最多回傳三個檔案。在本儲存庫中，要讀的內容減少了 97.9% |
| 了解專案的用途 | 從 README 和程式碼自行拼湊 | 一張不超過 3 KB 的 `GUIDE.md` 說明卡，寫明用途、入口檔案、驗證方式、不變條件和常見錯誤 |
| 變更後選擇測試 | 全部執行，或憑感覺挑 | `test-affected` 列出變更可能影響的測試。無法確定時選取全部測試 |
| 檢查對 dotskills 本身的提交 | 每次都執行掛鉤、技能、說明卡和 CLI 測試 | `eval-gate` 只在提交涉及這些部分時才執行 |
| 選擇 AI 模型 | 依賴代理的記憶 | 選用外掛 `master-prompt` 要求當天查證四項：是否真的可用、商業授權、硬體與單價、語言和領域是否合適 |
| 開始新的 Claude Code 工作階段 | 重新說明試過什麼 | 專案裡如果有 `JOURNAL.md`，掛鉤會還原其中的內容 |
| 推送後清理 | 手動刪除已合併的工作樹 | 只刪除已合併且乾淨的工作樹，無法確定的會保留 |
| 設定多個代理 | 逐一修改各宿主的掛鉤設定 | 一次 `install` 就設定好所有找到的宿主，最多五個。每個設定檔都一步替換完成，`uninstall` 可以還原 |

實測比較請見[效能評測](#不用-dotskills-vs-使用-dotskills)。

核心沒有遙測，核心外掛也不會把你的資料傳到別處。技能可以用任何語言的提示來使用，[回覆語言](#回覆語言)也可以自己指定。
指令輸出預設是英文；設定 `DOTSKILLS_LANG=ko` 或系統地區設定為韓文時，輸出為韓文。大部分技能內文目前仍是韓文。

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
| Windows 11，x64 | 主要平台，測試和效能評測都在這裡執行 | 預先建置，或以 Rust 建置 |
| Windows 10，x64 | 與 Windows 11 使用相同程式碼，未另外測試 | 預先建置，或以 Rust 建置 |
| macOS 和 Linux，x64 和 arm64 | 已有對應程式碼，這一版未測試 | 預先建置，或以 Rust 建置 |

檔案位置和各宿主的限制請見 [Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts)。

## 快速開始

需要 Git 和 Node.js。22.x 請用 22.16 以上版本，否則請用 24 以上版本。Node.js 23 缺少
`decision-memory` 所需的 SQLite 全文搜尋。安裝程式會下載適用於 Windows、macOS 或 Linux 的預先建置引擎，並核對 SHA-256。
沒有適合你電腦的引擎時，會以 [Rust](https://rustup.rs) 建置。`context-mode`、hub 和暫存資料夾清理需要引擎。其他核心外掛只需要 Node.js。

```sh
# Clone somewhere permanent. The installed commands refer back to this folder.
git clone https://github.com/ChibiKit/dotskills.git
cd dotskills

node scripts/cli.mjs install --dry-run   # preview, changes nothing
node scripts/cli.mjs install
node scripts/cli.mjs doctor              # check the result
```

安裝後的指令會一直參照這個資料夾，請複製到不會搬動或刪除的位置。重新啟動代理並開啟一個 Git 儲存庫，就能使用核心外掛。

把 `~/.dotskills/bin` 加入 `PATH` 後，在任何資料夾都能用 `dotskills <command>` 執行指令。這個程式就是引擎。
如果引擎沒能安裝，請改為在複製下來的資料夾執行 `npm link`。`context`、`tmp-clean`、`hub`、`map index` 和 `map query` 需要原生引擎。
`map check` 不需引擎也能執行。解除安裝會保留你的決策、日誌和設定。
解除安裝、升級方式和各作業系統的說明請見 [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started) 和[疑難排解](../reference/troubleshooting.md)。

### 檢查指示檔案

```sh
dotskills doctor --instructions          # 唯讀檢查
dotskills instructions                   # 僅預覽，不做任何修改
dotskills instructions --only <IDs>      # 變更 ID 後請重新預覽並使用新的雜湊值。
dotskills instructions --apply --only <IDs> --plan <hash>
dotskills instructions --restore <ID>
```

`doctor --instructions` 在一個畫面內檢查五個宿主的最上層指示檔案，列出重複、衝突、殘留內容和損壞的標記，而且不寫入任何內容。用 `--json` 檢視完整結果。

`instructions` 預設只做預覽。要套用變更，請傳入預覽中顯示的 ID 和計畫雜湊。寫入前會先備份檔案，未選取的內容保持原樣；如果檔案在這段期間有變動或標記損壞，就不寫入任何內容。`--restore` 接收套用 ID，套用之後你改過的檔案會原樣保留。提示訊息使用 [CLI 的輸出語言](#cli-的輸出語言)。

## 主要功能

### v2.1.0 新功能

- **預先建置的引擎。** 發行版包含適用於 Windows、macOS 和 Linux 的引擎。只有自己建置時才需要 Rust。
  請見[引擎安裝](../reference/troubleshooting.md#engine-installation)。
- **工作流程防護。** 在使用 hub 的專案中，`hub-workflow-guard` 會在代理工作前檢查四件事：議題、已核准的規格、最新的簡報和路徑歸屬。
  其他專案不受影響。請見[防護規則](../reference/guardrails.md#hub-workflow-guard)。
- **英文和韓文 CLI。** 每個指令都有 `--help`。只執行 `dotskills` 會顯示說明，結束代碼為 0。缺少引數、指令不明或選項不明時，結束代碼為 2。
  `hub` 和直接執行的引擎有[例外](../reference/cli.md#exit-codes)。請見 [CLI 參考](../reference/cli.md)。
- **來自真實提交的證據。** `R2Pass` 和 `Done` 需要儲存庫中真實存在的提交，以及針對目前內容的審查。
  在 Git 儲存庫之外，只檢查提交 ID 的格式。請見[證據](../reference/hub.md#evidence)。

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
| `modular-build` | 維護模組地圖，並提醒過大的檔案。`guide check` 和 `map query --with-guide` 請見[專案卡片與 PR 評估](../guide.md) |
| `verify-harness` | 檢查文件裡的指令是否與程式碼相符，並阻擋寫死的密鑰 |
| `blind-audit` | 協調獨立審查。專案啟用之前不會運作 |
| `maintenance` | 刪除過期的暫存資料夾和已合併的工作樹 |

| 選用外掛 | 用途 |
|---|---|
| `daily-simplify` | 依據本機證據提出整理建議，唯讀 |
| `gortex` | 程式碼圖工具。會從 GitHub 下載第三方執行檔 |
| `humanizer-ko` | 修改讀起來像機器寫的韓文 |
| `impeccable` | 設計、評論和打磨使用者介面。第一次執行會下載約 22 MB 的第三方引擎，並核對 SHA-256 |
| `jev` | 把你送交判斷的文字傳給外部模型。沒有 API 金鑰也能用：依 Jev、OpenAI Decisions、小型 API 模型、已登入的訂閱制 CLI 的順序自動遞補，CLI 只用小型模型、不帶掛鉤執行一次。全都無法使用時回傳 `degraded` 結果 |
| `master-prompt` | 在每個宿主的全域指示中加入一組共用工作規則。其中一條要求在選擇 AI 模型之前，當天查證是否可用、商用授權、成本和語言適配 |
| `parallel-orchestration` | 說明如何把工作分給多個代理 |
| `task-observer` | 把反覆出現的麻煩變成技能改進 |
| `visual-briefing` | 在一頁中比較已查證的變更 |

你也可以加入自己的外掛，請見 [Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog)。

### 掛鉤

掛鉤在工作階段的固定時間點執行，所以不必靠代理記住規則。它們會把決策加入提示、縮短工具輸出，或拒絕某次呼叫。

- `verify-harness` 會阻擋把 API 金鑰、權杖或個人家目錄路徑寫進原始檔的編輯。**在 Rust 專案中，它也會阻擋撰寫 Python 檔案。**
  這個行為[可以更改](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard)。
- `verify-harness` 的 Python 掛鉤 `py-guard` 不看工作目錄，而是從要修改的檔案往上尋找，以最近的專案檔案為準。因此，Rust 儲存庫中自帶專案檔案的 Python 應用程式不會被阻擋。可以把 `~/.dotskills/py-allow.json` 中的 `mode` 設為 `off`、`rust-only`、`auto`（預設）或 `always`，也可以用 `dotskills hub serve` 頁面上的**防護規則**按鈕編輯同一個檔案。從 v2.1.0 起，同一資料夾中同時有 `Cargo.toml` 和 `pyproject.toml` 的 maturin 或 PyO3 套件也不會被阻擋。
- 在使用 hub 的專案中，`hub-workflow-guard` 會拒絕工作，直到已有議題、其規格已核准、簡報為最新，而且路徑不屬於其他議題。沒有 hub 的專案不受影響。請見[防護規則](../reference/guardrails.md)。
- `decision-memory` 會拒絕印出全部環境變數的 shell 指令，以及印出 `OPENAI_API_KEY` 這類名稱表明是機密的變數值的指令。它適用於 PowerShell、POSIX shell，以及 `node`、`bun`、`deno` 和 Python 的單行程式碼。查看變數名稱或檢查是否已設定的指令仍可使用。它用來防止失誤，不是沙箱。
- `maintenance` 只刪除乾淨、已合併且沒有人在使用的工作樹。在專案根目錄放一個空的 `.dotskills-protect` 檔案，就會對該專案停用清理。
- `dotskills hook-mode rust` 把決策掛鉤交給 Rust 引擎處理，`dotskills hook-mode js` 可以立即切回。預設是 `js`。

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
dotskills guide check --root <project>
dotskills test-affected --root <project> --base main --explain
dotskills eval-gate --base main --dry-run
```

- `map` 在本機索引中記錄每個檔案的用途。查詢最多回傳三個檔案，不必讀完整張地圖。
- `guide` 檢查 `GUIDE.md`，也就是一張不超過 3 KB 的專案說明卡。
- `test-affected` 列出一次變更可能影響的 Rust、JavaScript、TypeScript 和 Python 測試。無法確定時會選取全部測試。
- `eval-gate` 用於修改 dotskills 本身。只有提交動到掛鉤、技能、說明卡或 CLI 時，才會執行對應的測試。

## dotskills hub

hub 與不需要 API 金鑰的 `jev` 遞補機制一同在 v2.0.0 加入。v2.0.0 與 v1.x 的掛鉤、技能和 CLI 工作流程相容。
選用外掛 `jev` 有兩處刻意的行為變更：提問時沒有可用的後端，結束代碼為 0 而不是 3；遇到 `.env*` 等機密檔案時拒絕傳送，結束代碼為 2。詳見[變更紀錄](../../CHANGELOG.md)。

`dotskills hub` 是你和代理共用的本機工作區，用來管理規格和議題。規格、議題和產物清單儲存在 SQLite 中，原始檔存放在 `.dotskills/hub-artifacts/`。完整備份時，請先停止 hub，再一起複製資料庫和該資料夾。有兩種檢視方式：

- **給人看：** 一個網頁，包含規格編輯器、看板和產出物藝廊。
- **給代理看：** 目前任務的簡短提要，依 token 預算裁切。

SQLite 是唯一的資料來源，使用 WAL 模式，並以 FTS5 找出相似的規格。hub 是 Rust 引擎的一部分，不增加任何 Cargo 相依套件。不含引擎的安裝沒有這項功能。

### 開始使用 hub

在 `nodes.json` 寫下功能要遵守的規則：

```json
[
  { "kind": "Requirement", "title": "Search notes", "body": "Return matches while offline" },
  { "kind": "Invariant", "title": "Privacy", "body": "Never send note text to a server" }
]
```

建立規格和議題，認領檔案，然後讀取任務提要：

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

附上審查者提供的證據，完成議題：

```sh
dotskills hub issue move HUB-1 --to R1Review
dotskills hub brief HUB-1                      # prints the current brief_hash
dotskills hub stamp --issue HUB-1 --stage R2Pass --sha <commit> --test-cmd "npm test" --test-summary "42 passed" \
  --reviewer <reviewer-model> --author <author-model> --brief-hash <brief_hash>
dotskills hub issue move HUB-1 --to R2Pass
dotskills hub issue move HUB-1 --to Done       # also releases the claims
```

在 `http://127.0.0.1:4317/` 開啟網頁：

```sh
dotskills hub serve --port 4317
```

資料庫位於目前資料夾的 `.dotskills/hub.sqlite`，產出物放在 `.dotskills/hub-artifacts`。`init` 不會修改 `.gitignore`。如果不想提交它們，
請自行加入 `.dotskills/hub.sqlite*` 和 `.dotskills/hub-artifacts/`。除非傳入 `--root` 或 `--db`，每個 Git 工作樹都有自己的資料庫。

### 介面語言、搜尋與升級

網頁支援 English、한국어、日本語、简体中文、繁體中文、Español、Français 和 Deutsch，預設跟隨瀏覽器語言，也可以在頂端列切換。尋找相似規格時還會使用 FTS5 `trigram` 索引，因此能找到韓文、日文和中文的複合詞以及沒有空格的文字。

> **升級是單向的。** v2.0.1 或更新版本第一次開啟 `hub.sqlite` 時，會在保留資料的同時把結構從版本 1 升級到 2。之後 v2.0.0 會拒絕開啟該檔案。如需能夠退回，請在沒有任何程式使用 hub 時，先複製 `.dotskills/hub.sqlite*`。

### 指令

| 指令 | 用途 |
|---|---|
| `init` | 建立資料庫 |
| `spec create` | 用 `--title` 和 `--north-star` 建立空白規格 |
| `spec propose` | 先找出相似規格和互相矛盾的規則，再建立含節點的規格 |
| `spec revise <id>` | 儲存新版本。需要 `--note`。可加 `--title`、`--north-star`、`--add-node` 或 `--nodes-json` |
| `spec conflicts` | 列出衝突。用 `--spec`、`--status open` 或 `--status resolved` 篩選 |
| `spec resolve-conflict <id>` | 關閉衝突。需要 `--action supersede`、`keep-existing` 或 `amend`，以及 `--note`。`amend` 還需要 `--amended-text`，如果新文字仍和規則矛盾就會拒絕 |
| `spec approve <id>` | 核准規格。有未解決的規則衝突時會拒絕 |
| `spec add-node <id>` | 用 `--kind`、`--title` 和 `--body` 新增一個節點。`--immutable` 會將它鎖定 |
| `spec list`、`spec show <id>` | 檢視規格 |
| `issue create` | 需要 `--title` 和 `--goal`。另可加 `--spec`、`--parent`、`--priority`、`--assignee`、`--owns`、`--reads`、`--needs`、`--fails` 和 `--verify-cmd` |
| `issue list`、`issue show <id>` | 檢視議題。`list` 可用 `--status` 和 `--spec` 篩選 |
| `issue move <id> --to <status>` | 在狀態轉換允許且證據齊全時移動議題 |
| `issue add-constraint <id>` | 用 `--title` 和 `--body` 新增永久規則 |
| `claim` | 用 `--issue`、`--agent`、`--owns` 和 `--reads` 認領路徑。`--release` 歸還 |
| `event` | 用 `--agent`、`--kind` 和 `--summary` 新增一筆紀錄 |
| `checkpoint [<id>]` | 記下檢查點。需要 `--auto`（Git `HEAD` 和未提交檔案的名稱）或 `--note`，也可以同時使用。省略 ID 時，使用 `--agent` 指定代理的議題，或進行中最緊急的議題 |
| `stamp` | 記錄議題的審查證據 |
| `brief [<id>]` | 印出指定議題、`--agent` 指定代理的議題，或進行中最緊急議題的任務提要。ID 也可以用 `--issue` 指定，`checkpoint` 也一樣，但只能指定一次 |
| `artifact add`、`artifact list` | 儲存並列出 HTML、SVG、PNG、JPEG、WebP、JSON、Markdown 和純文字檔。`add` 需要 `--file` 和 `--title` |
| `import-linear --file <export.json>` | 從 Linear 匯出檔匯入專案、議題和留言。不發出網路請求 |
| `serve` | 啟動網頁。`--port` 預設為 4317。預設連接埠已被占用時，會改用閒置的連接埠並印出位址。用 `--port` 指定的連接埠必須是閒置的 |

- `--owns`、`--reads`、`--needs` 和 `--fails` 接受以逗號分隔的清單。在 `--owns` 和 `--reads` 中，大括號內的逗號屬於路徑，例如 `src/{a,b}.rs`。
- `--nodes-json` 和 `--add-node` 接受 JSON 或 JSON 檔案路徑。
- 使用 `--base-version` 和 `--base-nodes` 時，如果你讀取之後有人改了規格，`spec revise`、`spec approve` 和 `spec add-node` 會以 `STALE_BRIEF` 失敗。請見[同時編輯](../reference/hub.md#editing-a-spec-at-the-same-time)。
- 除了 `brief` 和 `serve`，結果都是 JSON。`--json` 會印成一行。
- 只執行 `dotskills` 或使用 `--help` 會顯示說明，結束代碼為 0。缺少子指令或引數、指令不明或選項不明時為 2。hub 操作失敗時，會把帶有 `code` 的 JSON 寫到 stderr，結束代碼為 1；缺少 hub 的必要選項（`missing_argument`）時也一樣。直接執行引擎程式時，沒有指令以 2 結束，錯誤的 hub 選項以 1 結束。請見[結束代碼](../reference/cli.md#exit-codes)。
- 議題狀態為 `Todo`、`InProgress`、`R1Review`、`R1Fix`、`R2Pass`、`Done` 或 `Canceled`。
- `import-linear` 以 Linear ID 比對專案，以識別碼比對議題。再次匯入時，只更新匯出檔中有變動的內容，其餘略過。加上 `--verify` 會把 hub 和匯出檔比對，若有差異就什麼都不儲存。不比對 `updatedAt`，因為在 hub 中編輯議題也會改變它。

### 彼此不矛盾的規格

`spec propose` 不呼叫模型，直接把提案和 hub 裡的既有內容比對：

- **`SIMILAR_FOUND`：** 最多列出五個相似規格，而且不建立任何內容。修訂其中一個，或加上 `--force-new` 重新執行。
- **`CONFLICT_DETECTED`：** 提案和既有規則矛盾。它會存成草稿，解決衝突前無法核准。

這項檢查比對關鍵字以及「禁止」「允許」這類字詞，支援英文、韓文、日文、簡體中文、繁體中文、西班牙文、法文和德文。其他語言或團隊用語
可以寫在 `DOTSKILLS_HUB_FORBID_WORDS` 和 `DOTSKILLS_HUB_ALLOW_WORDS`，以逗號分隔，也可以寫進 `hub.config.json` 的 `forbidWords` 和
`allowWords` 清單。兩處的字詞都會加入內建詞彙。檢查可能漏掉矛盾，也可能把無害的內容報出來，請查看結果。

### 壓縮後仍保留的任務提要

代理壓縮上下文時，任務細節可能在摘要中遺失。任務提要不取自摘要，而是由資料庫產生，第一行就聲明它優先於摘要：

```text
[HUB-OVER-SUMMARY] Hub structured task overrides compacted summary on any conflict
brief_hash: <64 hex digits>
```

- **預算。** 預算等於模型的上下文視窗乘以比例，比例預設為 2%。可用 `--context-window` 和 `--budget-ratio` 調整，或用 `--budget-tokens`
  直接指定 token 數。token 數以位元組數除以 4 估算。最先捨棄近期事件和產出物。目標、擁有路徑、限制、不變條件和最新檢查點即使超出預算
  也絕不捨棄或縮短。`truncated` 和 `dropped_sections` 會列出省略的內容。加上 `--strict-budget` 後，超出預算時指令會以
  `budget_too_small` 失敗。不知道上下文視窗大小時，只省略近期活動，指令照常成功。
- **格式。** 預設為 `--format compact`。`--format json` 印出純 JSON。
- 主機可能依自身的長度限制進一步縮短 CLI 任務提要。

- **過時的任務。** 議題、所引用規格的最新核准版本內容、適用規則、進度或擁有路徑一有變動，`brief_hash` 就會改變。用 `--brief-hash` 把它傳給 `issue move` 或 `stamp`，
  若任務已經改變，指令會以 `STALE_BRIEF` 失敗並回傳新的雜湊值。 草稿用 `baseVersion` 偵測編輯衝突。
- **自動加入。** 在 Claude Code 中，`project-journal` 掛鉤會在工作階段開始時和壓縮後加入任務提要。用 `DOTSKILLS_AGENT` 指定採用
  誰的任務。沒有代理名稱時，取進行中最緊急的議題。
- **檢查點。** 同一組掛鉤會在壓縮前自動記下相當於 `dotskills hub checkpoint <issue-id> --auto` 的快照（HEAD 和未提交的檔案），
  壓縮後的 `[HUB-OVER-SUMMARY]` 任務提要會還原最新的檢查點。
- **口頭決定。** 使用 hub 的專案，任務提要會附上一行提醒：對話中的決定或規則有變動時，要立刻記錄下來。
- **成本。** 掛鉤向上尋找 `.dotskills/hub.sqlite`，直到 Git 根目錄。找不到時，不會為任務提要或檢查點啟動引擎。
  設定 `DOTSKILLS_SKIP_HOOKS=1` 會關閉包含它在內的所有 dotskills 掛鉤。

### 設定

每項設定依序從環境變數、資料庫旁的 `hub.config.json` 和預設值讀取。錯誤的值會被忽略。命令列選項優先於以上各項。最後三項只用於掛鉤。

| 環境變數 | `hub.config.json` | 預設值 |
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

### hub 強制執行的規則

- **認領。** 一次認領要嘛拿到全部路徑，要嘛一個都拿不到。與其他議題擁有的路徑重疊時，會以 `claim_conflict` 拒絕。絕對路徑和 `..`
  也會被拒絕。認領只用來協調使用 hub 的代理，不會鎖住磁碟上的檔案。
- **證據。** `R2Pass` 需要一個通過的 `R2Pass` 戳記，內含提交、測試指令，以及一位不是所記作者的審查者。`Done` 需要該戳記或一個
  通過的 `DoneProof` 戳記。以最新的證據為準：提交必須真實存在於 Git 儲存庫中，審查過的內容沒有變動（`briefScopeHash`），
  而且之後沒有失敗的檢查。hub 不會執行測試。
- **永久規則。** `issue add-constraint` 新增的規則和用 `--immutable` 新增的節點不能編輯或刪除。用 `supersede` 解決衝突時，舊規則
  會保留，但標記為已被取代。
- **相依關係。** 會形成循環的 `--needs` 清單會被拒絕。

### 網頁的安全性

- 伺服器只監聽 `127.0.0.1`。`--host` 不接受其他位址，帶有外部 `Host` 標頭的請求會被拒絕。
- 沒有登入機制。本機上任何能連到該連接埠的程式都可以使用 hub。
- 每一項變更都需要 `X-Dotskills-Token` 標頭。權杖每次啟動都會重新產生。外部的 `Origin` 或 `Referer` 同樣會被拒絕。
- 請求內容上限為 2 MiB，上傳產出物時為 20 MiB。
- HTML 和 SVG 產出物以帶沙箱限制的 Content Security Policy 提供。其中的指令碼可以執行，但碰不到 hub 頁面、權杖和 API。
- 產出物檔名由伺服器決定，儲存路徑指向產出物資料夾之外時會被拒絕。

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

![不用與使用 dotskills 的比較：測試記錄減少 93.5%，建置記錄減少 94.2%，JSON 回應減少 96.1%，尋找模組減少 97.9%。對只改文件的提交，eval-gate 會略過測試。正式環境單一儲存庫中每輪 token 數減少 53% 到 60%。](../diagrams/benchmark-savings.svg)

### 不用 dotskills vs 使用 dotskills

| 工作 | 不用 dotskills | 使用 dotskills | 差異 |
|---|---|---|---:|
| 閱讀有 2 個失敗的測試記錄 | 24,957 B | `context-mode` 摘要：1,618 B | −93.5% |
| 閱讀有 1 個錯誤的建置記錄 | 15,246 B | `context-mode` 摘要：887 B | −94.2% |
| 閱讀有 1 個異常項目的 JSON 回應 | 27,332 B | `context-mode` 摘要：1,065 B | −96.1% |
| 在本儲存庫中尋找模組 | 讀完 `MODULE_MAP.md`：16,668 B，約 4,167 個 token | `map query --with-guide`：358 B，約 90 個 token，25.2 ms | −97.9% |
| 在有 10 個測試的產生專案中選擇測試 | 10 個全部執行 | `test-affected` 在只改文件時選 0 個，改一個模組選 1 個，改共用模組選 3 個 | 視變更而定 |
| 檢查只改文件的 dotskills 提交 | 每次提交都執行全部四組測試（掛鉤、技能、說明卡、CLI）：5,196.5 ms（在改了技能的提交上用 `eval-gate` 量得） | 只改了文件，`eval-gate` 略過測試：162.8 ms | −96.9% |
| 設定五個宿主 | 逐一修改各宿主的掛鉤設定 | 一次 `install`，每個設定檔最多寫入一次 | 未計時 |
| 在正式環境單一儲存庫中工作 96 天 | 每輪 446K–531K 個 token | 12 月下旬每輪 210K 個 token | −53% 到 −60%，[實地觀測](#實地測量96-天正式環境記錄) |

- **記錄。** 樣本是重複內容很多的產生資料，壓縮效果好。內容多樣的輸出不會減少這麼多。Codex 保留原始輸出，在這裡沒有節省。
- **地圖。** 大小是五次查詢的中位數，回傳結果為 115 到 505 B。時間量的是得到這個大小的那次查詢。
- **`eval-gate`。** 兩個時間都是執行 `eval-gate` 量得的，只是提交不同。5,196.5 ms 的提交改了技能，四組測試（五個測試檔）全部執行，
  相當於每次提交都完整檢查的成本。162.8 ms 的提交只改了文件，因此略過了測試。
- **測量條件。** 以 1.46.0 版在 Windows 11 x64、64 GB 記憶體、Node.js 26.15.1、Rust 1.101.0 上測量。測試選擇的數量用 1.46.1 重新統計。
  時間為中位數，會因機器而異。除最後一列外，token 數以位元組數除以 4 估算。

### `test-affected` 能略過多少

- **在產生的專案中，** 10 個測試可略過 7 到 10 個。只要有一個 JavaScript 檔案用計算出的名稱載入模組，變更任何 JavaScript 模組都會
  執行全部 10 個測試，即使變更沒有影響到那個檔案，因為這個名稱可能指向任何模組。
- **在 dotskills 本身，一個也沒有略過。** 最近 20 個提交每次都選了全部測試，因為其中有檔案用計算出的名稱載入模組。
  它寧可全部執行，也不漏掉測試。
- **在正式環境單一儲存庫中，** 略過率還沒有測量，下面的實地測量也不包含這一項。

想自己測量，請在複製下來的資料夾執行下面的指令。它需要 Rust，不會更動你的設定或記錄。全部結果請見
[Wiki](https://github.com/ChibiKit/dotskills/wiki/Benchmarks)。

```sh
node benchmarks/run-bench.mjs
```

## 實地測量（96 天正式環境記錄）

工作階段記錄來自一個大型正式環境單一儲存庫，時間從 2026 年 9 月下旬到 12 月下旬：共 96 天，10,000 多個提交，1M 多行程式碼。
每輪平均 token 數從使用 dotskills 之前的 446K–531K，降到全面平行工作的 12 月下旬的 210K，減少 53% 到 60%。

| 時期 | 每輪 token | 每工作階段輪數 | 每提交 token | 平行工作階段 | 提交 | token 總數 |
|---|---:|---:|---:|---:|---:|---:|
| 使用 dotskills 之前 | 446K–531K | — | — | — | — | — |
| 12 月上旬 | 301K | — | — | — | — | — |
| 12 月中旬 | 242K | 142 | 10.30M | 167 | 556 | 5.72B |
| 12 月下旬 | 210K | 55 | 7.48M | 479 | 734 | 5.49B |

K 表示千，M 表示百萬，B 表示十億。「—」表示沒有公布數值。

從 12 月中旬到下旬，每工作階段輪數減少 61%，每提交 token 減少 27%，token 總數減少 4%。平行工作階段增加到 2.9 倍，提交增加 32%。
`context-mode` 讓 87.3 MB 的指令輸出和測試記錄沒有進入上下文。

- **這不是受控實驗。** 數據來自實際工作，工作內容的變化和多個模型分擔工作也會影響結果。
- **沒有 11 月的資料，** 因為清理舊記錄後剩下的工作階段太少。
- **提示快取命中率** 在 12 月下旬從 98.4% 降到 95.5%，當時工作被拆成了更多平行工作階段。

## 回覆語言

dotskills 不會設定代理用什麼語言回覆。如果回覆的語言不對，請使用下面的一種方法。

### 方法 1：在指示檔加上一行

大多數情況下這樣就夠了。在所用宿主的全域指示檔加上一行：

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

### 方法 2：重複規則的個人覆蓋層

在長時間的工作階段中，代理可能又換回別的語言。本機外掛可以在每則訊息加入規則。
它放在這個儲存庫之外的資料夾中，更新不會改動它。

1. 建立 `~/.dotskills/local-plugins/reply-language/`，放入以下四個檔案。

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

   `hooks-handlers/on-prompt.mjs`，在 `RULE` 中寫你的規則

   ```js
   const RULE = "請一律以繁體中文回覆我。";
   console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: RULE } }));
   ```

2. 在 `~/.dotskills/config.json` 中登記：

   ```json
   { "version": 1, "localPlugins": [{ "name": "local/reply-language", "source": "folder" }] }
   ```

3. 執行 `dotskills install`，然後開始新的工作階段。

如果還想拒絕語言不對的回覆，請新增一個 `Stop` 掛鉤，讀取 `last_assistant_message` 並輸出
`{"decision": "block", "reason": "..."}`。請限制阻擋的次數，以免工作階段陷入迴圈。

### CLI 的輸出語言

說明、錯誤和報告預設是英文。`DOTSKILLS_LANG` 為 `ko`，或未設定該值且系統地區設定為韓文時，使用韓文。
`DOTSKILLS_LANG=en` 一律輸出英文。這項設定不會改變代理回覆的語言。請見[輸出語言](../reference/cli.md#output-language)。

### 仍依賴韓文的部分

- 大部分技能內文、掛鉤的訊息，以及安裝程式和引擎的部分輸出。
- `decision-memory` 提醒代理記錄決策時，只能辨識韓文的說法。記錄和搜尋可以使用任何語言。
  日文和中文的詞之間沒有空格，因此很少能自動找到相關決策。這時請使用 `dm.mjs search`。
- `humanizer-ko` 只修改韓文。

## 文件

以下頁面在儲存庫中，與你複製的版本一致（英文）：

| 參考頁面 | 內容 |
|---|---|
| [CLI](../reference/cli.md) | 指令、選項、結束代碼和輸出語言 |
| [Hub](../reference/hub.md) | 議題狀態、證據、同時編輯和資料庫升級 |
| [Guardrails](../reference/guardrails.md) | `hub-workflow-guard` 和 `py-guard` |
| [Troubleshooting](../reference/troubleshooting.md) | 引擎安裝、多個宿主和常見錯誤 |
| [Project cards and PR evals](../guide.md) | `GUIDE.md`、`test-affected` 和 `eval-gate` |

更多背景請見 Wiki：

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
