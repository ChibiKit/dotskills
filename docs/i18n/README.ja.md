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

![インストーラーが Claude Code、Codex CLI、Antigravity、OpenCode、Grok CLI を設定します。5 つとも共通の Node.js フックハンドラーを呼び出し、ハンドラーは SQLite FTS5 ストアを持つ Rust エンジンを使い、決定メモリを読みます。](../diagrams/architecture.svg)

> この文書は[英語版 README](../../README.md) の翻訳です。内容が異なる場合は英語版が正しいものとします。Wiki は英語です。

## dotskills を使う理由

コーディングエージェントは決めたことを忘れ、コンテキストをログで埋め、使い終わったワークツリーを残します。
複数のエージェントを使うなら、設定も一つずつ手作業です。dotskills はこれを手元のマシンで一度に片付け、
見つかったすべてのエージェントに適用します。

| 作業 | 導入前 | 導入後 |
|---|---|---|
| 長いテストログやビルドログを読む | ホスト側の上限までログがコンテキストを占めます | エージェントにはエラーと短い要約だけが届きます。全文は保存期間内（既定では 48 時間）に検索できます |
| 過去の決定を思い出す | 古い会話やメモを探します | 関連する決定がプロンプトに追加されます |
| 決定を変更する | 古い決定が何度も顔を出します | `--replaces` で古い決定を無効にし、`dm.mjs check` でまだその番号を参照している未完了のチェックリスト項目を探せます |
| Claude Code で新しいセッションを始める | 試したことを説明し直します | プロジェクトに `JOURNAL.md` があれば、フックが内容を復元します |
| プッシュ後に片付ける | マージ済みのワークツリーを手で消します | マージ済みで変更のないワークツリーだけを削除します。判断できないものは残します |
| 複数のエージェントを設定する | ホストごとにフック設定を編集します | `install` 一回で見つかったホストをすべて設定し、`uninstall` で元に戻せます |

コアにテレメトリはなく、コアプラグインがデータを外部に送ることもありません。スキルの本文とコマンドの出力は、現在ほとんどが韓国語です。
スキルはどの言語の指示でも動き、[返答の言語](#返答の言語)は自分で指定できます。

## 対応ホスト

インストーラーは手元にあるホストを検出し、ないものは飛ばします。

| 機能 | Claude Code | Codex CLI | Antigravity | OpenCode ¹ | Grok CLI |
|---|:---:|:---:|:---:|:---:|:---:|
| `context-mode` | 出力を要約に置換 | 要約を追加 ² | 出力を要約に置換 | 出力を要約に置換 | 出力を要約に置換 |
| `decision-memory` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `verify-harness` | ✅ | ✅ | ✅ | スキルのみ | ✅ ³ |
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
| Windows 11、x64 | 主な対象。テストとベンチマークはここで実行しています | Rust でビルド |
| Windows 10、x64 | Windows 11 と同じコード。個別のテストはしていません | Rust でビルド |
| macOS・Linux、x64・arm64 | コードはありますが、このリリースではテストしていません | Rust でビルド |

ファイルの場所とホストごとの制限は [Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts) にあります。

## クイックスタート

Git と Node.js が必要です。Node.js は 22.x なら 22.16 以降、それ以外は 24 以降を使ってください。23 には
`decision-memory` に必要な SQLite の全文検索がありません。`context-mode` と一時フォルダーの整理も使う場合は
[Rust](https://rustup.rs) も入れてください。ビルド済みのエンジンはまだ配布していないため、インストーラーが手元でビルドします。
ほかのコアプラグインは Node.js だけで動きます。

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

`node scripts/cli.mjs` の代わりに `dotskills` と打つには、`~/.dotskills/bin` を `PATH` に追加します。このプログラムはエンジン本体なので、
インストール時に Rust があった場合にだけ置かれます。`dotskills uninstall` はインストールを元に戻し、決定の記録、
ジャーナル、設定は残します。アップグレードと OS 別の注意点は
[Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started) にあります。

## 主な機能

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
| `modular-build` | モジュールの地図を管理し、大きくなりすぎたファイルを知らせます |
| `verify-harness` | 文書のコマンドがコードと合っているか確認し、秘密情報のハードコードを止めます |
| `blind-audit` | 独立したレビューを取りまとめます。プロジェクトで有効にするまで動きません |
| `maintenance` | 古い一時フォルダーとマージ済みのワークツリーを削除します |

| 任意プラグイン | 役割 |
|---|---|
| `daily-simplify` | 手元の根拠から整理の候補を提案します。ファイルは変更しません |
| `gortex` | コードグラフのツール。サードパーティのバイナリを GitHub からダウンロードします |
| `humanizer-ko` | 機械が書いたような韓国語の文章を直します |
| `impeccable` | UI の設計、批評、仕上げを行います。初回に約 22 MB のサードパーティ製エンジンをダウンロードし、SHA-256 を確認します |
| `jev` | 判定を頼んだ文章を外部 API に送ります。自分のキーが必要です |
| `master-prompt` | 各ホストのグローバル指示ファイルに共通の作業原則を追加します |
| `parallel-orchestration` | 複数のエージェントに作業を分ける方法を案内します |
| `task-observer` | 繰り返し起きる不便をスキルの改善につなげます |
| `visual-briefing` | 確認済みの変更を 1 ページで比較します |

自作のプラグインも追加できます。[Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog) をご覧ください。

### フック

フックはセッションの決まった時点で動きます。そのため、エージェントがルールを覚えているかどうかに左右されません。
プロンプトに決定を加えたり、ツールの出力を短くしたり、呼び出しを拒否したりします。

- `verify-harness` は、API キー、トークン、個人のホームパスをソースファイルに書く編集を止めます。**Python プロジェクト以外では、
  Python ファイルの作成も止めます。** この動作は
  [変更できます](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard)。
- `maintenance` が削除するのは、変更がなく、マージ済みで、使われていないワークツリーだけです。プロジェクトのルートに空の
  `.dotskills-protect` ファイルを置くと、そのプロジェクトは整理の対象から外れます。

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

置き換えた決定は、検索にも要約にもプロンプトにも出なくなります。フックはセッション開始時に要約を、プロンプトごとに関連する決定を加えます。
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

![context-mode はテストログを 93.5%、ビルドログを 94.2%、JSON レスポンスを 96.1% 減らしました。保護したフォルダーの誤削除はありません。](../diagrams/benchmark-savings.svg)

| `context-mode` のサンプル | 元の出力 | 要約 | 減少率 |
|---|---:|---:|---:|
| テストログ、失敗 2 件 | 24,957 B | 1,618 B | 93.5% |
| ビルドログ、エラー 1 件 | 15,246 B | 887 B | 94.2% |
| JSON レスポンス、異常な項目 1 件 | 27,332 B | 1,065 B | 96.1% |

サンプルは繰り返しの多い生成ログなので、よく縮みます。内容が多様な出力ではここまで縮みません。
自分で測るには、クローンしたフォルダーで次のコマンドを実行します。Rust が必要で、手元の設定や記録には触れません。

```sh
node benchmarks/run-bench.mjs
```

検索時間と整理の結果は[出力の全文](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode#benchmarks)にあります。

## 返答の言語

dotskills はエージェントが返答する言語を決めません。別の言語で返ってくる場合は、使っているホストのグローバル指示ファイルに 1 行追加してください。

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

長いセッションで言語が戻ってしまう場合は、メッセージごとにルールを加える
[ローカルプラグイン](../../README.md#option-2-a-personal-overlay-that-repeats-the-rule)を作れます（英語の説明）。

## ドキュメント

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
