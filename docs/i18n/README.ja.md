<div align="center">

# dotskills

**コーディングエージェントのための、持ち運べるスキル・フック・ローカルメモリ。**<br/>
一度のインストールで 5 つのホストに対応。必須の設定はありません。

[![Release](https://img.shields.io/github/v/release/ChibiKit/dotskills?color=4f5d75)](https://github.com/ChibiKit/dotskills/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-4f5d75)](../../LICENSE)
[![Node.js 22.16+ or 24+](https://img.shields.io/badge/node-22.16%2B%20%7C%2024%2B-4f5d75)](https://nodejs.org)
[![Hosts: 5](https://img.shields.io/badge/hosts-5-ef8354)](#対応ホスト)
[![Docs: Wiki](https://img.shields.io/badge/docs-wiki-ef8354)](https://github.com/ChibiKit/dotskills/wiki)

[English](../../README.md) | [한국어](README.ko.md) | 日本語 | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md)

[クイックスタート](#クイックスタート) · [対応ホスト](#対応ホスト) · [主な機能](#主な機能) · [アーキテクチャ](#アーキテクチャ) · [Wiki](https://github.com/ChibiKit/dotskills/wiki)

</div>

![インストーラーが Claude Code、Codex CLI、Antigravity、OpenCode、Grok CLI を設定します。5 つとも共通の Node.js フックハンドラーを呼び出します。ハンドラーは context.db、モジュール地図の索引、runtime.db を持つ Rust エンジン、2 段階の決定メモリ、プロジェクト内の GUIDE.md と JOURNAL.md を使います。](../diagrams/architecture.svg)

> この文書は[英語版 README](../../README.md) の翻訳です。内容が異なる場合は英語版が正しいものとします。Wiki は英語です。

## dotskills を使う理由

コーディングエージェントは決めたことを忘れ、コンテキストをログで埋め、使い終わったワークツリーを残します。
複数のエージェントを使うなら、設定も一つずつ手作業です。dotskills はこれを手元のマシンで一度に片付け、
見つかったすべてのエージェントに適用します。

| 作業 | dotskills なし | dotskills あり |
|---|---|---|
| 長いテストログやビルドログを読む | ホスト側の上限までログがコンテキストを占めます | `context-mode` がエラーと短い要約だけを渡します。全文は既定で 48 時間、SQLite FTS5 で検索できます |
| 過去の決定を守る | 古い会話やメモを探します | `decision-memory` が 2 段階で伝えます。セッション開始時は 1 行の要約、ツールの実行前はその呼び出しに合う記録だけです。重大な記録はセッションごとに 1 回、呼び出しを止めます |
| 決定を変更する | 古い決定が何度も顔を出します | `--replaces` で古い決定を無効にし、`dm.mjs check` でまだその番号を参照している未完了のチェックリスト項目を探せます |
| 開くべきファイルを探す | モジュールの地図を全部読みます | `map query --with-guide` が最大 3 ファイルを返します。このリポジトリでは読む量が 97.9% 減りました |
| プロジェクトの目的を知る | README とコードから推測します | 3 KB 以内のカード `GUIDE.md` 1 枚に、目的、最初に見るファイル、検証方法、守るべき条件、よくある間違いをまとめます |
| 変更後のテストを選ぶ | 全部実行するか、勘で選びます | `test-affected` が変更の影響を受けうるテストを示します。確信できないときは全部を選びます |
| dotskills 自体のコミットを確認する | フック、スキル、カード、CLI のテストを毎回実行します | `eval-gate` が、コミットがそこに触れた場合だけ実行します |
| AI モデルを選ぶ | エージェントの記憶に頼ります | 任意プラグインの `master-prompt` が、その日のうちに 4 点を確認させます。提供の有無、商用ライセンス、ハードウェアと単価、言語と分野への適合です |
| Claude Code で新しいセッションを始める | 試したことを説明し直します | プロジェクトに `JOURNAL.md` があれば、フックが内容を復元します |
| プッシュ後に片付ける | マージ済みのワークツリーを手で消します | マージ済みで変更のないワークツリーだけを削除します。判断できないものは残します |
| 複数のエージェントを設定する | ホストごとにフック設定を編集します | `install` 一回で、見つかったホストを最大 5 つまですべて設定します。設定ファイルは 1 回の操作で丸ごと置き換え、`uninstall` で元に戻せます |

実測の比較は[ベンチマーク](#dotskills-なし-vs-dotskills-あり)にあります。

コアにテレメトリはなく、コアプラグインがデータを外部に送ることもありません。スキルはどの言語の指示でも動き、
[返答の言語](#返答の言語)は自分で指定できます。コマンドの出力は既定で英語です。`DOTSKILLS_LANG=ko` を指定した場合や、システムの
ロケールが韓国語の場合は韓国語になります。スキルの本文は、まだほとんどが韓国語です。

## 対応ホスト

インストーラーは手元にあるホストを検出し、ないものは飛ばします。

| 機能 | Claude Code | Codex CLI | Antigravity | OpenCode ¹ | Grok CLI |
|---|:---:|:---:|:---:|:---:|:---:|
| `context-mode` | 出力を要約に置換 | 要約を追加 ² | 出力を要約に置換 | 出力を要約に置換 | 出力を要約に置換 |
| `decision-memory` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `verify-harness` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `blind-audit` | ✅ | ✅ | ✅ | — | ✅ ³ |
| `maintenance`: プッシュ後のワークツリー | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `maintenance`: 古い一時フォルダー | ✅ | ✅ ⁴ | — | — | — |
| `project-journal`、`modular-build` | ✅ | — | — | — | — |
| 任意: 必要なときだけ使うスキル ⁵ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 任意: `parallel-orchestration` | ✅ | ✅ | — | — | — |
| 任意: `gortex` | ✅ | ✅ ⁴ | ✅ | — | — |
| 任意: `jev` | ✅ | — | ✅ | — | ✅ ³ |
| 自作プラグイン | ✅ | ✅ | ✅ | ✅ | ✅ |

¹ OpenCode のフックには既存の `opencode.json` が必要です。なければ `{}` とだけ書いたファイルを作成してください。<br/>
² Codex は元の出力を残すため、`context-mode` を使ってもコンテキストは減りません。<br/>
³ 対話セッションの Grok CLI は、信頼したフォルダーでだけフックを実行します。プロジェクトごとに一度 `/hooks-trust` を実行してください。<br/>
⁴ Codex では、これらのフックを dotskills のプラグインマーケットプレイスから入れます。`codex plugin marketplace add https://github.com/chibikit/dotskills.git` を一度実行してから、もう一度 `install` を実行してください。<br/>
⁵ `daily-simplify`、`humanizer-ko`、`impeccable`、`master-prompt`、`task-observer`、`visual-briefing`。

| プラットフォーム | 状況 | エンジン |
|---|---|---|
| Windows 11、x64 | 主な対象。テストとベンチマークはここで実行しています | ビルド済み、または Rust でビルド |
| Windows 10、x64 | Windows 11 と同じコード。個別のテストはしていません | ビルド済み、または Rust でビルド |
| macOS・Linux、x64・arm64 | コードはありますが、このリリースではテストしていません | ビルド済み、または Rust でビルド |

ファイルの場所とホストごとの制限は [Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts) にあります。

## クイックスタート

Git と Node.js が必要です。Node.js は 22.x なら 22.16 以降、それ以外は 24 以降を使ってください。23 には
`decision-memory` に必要な SQLite の全文検索がありません。インストーラーは Windows、macOS、Linux 用のビルド済みエンジンを
ダウンロードし、SHA-256 を確認します。合うものがなければ [Rust](https://rustup.rs) でビルドします。エンジンは `context-mode`、hub、
一時フォルダーの整理に必要です。ほかのコアプラグインは Node.js だけで動きます。

```sh
# Clone somewhere permanent. The installed commands refer back to this folder.
git clone https://github.com/ChibiKit/dotskills.git
cd dotskills

node scripts/cli.mjs install --dry-run   # preview, changes nothing
node scripts/cli.mjs install
node scripts/cli.mjs doctor              # check the result
```

インストールしたコマンドはこのフォルダーを参照し続けます。移動や削除をしない場所にクローンしてください。
エージェントを再起動して Git リポジトリを開けば、コアプラグインを使えます。

`~/.dotskills/bin` を `PATH` に追加すると、どのフォルダーからでもコマンドを `dotskills <command>` で実行できます。
このプログラムはエンジン本体です。エンジンをインストールできなかった場合は、代わりにクローンしたフォルダーで
`npm link` を実行してください。`context`、`tmp-clean`、`hub`、`map index`、`map query` にはネイティブエンジンが必要です。`map check` はエンジンなしでも使えます。アンインストールしても、
決定の記録、ジャーナル、設定は残ります。アンインストールの方法、アップグレード、OS 別の注意点は
[Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started) と[トラブルシューティング](../reference/troubleshooting.md)にあります。

### 指示ファイルを点検する

```sh
dotskills doctor --instructions          # 読み取り専用の点検
dotskills instructions                   # プレビューのみ。何も変更しません
dotskills instructions --only <IDs>      # ID を変えたら再実行し、新しいハッシュを使います。
dotskills instructions --apply --only <IDs> --plan <hash>
dotskills instructions --restore <ID>
```

`doctor --instructions` は、五つのホストの最上位の指示ファイルを一画面で点検します。重複、矛盾、残った記述、壊れたマーカーを表示し、何も書き込みません。全体の結果は `--json` で確認できます。

`instructions` は、標準ではプレビューのみです。適用するには、プレビューに表示された ID と計画ハッシュを指定してください。書き込む前にファイルをバックアップし、選ばなかった内容はそのまま残します。その間にファイルが変わった場合や、マーカーが壊れている場合は何も書き込みません。`--restore` には適用 ID を指定します。適用後に自分で編集したファイルは上書きしません。メッセージの言語は [CLI の出力言語](#cli-の出力言語)に従います。

## 主な機能

### v2.1.0 の新機能

- **ビルド済みエンジン。** リリースに Windows、macOS、Linux 用のエンジンが含まれます。Rust は自分でビルドするときだけ必要です。
  [エンジンのインストール](../reference/troubleshooting.md#engine-installation)を参照してください。
- **ワークフローガード。** hub を使うプロジェクトで、`hub-workflow-guard` がエージェントの作業前に四つの点を確認します。課題、承認済みの仕様、
  最新のブリーフ、パスの所有権です。ほかのプロジェクトには影響しません。[ガードレール](../reference/guardrails.md#hub-workflow-guard)を参照してください。
- **英語と韓国語の CLI。** すべてのコマンドに `--help` があります。`dotskills` だけを実行するとヘルプを表示して 0 で終わります。引数の不足、不明なコマンド、不明なオプションは 2 で終わります。
  `hub` とエンジンの直接実行には[例外](../reference/cli.md#exit-codes)があります。[CLI リファレンス](../reference/cli.md)を参照してください。
- **実在するコミットによる根拠。** `R2Pass` と `Done` には、リポジトリに実在するコミットと、現在の内容に対するレビューが必要です。
  Git リポジトリの外では、コミット ID の形式だけを確認します。[根拠](../reference/hub.md#evidence)を参照してください。

### スキル

7 つのコアプラグインは最初から有効です。9 つの任意プラグインは、必要なものだけ有効にします。

```sh
dotskills enable visual-briefing
dotskills install
```

| コアプラグイン | 役割 |
|---|---|
| `context-mode` | 長いコマンド出力をローカルに保存し、エージェントには短い要約を渡します。エンジンが必要です |
| `decision-memory` | プロジェクトの決定を記録し、有効な決定をエージェントに伝え直します |
| `project-journal` | わかったこと、行き止まり、次の作業をセッションをまたいで残します |
| `modular-build` | モジュールの地図を管理し、大きくなりすぎたファイルを知らせます。`guide check` と `map query --with-guide` は[プロジェクトカードと PR 評価](../guide.md)を参照してください |
| `verify-harness` | 文書のコマンドがコードと合っているか確認し、秘密情報のハードコードを止めます |
| `blind-audit` | 独立したレビューを取りまとめます。プロジェクトで有効にするまで動きません |
| `maintenance` | 古い一時フォルダーとマージ済みのワークツリーを削除します |

| 任意プラグイン | 役割 |
|---|---|
| `daily-simplify` | 手元の根拠から整理の候補を提案します。ファイルは変更しません |
| `gortex` | コードグラフのツール。サードパーティのバイナリを GitHub からダウンロードします |
| `humanizer-ko` | 機械が書いたような韓国語の文章を直します |
| `impeccable` | UI の設計、批評、仕上げを行います。初回に約 22 MB のサードパーティ製エンジンをダウンロードし、SHA-256 を確認します |
| `jev` | 判定を頼んだ文章を外部のモデルに送ります。API キーがなくても使えます。Jev、OpenAI Decisions、小型の API モデル、ログイン済みのサブスクリプション型 CLI の順に自動で切り替え、CLI では小型モデルをフックなしで 1 回だけ実行します。どれも使えない場合は `degraded` の結果を返します |
| `master-prompt` | 各ホストのグローバル指示ファイルに共通の作業原則を追加します。AI モデルを選ぶ前に、提供の有無、商用ライセンス、費用、言語への適合をその日に確認するという原則も含みます |
| `parallel-orchestration` | 複数のエージェントに作業を分ける方法を案内します |
| `task-observer` | 繰り返し起きる不便をスキルの改善につなげます |
| `visual-briefing` | 確認済みの変更を 1 ページで比較します |

自作のプラグインも追加できます。[Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog) をご覧ください。

### フック

フックはセッションの決まった時点で動きます。そのため、エージェントがルールを覚えているかどうかに左右されません。
プロンプトに決定を加えたり、ツールの出力を短くしたり、呼び出しを拒否したりします。

- `verify-harness` は、API キー、トークン、個人のホームパスをソースファイルに書く編集を止めます。**Rust プロジェクト内では、
  Python ファイルの作成も止めます。** この動作は
  [変更できます](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard)。
- `verify-harness` の Python フック `py-guard` は、作業フォルダーではなく、変更するファイルから上にたどって最初に見つかるプロジェクトファイルで判断します。Rust リポジトリの中でも、独自のプロジェクトファイルを持つ Python アプリは止めません。`~/.dotskills/py-allow.json` の `mode` に `off`、`rust-only`、`auto`（既定）、`always` のいずれかを指定するか、`dotskills hub serve` の画面の **ガードレール** ボタンで同じファイルを編集できます。 v2.1.0 からは、同じフォルダーに `Cargo.toml` と `pyproject.toml` を置く maturin や PyO3 のパッケージも止めません。
- `hub-workflow-guard` は、hub を使うプロジェクトで、課題があり、仕様が承認され、ブリーフが最新で、ほかの課題がパスを所有していない状態になるまで作業を拒否します。hub のないプロジェクトには影響しません。[ガードレール](../reference/guardrails.md)を参照してください。
- `decision-memory` は、すべての環境変数や、`OPENAI_API_KEY` のように名前から秘密とわかる変数の値を出力するシェルコマンドを拒否します。PowerShell、POSIX シェル、1 行で書いた `node`、`bun`、`deno`、Python のコードが対象です。名前や設定の有無を確認するコマンドはそのまま使えます。うっかりを防ぐ仕組みで、サンドボックスではありません。
- `maintenance` が削除するのは、変更がなく、マージ済みで、使われていないワークツリーだけです。プロジェクトのルートに空の
  `.dotskills-protect` ファイルを置くと、そのプロジェクトは整理の対象から外れます。
- `dotskills hook-mode rust` で決定フックの処理を Rust エンジンに切り替え、`dotskills hook-mode js` ですぐに戻せます。
  既定は `js` です。

すべてのフックとその限界は [Hooks and Guardrails](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails) にあります。

### 決定メモリ

決定は、リポジトリごとに一つあるローカルの SQLite データベースに入ります。同じリポジトリのワークツリーは記録を共有します。

```sh
dm="$HOME/.dotskills/decision-memory/scripts/dm.mjs"
# "add" prints the id of the new record. Use that id with --replaces.
node "$dm" add decision --text "Use SQLite for local state"
node "$dm" add decision --text "Use Postgres for shared state" --replaces <id>
node "$dm" search "state"
node "$dm" check
```

置き換えた決定は、検索にも要約にもプロンプトにも出なくなります。フックは記録を 2 段階で使います。

1. セッション開始時には、番号と 1 行の要約だけの一覧を 2 KB 以内で渡します。
2. ツールの実行前には、スコープが一致する記録だけを使います。重大なもの、セキュリティに関わるもの、破壊的な操作に関するものは、
   セッションごとに 1 回だけ呼び出しを止めます。それ以外はコンテキストに追加します。

等級とスコープは `--grade destructive --scope "git push"` のように指定します。プロンプトごとに関連する決定を加える動作は変わりません。
日本語の文は単語の間に空白がないため、関連する決定が自動で見つかることはまれです。その場合は `dm.mjs search` を使ってください。

### コンテキストモード

コマンドの出力が約 8 KB 以上になると、`context-mode` が全文をローカルの SQLite FTS5 インデックスに保存します。
エージェントにはエラー、要約、`run_id` が届き、残りは必要なときに検索します。

```sh
dotskills context search --run <run_id> "TypeError"
dotskills context stats
```

どちらも使い方は
[Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode) にあります。

### プロジェクトの地図とテストの選択

エージェントが読むコードと実行するテストを減らすためのコマンドです。有効化は不要で、頼んでいないことは実行しません。

```sh
dotskills map index
dotskills map query hook bridge --with-guide
dotskills guide check --root <project>
dotskills test-affected --root <project> --base main --explain
dotskills eval-gate --base main --dry-run
```

- `map` は各ファイルの役割をローカルの索引に保存します。検索すると、地図全体ではなく最大 3 ファイルだけを返します。
- `guide` は、プロジェクトを説明する 3 KB 以内のカード `GUIDE.md` を検査します。
- `test-affected` は、変更が影響しうる Rust、JavaScript、TypeScript、Python のテストを表示します。確信が持てないときは全テストを選びます。
- `eval-gate` は dotskills 自体を変更するときに使います。コミットがフック、スキル、カード、CLI に触れた場合だけ、そのテストを実行します。

## dotskills hub

API キーなしで使える `jev` のフォールバックとともに v2.0.0 で追加されました。v2.0.0 は v1.x のフック、スキル、CLI のワークフローと
互換性があります。ただし、任意プラグイン `jev` の動作を意図的に二つ変えました。質問に答えるバックエンドがない場合は終了コード 3 ではなく 0 で
終了し、`.env*` などの秘密ファイルは送らずに終了コード 2 で拒否します。詳しくは[変更履歴](../../CHANGELOG.md)をご覧ください。

`dotskills hub` は、仕様と課題を人とエージェントが一緒に扱うローカルの作業場所です。
仕様、課題、成果物の一覧は SQLite に、原本は `.dotskills/hub-artifacts/` に保存します。完全なバックアップには hub を停止し、データベースとこのフォルダーを一緒にコピーします。表示は二通りあります。


- **人向け:** 仕様エディター、ボード、成果物ギャラリーを備えた Web ページです。
- **エージェント向け:** いまの作業をトークン予算内にまとめた短いブリーフです。

正となるデータは SQLite だけです。WAL モードで動き、似た仕様を探すときは FTS5 を使います。hub は Rust エンジンの一部で、
Cargo の依存関係は増えません。エンジンなしでインストールした場合は使えません。

### hub を始める

機能が守るべきルールを `nodes.json` に書きます。

```json
[
  { "kind": "Requirement", "title": "Search notes", "body": "Return matches while offline" },
  { "kind": "Invariant", "title": "Privacy", "body": "Never send note text to a server" }
]
```

仕様と課題を作り、ファイルを確保してからブリーフを読みます。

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

レビュー担当の確認結果を記録して完了にします。

```sh
dotskills hub issue move HUB-1 --to R1Review
dotskills hub brief HUB-1                      # prints the current brief_hash
dotskills hub stamp --issue HUB-1 --stage R2Pass --sha <commit> --test-cmd "npm test" --test-summary "42 passed" \
  --reviewer <reviewer-model> --author <author-model> --brief-hash <brief_hash>
dotskills hub issue move HUB-1 --to R2Pass
dotskills hub issue move HUB-1 --to Done       # also releases the claims
```

Web ページは `http://127.0.0.1:4317/` で開きます。

```sh
dotskills hub serve --port 4317
```

データベースは現在のフォルダーの `.dotskills/hub.sqlite`、成果物は `.dotskills/hub-artifacts` に置かれます。`init` は `.gitignore` を
変更しません。コミットしたくない場合は `.dotskills/hub.sqlite*` と `.dotskills/hub-artifacts/` を追加してください。
`--root` か `--db` を指定しない限り、Git のワークツリーごとに別のデータベースになります。

### 表示言語、検索、アップグレード

Web ページは English、한국어、日本語、简体中文、繁體中文、Español、Français、Deutsch に対応しています。ブラウザーの言語に合わせて表示し、上部のバーで変更できます。似た仕様の検索では FTS5 の `trigram` 索引も使うため、韓国語、日本語、中国語の複合語や分かち書きのない文章も見つかります。

> **アップグレードは一方通行です。** v2.0.1 以降が `hub.sqlite` を初めて開くと、データを保ったままスキーマをバージョン 1 から 2 に上げます。それ以降、v2.0.0 はこのファイルを開くことを拒否します。元に戻せるようにするには、hub を使う処理がないときに、先に `.dotskills/hub.sqlite*` をコピーしてください。

### コマンド

| コマンド | 役割 |
|---|---|
| `init` | データベースを作ります |
| `spec create` | `--title` と `--north-star` から空の仕様を作ります |
| `spec propose` | 似た仕様と矛盾するルールを調べてから、ノード付きの仕様を作ります |
| `spec revise <id>` | 新しい版を保存します。`--note` が必要です。`--title`、`--north-star`、`--add-node`、`--nodes-json` を指定できます |
| `spec conflicts` | 矛盾の一覧を表示します。`--spec`、`--status open`、`--status resolved` で絞り込めます |
| `spec resolve-conflict <id>` | 矛盾を解消します。`--action supersede`、`keep-existing`、`amend` のいずれかと `--note` が必要です。`amend` には `--amended-text` も必要で、新しい文がまだルールと矛盾する場合は拒否します |
| `spec approve <id>` | 仕様を承認します。未解消のルールの矛盾があると拒否します |
| `spec add-node <id>` | `--kind`、`--title`、`--body` でノードを一つ追加します。`--immutable` を付けると固定されます |
| `spec list`、`spec show <id>` | 仕様を表示します |
| `issue create` | `--title` と `--goal` が必要です。`--spec`、`--parent`、`--priority`、`--assignee`、`--owns`、`--reads`、`--needs`、`--fails`、`--verify-cmd` も指定できます |
| `issue list`、`issue show <id>` | 課題を表示します。`list` は `--status` と `--spec` で絞り込めます |
| `issue move <id> --to <status>` | 許可された遷移で根拠がそろっていれば、課題を移動します |
| `issue add-constraint <id>` | `--title` と `--body` で恒久ルールを追加します |
| `claim` | `--issue`、`--agent`、`--owns`、`--reads` でパスを確保します。`--release` で解放します |
| `event` | `--agent`、`--kind`、`--summary` でログを 1 件追加します |
| `checkpoint [<id>]` | チェックポイントを残します。`--auto`（Git の `HEAD` と未コミットのファイル名）か `--note` が必要で、両方も指定できます。ID を省略すると、`--agent` で指定したエージェントの課題、または進行中で最も急ぐ課題に残します |
| `stamp` | 課題のレビュー根拠を記録します |
| `brief [<id>]` | 指定した課題、`--agent` で指定したエージェントの課題、または進行中で最も急ぐ課題のブリーフを出力します。ID は `checkpoint` と同じく `--issue` でも指定できますが、指定は一度だけです |
| `artifact add`、`artifact list` | HTML、SVG、PNG、JPEG、WebP、JSON、Markdown、プレーンテキストを保存して一覧表示します。`add` には `--file` と `--title` が必要です |
| `import-linear --file <export.json>` | Linear のエクスポートファイルからプロジェクト、課題、コメントを取り込みます。ネットワーク通信はしません |
| `serve` | Web ページを起動します。`--port` の既定は 4317 です。既定のポートが使用中なら空いているポートで開き、アドレスを表示します。`--port` で指定したポートは空いている必要があります |

- `--owns`、`--reads`、`--needs`、`--fails` はカンマ区切りで複数指定します。`--owns` と `--reads` では、`src/{a,b}.rs` のような波かっこ内のカンマはパスの一部として扱います。
- `--nodes-json` と `--add-node` には JSON か JSON ファイルのパスを渡します。
- `--base-version` と `--base-nodes` を指定すると、読んだ後にほかの人が仕様を変えていた場合、`spec revise`、`spec approve`、`spec add-node` は `STALE_BRIEF` で失敗します。[同時編集](../reference/hub.md#editing-a-spec-at-the-same-time)を参照してください。
- `brief`、`serve` 以外の結果は JSON です。`--json` を付けると 1 行で出力します。
- `dotskills` だけの実行と `--help` は、ヘルプを表示して 0 で終わります。サブコマンドや引数が足りない場合、コマンドやオプションが不明な場合は 2 で終わります。hub の操作が失敗すると、`code` を持つ JSON を stderr に出し、1 で終わります。hub の必須オプションが足りない場合（`missing_argument`）も同じです。エンジンの実行ファイルを直接呼ぶと、コマンドなしでは 2、誤った hub のオプションでは 1 で終わります。[終了コード](../reference/cli.md#exit-codes)を参照してください。
- 課題の状態は `Todo`、`InProgress`、`R1Review`、`R1Fix`、`R2Pass`、`Done`、`Canceled` のいずれかです。
- `import-linear` はプロジェクトを Linear の ID で、課題を識別子で照合します。もう一度取り込むと、エクスポートで変わった項目だけを更新し、残りは飛ばします。`--verify` を付けると hub をエクスポートと比較し、違いがあれば何も保存しません。`updatedAt` は hub で課題を編集しても変わるため、比較しません。

### 互いに矛盾しない仕様

`spec propose` はモデルを呼ばずに、提案を hub の既存内容と比較します。

- **`SIMILAR_FOUND`:** 似た仕様を最大 5 件示し、何も作りません。そのどれかを改訂するか、`--force-new` を付けて再実行します。
- **`CONFLICT_DETECTED`:** 提案が既存のルールと矛盾しています。下書きとして保存されますが、矛盾を解消するまで承認できません。

この検査は、キーワードと「禁止」「許可」といった語を比べます。英語、韓国語、日本語、中国語（簡体字と繁体字）、スペイン語、フランス語、
ドイツ語に対応しています。ほかの言語やチーム独自の語は、`DOTSKILLS_HUB_FORBID_WORDS` と `DOTSKILLS_HUB_ALLOW_WORDS` にカンマ区切りで
指定するか、`hub.config.json` の `forbidWords` と `allowWords` に並べます。両方の語が標準の語彙に加わります。矛盾を見落としたり、
問題のないものを指摘したりすることがあるので、結果は目を通してください。

### 圧縮しても残るブリーフ

エージェントがコンテキストを圧縮すると、作業の細部が要約から抜けることがあります。ブリーフは要約ではなくデータベースから作り、
1 行目に要約より優先すると明記します。

```text
[HUB-OVER-SUMMARY] Hub structured task overrides compacted summary on any conflict
brief_hash: <64 hex digits>
```

- **予算。** モデルのコンテキストサイズに比率を掛けて決めます。比率の既定は 2% です。`--context-window` と `--budget-ratio` で変更するか、
  `--budget-tokens` でトークン数を直接指定します。トークン数はバイト数を 4 で割って見積もります。最近のイベントと成果物から先に
  省きます。目標、所有パス、制約、不変条件、最新のチェックポイントは、予算を超えても省略も短縮もしません。省いた内容は `truncated` と
  `dropped_sections` に出ます。`--strict-budget` を付けると、予算を超えたときに `budget_too_small` で失敗します。コンテキストサイズが
  不明な場合は、最近の活動だけを省いて通常どおり出力します。
- **形式。** 既定は `--format compact` です。`--format json` は素の JSON を出力します。
- ホスト側の上限で CLI のブリーフがさらに短くなる場合があります。

- **古くなった作業。** 課題、参照する仕様の最新承認版の内容、適用されるルール、進捗、所有パスが変わると `brief_hash` も変わります。`issue move` や `stamp` に `--brief-hash` で
  渡すと、作業が変わっていた場合は `STALE_BRIEF` で失敗し、新しいハッシュを返します。 下書きの編集競合は `baseVersion` で検出します。
- **自動。** Claude Code では、`project-journal` のフックがセッション開始時と圧縮後にブリーフを追加します。誰の作業を使うかは
  `DOTSKILLS_AGENT` で指定します。エージェント名がなければ、進行中で最も急ぐ課題になります。
- **チェックポイント。** 同じフックが圧縮の直前に `dotskills hub checkpoint <issue-id> --auto` にあたるスナップショット（HEAD と
  未コミットのファイル）を自動で残し、圧縮直後の `[HUB-OVER-SUMMARY]` ブリーフが最新のチェックポイントを復元します。
- **口頭の決定。** hub を使うプロジェクトのブリーフには、会話で決定やルールが変わったらすぐ記録するよう促す 1 行が付きます。
- **コスト。** フックは Git ルートまで `.dotskills/hub.sqlite` を探します。見つからなければブリーフやチェックポイント用のエンジンを起動しません。
  `DOTSKILLS_SKIP_HOOKS=1` を設定すると、このフックを含むすべての dotskills フックが無効になります。

### 設定

設定は環境変数、データベースの隣の `hub.config.json`、既定値の順に探します。誤った値は無視します。コマンドラインのオプションは
これらより優先します。最後の三つはフックだけに適用されます。

| 環境変数 | `hub.config.json` | 既定値 |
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

### hub が強制するルール

- **確保。** 指定したパスはすべて確保できるか、一つも確保できないかのどちらかです。別の課題が所有するパスと重なる所有パスは
  `claim_conflict` で拒否します。絶対パスと `..` も拒否します。確保は hub を使うエージェント同士の調整用で、ディスク上のファイルは
  ロックしません。
- **根拠。** `R2Pass` には、コミット、テストコマンド、作成者として記録された人とは別のレビュー担当を含む、合格の `R2Pass` スタンプが
  必要です。`Done` にはそのスタンプか、合格の `DoneProof` スタンプが必要です。判断には最新の根拠を使います。コミットが Git リポジトリに
  実在し、レビューした内容が変わっておらず（`briefScopeHash`）、その後に失敗した検査がないことが条件です。hub はテストを実行しません。
- **恒久ルール。** `issue add-constraint` のルールと `--immutable` で追加したノードは、編集も削除もできません。`supersede` で矛盾を
  解消すると、古いルールは残り、置き換え済みと記録されます。
- **依存関係。** 循環が生じる `--needs` の指定は拒否します。

### Web ページのセキュリティ

- サーバーは `127.0.0.1` だけで待ち受けます。`--host` はほかのアドレスを受け付けず、別の `Host` ヘッダーを持つリクエストは拒否します。
- ログインはありません。このコンピューターでそのポートに接続できるプログラムは、すべて hub を使えます。
- 変更にはすべて `X-Dotskills-Token` ヘッダーが必要です。トークンは起動のたびに変わります。外部の `Origin` や `Referer` も拒否します。
- リクエスト本文の上限は 2 MiB、成果物のアップロードは 20 MiB です。
- HTML と SVG の成果物は、サンドボックス化する Content Security Policy を付けて配信します。スクリプトは動きますが、hub のページ、
  トークン、API には届きません。
- 成果物のファイル名はサーバーが決めます。保存先が成果物フォルダーの外を指す場合は拒否します。

## アーキテクチャ

```mermaid
flowchart LR
    agent["エージェント<br/>(5 ホスト)"] -->|"セッション・プロンプト・<br/>ツール・終了イベント"| hooks["フックハンドラー<br/>Node.js"]
    hooks -->|"長い出力"| engine["エンジン<br/>Rust"]
    engine --> context[("context.db<br/>SQLite FTS5")]
    hooks -->|"決定"| decisions[("decision-memory<br/>SQLite")]
    hooks -->|"わかったこと"| journal["JOURNAL.md"]
    hooks -->|"要約、関連する決定、<br/>または拒否"| agent
```

エンジン、2 つのデータベース、設定、インストーラーの状態は `~/.dotskills` にあります。ジャーナルは各リポジトリの中に残ります。
詳しくは [Architecture](https://github.com/ChibiKit/dotskills/wiki/Architecture) をご覧ください。

## おすすめの構成

レベル 1 から始めてください。レビューされなかったミスや待ち時間の負担が、エージェントを増やすコストを上回ったら次に進みます。

1. **エージェント 1 つ。** コアプラグインを使う 1 つのエージェントです。`install` だけでこの状態になります。
2. **実装者とブラインドレビュアー。** 新しく開いた 2 つ目のセッションが、最初のセッションの考えを知らずに差分をレビューします。
   2 ラウンドで止めます。`blind-audit` でこの手順を強制できます。
3. **3 層。** あなたが話す相手は 1 つのコーディネーターです。独立した領域ごとにオーケストレーターがいて、ワーカーは別々のワークツリーで作業し、
   レビュアーはラウンドごとに新しくします。dotskills は進め方を案内するだけで、エージェントを起動しません。

![ユーザーはコーディネーターと話します。コーディネーターは領域ごとのオーケストレーターに作業を割り当て、オーケストレーターは分離したワークツリーでワーカーを動かし、差分を毎回新しいブラインドレビュアーに送ります。](../diagrams/orchestration-3layer.svg)

| レベル | 実測 | 期待できる効果（未測定） |
|---|---|---|
| 1. エージェント 1 つ | 生成したサンプル 3 件でバイト数が 93.5〜96.1% 減少（Codex を除く）。保護した 100 フォルダーの誤削除は 0 件 | 作業に使えるコンテキストが増え、説明のし直しが減ります |
| 2. ブラインドレビュアー | ベンチマークなし | マージ前に問題を見つけられます。レビューには追加のトークンと時間がかかります |
| 3. 3 層 | ベンチマークなし | 独立した作業が待たずに並行して進みます。合計トークンはたいてい増えます |

## ベンチマーク

![dotskills なしとありの比較。テストログは 93.5%、ビルドログは 94.2%、JSON レスポンスは 96.1%、モジュール探しは 97.9% 減りました。eval-gate は文書だけのコミットでテストを省略します。本番モノレポのターンあたりトークンは 53～60% 減りました。](../diagrams/benchmark-savings.svg)

### dotskills なし vs dotskills あり

| 作業 | dotskills なし | dotskills あり | 差 |
|---|---|---|---:|
| 失敗 2 件のテストログを読む | 24,957 B | `context-mode` の要約：1,618 B | −93.5% |
| エラー 1 件のビルドログを読む | 15,246 B | `context-mode` の要約：887 B | −94.2% |
| 異常な項目 1 件の JSON レスポンスを読む | 27,332 B | `context-mode` の要約：1,065 B | −96.1% |
| このリポジトリでモジュールを探す | `MODULE_MAP.md` を全部読む：16,668 B、約 4,167 トークン | `map query --with-guide`：358 B、約 90 トークン、25.2 ms | −97.9% |
| テスト 10 件の生成プロジェクトでテストを選ぶ | 10 件すべてを実行 | `test-affected` は文書だけなら 0 件、モジュール 1 つなら 1 件、共有モジュールなら 3 件を選びます | 変更内容による |
| 文書だけを変えた dotskills のコミットを確認する | コミットのたびに 4 組のテスト（フック、スキル、カード、CLI）をすべて実行：5,196.5 ms（スキルを変えたコミットで `eval-gate` を測った値） | 文書だけの変更なので `eval-gate` が省略：162.8 ms | −96.9% |
| 5 つのホストを設定する | ホストごとにフック設定を編集 | `install` 1 回。各設定ファイルへの書き込みは最大 1 回です | 時間は未計測 |
| 本番モノレポでの 96 日間の作業 | ターンあたり 446K–531K トークン | 12 月下旬はターンあたり 210K トークン | −53%～−60%、[実地の観測値](#実地測定96-日間の本番ログ) |

- **ログ。** サンプルは繰り返しの多い生成データなので、よく縮みます。内容が多様な出力ではここまで縮みません。Codex は元の出力を残すため、
  ここでの削減はありません。
- **地図。** サイズは 5 つの検索の中央値で、結果は 115～505 B でした。時間は、そのサイズになった検索を測った値です。
- **`eval-gate`。** どちらも `eval-gate` を実行した時間で、コミットが異なります。5,196.5 ms はスキルが変わり、4 組のテスト（テストファイル
  5 個）をすべて実行した時間です。毎コミットすべて確認する場合のコストにあたります。162.8 ms は文書だけが変わり、省略した時間です。
- **測定条件。** 1.46.0 を Windows 11 x64、RAM 64 GB、Node.js 26.15.1、Rust 1.101.0 で測定しました。テスト選択の件数は 1.46.1 で
  数え直しました。時間は中央値で、マシンによって変わります。トークン数は、最後の行を除き、バイト数を 4 で割った推定値です。

### `test-affected` が省くテスト

- **生成プロジェクトでは、** 10 件のうち 7～10 件を省きます。名前を計算してモジュールを読み込む JavaScript ファイルが 1 つでもあると、
  変更がそのファイルに届かなくても、JavaScript モジュールの変更では 10 件すべてを実行します。その名前はどのモジュールにもなりうるためです。
- **dotskills 自体では、何も省きません。** 直近 20 コミットのすべてで全テストを選びました。名前を計算してモジュールを読み込むファイルが
  あるためです。テストを見落とすくらいなら、全部を実行します。
- **本番モノレポでは、** 省略率をまだ測っていません。下の実地測定にも含まれていません。

自分で測るには、クローンしたフォルダーで次のコマンドを実行します。Rust が必要で、手元の設定や記録には触れません。
すべての結果は [Wiki](https://github.com/ChibiKit/dotskills/wiki/Benchmarks) にあります。

```sh
node benchmarks/run-bench.mjs
```

## 実地測定（96 日間の本番ログ）

2026 年 9 月下旬から 12 月下旬まで、大規模な本番モノレポで記録したセッションログです。期間は 96 日、コミットは 10,000 件以上、
コードは 1M 行以上です。ターンあたりの平均トークンは、dotskills 導入前の 446K–531K から、並列作業を本格化した 12 月下旬の 210K まで、
53～60% 減りました。

| 期間 | ターンあたりトークン | セッションあたりターン | コミットあたりトークン | 並列セッション | コミット | 総トークン |
|---|---:|---:|---:|---:|---:|---:|
| dotskills 導入前 | 446K–531K | — | — | — | — | — |
| 12 月上旬 | 301K | — | — | — | — | — |
| 12 月中旬 | 242K | 142 | 10.30M | 167 | 556 | 5.72B |
| 12 月下旬 | 210K | 55 | 7.48M | 479 | 734 | 5.49B |

K は千、M は百万、B は十億です。「—」は公表した値がないことを示します。

12 月中旬から下旬にかけて、セッションあたりのターンは 61%、コミットあたりのトークンは 27%、総トークンは 4% 減りました。並列セッションは
2.9 倍、コミットは 32% 増えました。`context-mode` により、87.3 MB のコマンド出力とテストログがコンテキストに入らずに済みました。

- **統制された実験ではありません。** 実際の作業で観測した値なので、作業内容の変化や複数モデルの使い分けも影響しています。
- **11 月はありません。** 古いログを整理した結果、残ったセッションが少なすぎたためです。
- **プロンプトキャッシュのヒット率は、** 作業をより多くの並列セッションに分けた 12 月下旬に 98.4% から 95.5% に下がりました。

## 返答の言語

dotskills はエージェントが返答する言語を決めません。別の言語で返ってくる場合は、次のどちらかを使ってください。

### 方法 1：指示ファイルに 1 行追加する

ほとんどの場合はこれで足ります。使っているホストのグローバル指示ファイルに 1 行追加してください。

| ホスト | ファイル |
|---|---|
| Claude Code | `~/.claude/CLAUDE.md` |
| Codex CLI | `~/.codex/AGENTS.md` |
| Antigravity | `~/.gemini/GEMINI.md` |
| OpenCode | `~/.config/opencode/AGENTS.md` |
| Grok CLI | `~/.grok/AGENTS.md` |

```text
返答は必ず日本語の丁寧語（です・ます調）で書いてください。コード、コマンド、パス、識別子は原文のまま残してください。
```

### 方法 2：ルールを繰り返す個人用オーバーレイ

長いセッションでは、エージェントの返答が別の言語に戻ることがあります。ローカルプラグインを使うと、メッセージごとにルールを
加えられます。プラグインはこのリポジトリの外にあるデータフォルダーに置くので、更新しても変わりません。

1. `~/.dotskills/local-plugins/reply-language/` を作り、次の四つのファイルを置きます。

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

   `hooks-handlers/on-prompt.mjs`。`RULE` に自分のルールを書きます。

   ```js
   const RULE = "返答は必ず日本語の丁寧語（です・ます調）で書いてください。";
   console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: RULE } }));
   ```

2. `~/.dotskills/config.json` に登録します。

   ```json
   { "version": 1, "localPlugins": [{ "name": "local/reply-language", "source": "folder" }] }
   ```

3. `dotskills install` を実行し、新しいセッションを始めます。

別の言語の返答を拒否するには、`last_assistant_message` を読んで `{"decision": "block", "reason": "..."}` を出力する `Stop` フックを
追加します。セッションが繰り返し続けないよう、止める回数に上限を設けてください。

### CLI の出力言語

ヘルプ、エラー、レポートは既定で英語です。`DOTSKILLS_LANG` が `ko` の場合、またはこの値がなくシステムのロケールが韓国語の場合は、
韓国語になります。`DOTSKILLS_LANG=en` なら常に英語です。この設定はエージェントの返答の言語を変えません。
[出力言語](../reference/cli.md#output-language)を参照してください。

### まだ韓国語に依存している部分

- スキル本文の大部分、フックのメッセージ、インストーラーとエンジンの一部の出力。
- `decision-memory` が決定の記録をエージェントに促す機能は、韓国語の表現だけを認識します。記録と検索はどの言語でも使えます。
  日本語と中国語は単語の間に空白がないため、関連する決定が自動で見つかることはまれです。その場合は `dm.mjs search` を使ってください。
- `humanizer-ko` は韓国語の文章だけを直します。

## ドキュメント

次のページはリポジトリに含まれ、クローンしたバージョンと内容が一致します（英語）。

| リファレンス | 内容 |
|---|---|
| [CLI](../reference/cli.md) | コマンド、オプション、終了コード、出力言語 |
| [Hub](../reference/hub.md) | 課題の状態、根拠、同時編集、データベースのアップグレード |
| [Guardrails](../reference/guardrails.md) | `hub-workflow-guard` と `py-guard` |
| [Troubleshooting](../reference/troubleshooting.md) | エンジンのインストール、複数のホスト、よくあるエラー |
| [Project cards and PR evals](../guide.md) | `GUIDE.md`、`test-affected`、`eval-gate` |

詳しい背景は Wiki にあります。

| Wiki のページ | 内容 |
|---|---|
| [Home](https://github.com/ChibiKit/dotskills/wiki) | 全体の案内と読む順番 |
| [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started) | OS 別のインストール、アップグレード、アンインストール |
| [Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts) | ホストごとのインストール先と制限 |
| [CLI Reference](https://github.com/ChibiKit/dotskills/wiki/CLI-Reference) | コマンド、オプション、終了コード、設定 |
| [Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog) | 16 個のプラグインと自作の方法 |
| [Hooks and Guardrails](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails) | フックのイベント、ブロックのルール、プロジェクトの保護 |
| [Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode) | 決定の記録と、保存した出力の検索 |
| [Architecture](https://github.com/ChibiKit/dotskills/wiki/Architecture) | 構成要素、データの流れ、安全のルール |
| [Benchmarks](https://github.com/ChibiKit/dotskills/wiki/Benchmarks) | 実測の比較、測定条件、コマンド |
| [Troubleshooting and FAQ](https://github.com/ChibiKit/dotskills/wiki/Troubleshooting-and-FAQ) | 問題の調べ方と既知の制限 |
| [Contributing](https://github.com/ChibiKit/dotskills/wiki/Contributing) | テスト、慣例、翻訳のルール |

## コントリビュート

大きな変更は、始める前に Issue を立ててください。プルリクエストにはテストが必要です。送る前に次のコマンドを実行し、
フィクスチャには架空のパスと名前を使ってください。

```sh
node scripts/test-all.mjs
cargo test --locked --manifest-path engine/Cargo.toml
```

翻訳の直し方は[コントリビューションガイド](https://github.com/ChibiKit/dotskills/wiki/Contributing#translations)にあります。

## ライセンス

[MIT](../../LICENSE)。サードパーティの素材はそれぞれのライセンスに従い、[NOTICE](../../NOTICE) に記載しています。SVG の図は
[diagram-design](https://github.com/cathrynlavery/diagram-design)（MIT）のスタイルルールに従っています。
