<div align="center">

# dotskills

**Portable Skills, Hooks und lokales Gedächtnis für Coding-Agenten.**<br/>
Eine Installation, fünf Hosts, keine Pflichtkonfiguration.

[![Release](https://img.shields.io/github/v/release/ChibiKit/dotskills?color=4f5d75)](https://github.com/ChibiKit/dotskills/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-4f5d75)](../../LICENSE)
[![Node.js 22.16+ or 24+](https://img.shields.io/badge/node-22.16%2B%20%7C%2024%2B-4f5d75)](https://nodejs.org)
[![Hosts: 5](https://img.shields.io/badge/hosts-5-ef8354)](#unterstützte-hosts)
[![Docs: Wiki](https://img.shields.io/badge/docs-wiki-ef8354)](https://github.com/ChibiKit/dotskills/wiki)

[English](../../README.md) | [한국어](README.ko.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [Español](README.es.md) | [Français](README.fr.md) | Deutsch

[Schnellstart](#schnellstart) · [Unterstützte Hosts](#unterstützte-hosts) · [Hauptfunktionen](#hauptfunktionen) · [Architektur](#architektur) · [Wiki](https://github.com/ChibiKit/dotskills/wiki)

</div>

![Das Installationsprogramm richtet Claude Code, Codex CLI, Antigravity, OpenCode und Grok CLI ein. Alle fünf rufen gemeinsame Node.js-Hooks auf. Diese nutzen eine Rust-Engine mit context.db, dem Index der Modulkarte und runtime.db, das zweistufige Entscheidungsgedächtnis sowie GUIDE.md und JOURNAL.md in deinem Projekt.](../diagrams/architecture.svg)

> Dieses Dokument ist eine Übersetzung der [englischen README](../../README.md). Bei Abweichungen gilt die englische Fassung. Das Wiki ist auf Englisch.

## Warum dotskills

Coding-Agenten vergessen Entscheidungen, füllen ihren Kontext mit Logs und lassen Worktrees
zurück. Wer mehrere Agenten nutzt, muss außerdem jeden einzeln einrichten. dotskills erledigt das
einmal auf deinem Rechner, und zwar für jeden Agenten, den es findet.

| Aufgabe | Ohne dotskills | Mit dotskills |
|---|---|---|
| Ein langes Test- oder Build-Log lesen | Das Log belegt den Kontext bis zur Grenze des Hosts | `context-mode` gibt dem Agenten die Fehler und eine kurze Zusammenfassung. Der volle Text bleibt mit SQLite FTS5 durchsuchbar, standardmäßig 48 Stunden |
| Frühere Entscheidungen einhalten | Alte Chats oder Notizen durchsuchen | `decision-memory` arbeitet in zwei Schritten: einzeilige Zusammenfassungen zu Sitzungsbeginn, dann vor einem Werkzeugaufruf nur die passenden Einträge. Kritische stoppen den Aufruf einmal pro Sitzung |
| Eine Entscheidung ändern | Die alte taucht immer wieder auf | `--replaces` setzt sie außer Kraft, und `dm.mjs check` zeigt offene Checklistenpunkte, die sie noch nennen |
| Die richtige Datei finden | Die ganze Modulkarte lesen | `map query --with-guide` liefert höchstens drei Dateien. In diesem Repository sind das 97,9 % weniger Lesestoff |
| Den Zweck eines Projekts verstehen | Ihn aus README und Code erschließen | Eine Karteikarte `GUIDE.md` mit höchstens 3 KB: Zweck, Einstiegspunkte, Prüfungen, Invarianten und häufige Fehler |
| Nach einer Änderung Tests auswählen | Alles starten oder raten | `test-affected` listet die Tests auf, die die Änderung erreichen kann. Im Zweifel wählt es alle aus |
| Einen Commit an dotskills selbst prüfen | Die Tests für Hooks, Skills, Karteikarte und CLI jedes Mal starten | `eval-gate` startet sie nur, wenn der Commit diese Teile berührt |
| Ein KI-Modell auswählen | Sich auf das Gedächtnis des Agenten verlassen | Das optionale `master-prompt` verlangt vier Prüfungen am selben Tag: Verfügbarkeit, kommerzielle Lizenz, Hardware und Stückkosten sowie Eignung für Sprache und Fachgebiet |
| Eine neue Claude-Code-Sitzung beginnen | Noch einmal erklären, was schon versucht wurde | Ein Hook stellt das `JOURNAL.md` des Projekts wieder her, falls vorhanden |
| Nach einem Push aufräumen | Gemergte Worktrees von Hand löschen | Gemergte, saubere Worktrees werden entfernt. Im Zweifel bleiben sie erhalten |
| Mehrere Agenten einrichten | Die Hook-Einstellungen jedes Hosts bearbeiten | Ein `install` deckt alle gefundenen Hosts ab, bis zu fünf. Jede Einstellungsdatei wird in einem Schritt ersetzt, und `uninstall` macht es rückgängig |

Den gemessenen Vergleich findest du unter [Benchmarks](#ohne-dotskills-vs-mit-dotskills).

Der Kern enthält keine Telemetrie, und die Kern-Plugins senden deine Daten nirgendwohin. Skills funktionieren mit Prompts in jeder Sprache, und die
[Sprache der Antworten](#sprache-der-antworten) kannst du selbst festlegen. Befehlsausgaben sind standardmäßig auf Englisch. Mit
`DOTSKILLS_LANG=ko` oder einer koreanischen Systemsprache sind sie auf Koreanisch. Die meisten Skill-Texte sind noch auf Koreanisch.

## Unterstützte Hosts

Das Installationsprogramm erkennt vorhandene Hosts und überspringt die übrigen.

| Funktion | Claude Code | Codex CLI | Antigravity | OpenCode ¹ | Grok CLI |
|---|:---:|:---:|:---:|:---:|:---:|
| `context-mode` | Ersetzt die Ausgabe | Fügt eine Zusammenfassung an ² | Ersetzt die Ausgabe | Ersetzt die Ausgabe | Ersetzt die Ausgabe |
| `decision-memory` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `verify-harness` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `blind-audit` | ✅ | ✅ | ✅ | — | ✅ ³ |
| `maintenance`: Worktrees nach einem Push | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `maintenance`: alte temporäre Ordner | ✅ | ✅ ⁴ | — | — | — |
| `project-journal`, `modular-build` | ✅ | — | — | — | — |
| Optional: Skills bei Bedarf ⁵ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Optional: `parallel-orchestration` | ✅ | ✅ | — | — | — |
| Optional: `gortex` | ✅ | ✅ ⁴ | ✅ | — | — |
| Optional: `jev` | ✅ | — | ✅ | — | ✅ ³ |
| Deine eigenen Plugins | ✅ | ✅ | ✅ | ✅ | ✅ |

¹ Hooks in OpenCode brauchen eine vorhandene `opencode.json`. Falls keine existiert, lege eine mit dem Inhalt `{}` an.<br/>
² Codex behält die ursprüngliche Ausgabe, daher spart `context-mode` dort keinen Kontext.<br/>
³ In interaktiven Sitzungen führt Grok CLI Hooks nur in vertrauenswürdigen Ordnern aus. Führe `/hooks-trust` einmal pro Projekt aus.<br/>
⁴ In Codex kommen diese Hooks aus dem Plugin-Marketplace von dotskills. Führe einmal `codex plugin marketplace add https://github.com/chibikit/dotskills.git` aus und danach noch einmal `install`.<br/>
⁵ `daily-simplify`, `humanizer-ko`, `impeccable`, `master-prompt`, `task-observer`, `visual-briefing`.

| Plattform | Stand | Engine |
|---|---|---|
| Windows 11, x64 | Hauptplattform. Hier laufen Tests und Benchmarks | Vorgefertigt oder mit Rust gebaut |
| Windows 10, x64 | Gleicher Code wie unter Windows 11. Nicht eigens getestet | Vorgefertigt oder mit Rust gebaut |
| macOS und Linux, x64 und arm64 | Code ist vorhanden, wurde für diese Version aber nicht getestet | Vorgefertigt oder mit Rust gebaut |

Speicherorte und Grenzen der einzelnen Hosts stehen unter
[Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts).

## Schnellstart

Du brauchst Git und Node.js: in der 22.x-Reihe ab 22.16, sonst ab 24. Node.js 23 fehlt die
SQLite-Volltextsuche, die `decision-memory` braucht. Das Installationsprogramm lädt eine vorgefertigte Engine für Windows, macOS oder Linux
herunter und prüft ihren SHA-256-Wert. Passt keine zu deinem Rechner, wird sie mit [Rust](https://rustup.rs) gebaut. `context-mode`, der Hub und
das Aufräumen temporärer Ordner brauchen die Engine. Die übrigen Kern-Plugins kommen mit Node.js aus.

```sh
# Clone somewhere permanent. The installed commands refer back to this folder.
git clone https://github.com/ChibiKit/dotskills.git
cd dotskills

node scripts/cli.mjs install --dry-run   # preview, changes nothing
node scripts/cli.mjs install
node scripts/cli.mjs doctor              # check the result
```

Klone das Repository in einen Ordner, den du nicht verschiebst oder löschst, denn die installierten Befehle
greifen weiter darauf zu. Starte deinen Agenten neu und öffne ein Git-Repository. Die Kern-Plugins sind bereit.

Nimm `~/.dotskills/bin` in deinen `PATH` auf, dann startest du die Befehle aus jedem Ordner als `dotskills <command>`.
Dieses Programm ist die Engine. Ließ sie sich nicht installieren, führst du stattdessen im Klon `npm link`
aus. `map check` funktioniert ohne Engine. Die native Engine brauchst du für `context`, `tmp-clean`, `hub`, `map index` und `map query`. Beim Deinstallieren bleiben deine
Entscheidungen, Journale und Einstellungen erhalten. Hinweise zum Deinstallieren, zu Updates und Betriebssystemen stehen
unter [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started) und in der [Fehlerbehebung](../reference/troubleshooting.md).

### Anweisungsdateien prüfen

```sh
dotskills doctor --instructions          # Prüfung, nur lesend
dotskills instructions                   # Vorschau, ändert nichts
dotskills instructions --only <IDs>      # Bei geänderten IDs erneut ausführen und den neuen Hash verwenden.
dotskills instructions --apply --only <IDs> --plan <hash>
dotskills instructions --restore <ID>
```

`doctor --instructions` zeigt auf einem Bildschirm die oberste Anweisungsdatei jedes der fünf Hosts: Dopplungen, Widersprüche, Überbleibsel und beschädigte Marker. Der Befehl schreibt nichts, und `--json` gibt den vollständigen Bericht aus.

`instructions` zeigt standardmäßig nur eine Vorschau. Zum Anwenden übergibst du die IDs und den Plan-Hash aus der Vorschau. Vor dem Schreiben werden die Dateien gesichert, nicht ausgewählter Text bleibt unverändert, und es wird nichts geschrieben, wenn sich eine Datei inzwischen geändert hat oder ihre Marker beschädigt sind. `--restore` erwartet die ID der Anwendung und lässt Dateien stehen, die du danach bearbeitet hast. Die Meldungen richten sich nach der [Ausgabesprache der CLI](#ausgabesprache-der-cli).

## Hauptfunktionen

### Neu in v2.1.0

- **Vorgefertigte Engine.** Die Releases enthalten die Engine für Windows, macOS und Linux. Rust brauchst du nur, wenn du sie selbst bauen willst.
  Siehe [Installation der Engine](../reference/troubleshooting.md#engine-installation).
- **Workflow-Schutz.** In Projekten mit Hub prüft `hub-workflow-guard` vier Dinge, bevor ein Agent arbeitet: Issue, freigegebene Spezifikation,
  aktuelles Briefing und Zuordnung der Pfade. Andere Projekte sind nicht betroffen. Siehe [Leitplanken](../reference/guardrails.md#hub-workflow-guard).
- **CLI auf Englisch und Koreanisch.** Jeder Befehl kennt `--help`. `dotskills` allein zeigt die Hilfe und endet mit 0. Fehlende Argumente, unbekannte Befehle und unbekannte Optionen enden mit 2.
  Für `hub` und die direkt gestartete Engine gibt es [Ausnahmen](../reference/cli.md#exit-codes). Siehe [CLI-Referenz](../reference/cli.md).
- **Nachweise mit echten Commits.** `R2Pass` und `Done` verlangen einen Commit, der im Repository existiert, und ein Review des aktuellen Inhalts.
  Außerhalb eines Git-Repositorys wird nur das Format der Commit-ID geprüft. Siehe [Nachweise](../reference/hub.md#evidence).

### Skills

Sieben Kern-Plugins sind von Anfang an aktiv. Neun optionale installierst du bei Bedarf:

```sh
dotskills enable visual-briefing
dotskills install
```

| Kern-Plugin | Zweck |
|---|---|
| `context-mode` | Speichert lange Befehlsausgaben lokal und gibt dem Agenten eine kurze Zusammenfassung. Braucht die Engine |
| `decision-memory` | Hält Projektentscheidungen fest und erinnert den Agenten an die aktuellen |
| `project-journal` | Bewahrt Erkenntnisse, Sackgassen und nächste Schritte über Sitzungen hinweg |
| `modular-build` | Pflegt eine Modulkarte und meldet zu große Dateien. `guide check` und `map query --with-guide`: siehe [Projektkarten und PR-Evals](../guide.md) |
| `verify-harness` | Prüft, ob dokumentierte Befehle zum Code passen, und blockiert fest eingetragene Geheimnisse |
| `blind-audit` | Koordiniert unabhängige Reviews. Inaktiv, bis ein Projekt es einschaltet |
| `maintenance` | Entfernt alte temporäre Ordner und gemergte Worktrees |

| Optionales Plugin | Zweck |
|---|---|
| `daily-simplify` | Schlägt anhand lokaler Belege Aufräumarbeiten vor und ändert nichts |
| `gortex` | Werkzeuge für Codegraphen. Lädt ein Fremdprogramm von GitHub |
| `humanizer-ko` | Überarbeitet koreanische Texte, die maschinell klingen |
| `impeccable` | Entwirft, beurteilt und verfeinert Oberflächen. Lädt beim ersten Start eine etwa 22 MB große Fremd-Engine und prüft deren SHA-256 |
| `jev` | Sendet deinen Text an den ersten verfügbaren Anbieter in dieser Reihenfolge — TypeSafe Jev → OpenAI Decisions → ein kleines Modell per API → ein einzelner kurzer Aufruf einer CLI, bei der du angemeldet bist (ohne API-Schlüssel). Kann keiner antworten, gibt `jev` den Wert `degraded: true` zurück |
| `master-prompt` | Ergänzt die globalen Anweisungen jedes Hosts um gemeinsame Arbeitsregeln. Eine davon verlangt, vor der Wahl eines KI-Modells am selben Tag Verfügbarkeit, kommerzielle Lizenz, Kosten und Spracheignung zu prüfen |
| `parallel-orchestration` | Hilft, Arbeit auf mehrere Agenten zu verteilen |
| `task-observer` | Macht aus wiederkehrenden Reibungen Verbesserungen an Skills |
| `visual-briefing` | Vergleicht geprüfte Änderungen auf einer Seite |

Du kannst auch eigene Plugins hinzufügen. Mehr dazu im
[Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog).

### Hooks

Hooks laufen an festen Punkten einer Sitzung. Das Verhalten hängt also nicht davon ab, ob der Agent an eine
Regel denkt. Sie fügen Entscheidungen in einen Prompt ein, kürzen Ausgaben oder lehnen einen Aufruf ab.

- `verify-harness` blockiert Änderungen, die API-Schlüssel, Tokens oder persönliche Home-Pfade in Quelldateien
  schreiben. **Innerhalb von Rust-Projekten blockiert es auch das Schreiben von Python-Dateien.** Das
  [lässt sich ändern](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard).
- `py-guard`, der Python-Hook von `verify-harness`, richtet sich nach der nächstgelegenen Projektdatei oberhalb der geänderten Datei, nicht nach dem Arbeitsverzeichnis. Eine Python-App mit eigener Projektdatei in einem Rust-Repository wird also nicht blockiert. Setze `mode` in `~/.dotskills/py-allow.json` auf `off`, `rust-only`, `auto` (Standard) oder `always`, oder nutze die Schaltfläche **Leitplanken** in `dotskills hub serve`, die dieselbe Datei bearbeitet. Seit v2.1.0 wird auch ein maturin- oder PyO3-Paket mit `Cargo.toml` und `pyproject.toml` im selben Ordner nicht blockiert.
- `hub-workflow-guard` lehnt die Arbeit in einem Projekt mit Hub ab, bis es ein Issue gibt, dessen Spezifikation freigegeben ist, das Briefing aktuell ist und die Pfade keinem anderen Issue gehören. Projekte ohne Hub sind nicht betroffen. Siehe [Leitplanken](../reference/guardrails.md).
- `decision-memory` lehnt Shell-Befehle ab, die alle Umgebungsvariablen oder den Wert einer Variable mit geheimem Namen wie `OPENAI_API_KEY` ausgeben würden. Das gilt für PowerShell, POSIX-Shells und einzeiligen Code für `node`, `bun`, `deno` und Python. Namen abzufragen oder zu prüfen, ob eine Variable gesetzt ist, geht weiterhin. Der Hook verhindert Versehen und ist keine Sandbox.
- `maintenance` entfernt einen Worktree nur, wenn er sauber, gemergt und unbenutzt ist. Eine leere Datei
  `.dotskills-protect` im Projektstamm schaltet das Aufräumen für dieses Projekt ab.
- `dotskills hook-mode rust` übergibt die Entscheidungs-Hooks an die Rust-Engine, `dotskills hook-mode js` schaltet
  sofort zurück. Standard ist `js`.

Alle Hooks und ihre Grenzen stehen unter
[Hooks and Guardrails](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails).

### Entscheidungsgedächtnis

Entscheidungen liegen in einer lokalen SQLite-Datenbank, eine pro Repository. Alle Worktrees teilen sie sich.

```sh
dm="$HOME/.dotskills/decision-memory/scripts/dm.mjs"
# "add" prints the id of the new record. Use that id with --replaces.
node "$dm" add decision --text "Use SQLite for local state"
node "$dm" add decision --text "Use Postgres for shared state" --replaces <id>
node "$dm" search "state"
node "$dm" check
```

Eine ersetzte Entscheidung erscheint nicht mehr in Suchen, Zusammenfassungen oder Prompts. Hooks nutzen die Einträge in
zwei Schritten:

1. Beim Start der Sitzung bekommt der Agent eine Liste mit Nummern und einzeiligen Zusammenfassungen, höchstens 2 KB.
2. Bevor ein Werkzeug läuft, zählen nur Einträge mit passendem Geltungsbereich. Kritische, sicherheitsrelevante und
   destruktive stoppen den Aufruf einmal pro Sitzung. Die übrigen kommen in den Kontext.

Stufe und Geltungsbereich gibst du so an: `--grade destructive --scope "git push"`. Passende Entscheidungen werden
weiterhin bei jedem Prompt ergänzt.

### Kontextmodus

Gibt ein Befehl etwa 8 KB oder mehr aus, speichert `context-mode` den vollen Text in einem lokalen
SQLite-FTS5-Index. Der Agent sieht die Fehler, eine Zusammenfassung und eine `run_id` und kann den Rest durchsuchen:

```sh
dotskills context search --run <run_id> "TypeError"
dotskills context stats
```

Beide Speicher werden unter
[Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode) erklärt.

### Projektkarte und Testauswahl

Mit diesen Befehlen liest der Agent weniger Code und startet weniger Tests. Du musst sie nicht einschalten, und sie
führen nichts aus, was du nicht verlangt hast.

```sh
dotskills map index
dotskills map query hook bridge --with-guide
dotskills guide check --root <project>
dotskills test-affected --root <project> --base main --explain
dotskills eval-gate --base main --dry-run
```

- `map` hält in einem lokalen Index fest, wofür jede Datei da ist. Eine Suche liefert höchstens drei Dateien statt der
  ganzen Karte.
- `guide` prüft `GUIDE.md`, eine höchstens 3 KB große Karteikarte zum Projekt.
- `test-affected` zeigt die Rust-, JavaScript-, TypeScript- und Python-Tests, die eine Änderung erreichen kann. Im
  Zweifel wählt es alle aus.
- `eval-gate` ist für die Arbeit an dotskills selbst gedacht. Es startet die Tests für Hooks, Skills, Karteikarte und
  CLI nur, wenn ein Commit diese Teile berührt.

## dotskills hub

Der Hub ist neu in v2.0.0, ebenso wie der Fallback von `jev`, der ohne API-Schlüssel auskommt. v2.0.0 ist abwärtskompatibel mit den
Hooks, Skills und CLI-Abläufen von v1.x. Beim optionalen Plugin `jev` ändern sich bewusst zwei Dinge: Steht für eine Frage kein Backend bereit,
endet es mit Exitcode 0 statt 3, und geheime Dateien wie `.env*` lehnt es mit Exitcode 2 ab. Mehr dazu im [Changelog](../../CHANGELOG.md).

Mit `dotskills hub` arbeitest du zusammen mit deinen Agenten an Spezifikationen und Issues.
SQLite speichert Spezifikationen, Issues und die Artefaktliste. Die Dateien liegen in `.dotskills/hub-artifacts/`. Für eine vollständige Sicherung beende den Hub und kopiere die Datenbank und diesen Ordner. Es gibt zwei Ansichten.


- Im Browser kannst du Spezifikationen bearbeiten, Issues auf einem Board verfolgen und Artefakte in einer Galerie ansehen.
- Jeder Agent bekommt ein Briefing zur laufenden Aufgabe, das in sein Tokenbudget passt.

SQLite läuft im WAL-Modus und findet ähnliche Spezifikationen mit FTS5.
Der Hub gehört zur Rust-Engine und braucht keine zusätzlichen Cargo-Abhängigkeiten. Bei einer Installation ohne Engine fehlt der Hub.

### Erste Schritte

Beschreibe die Regeln der Funktion in `nodes.json`.

```json
[
  { "kind": "Requirement", "title": "Search notes", "body": "Return matches while offline" },
  { "kind": "Invariant", "title": "Privacy", "body": "Never send note text to a server" }
]
```

Lege die Spezifikation und ein Issue an, reserviere die Dateien und lies das Briefing.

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

Schließe das Issue mit den Nachweisen aus dem Review ab.

```sh
dotskills hub issue move HUB-1 --to R1Review
dotskills hub brief HUB-1                      # prints the current brief_hash
dotskills hub stamp --issue HUB-1 --stage R2Pass --sha <commit> --test-cmd "npm test" --test-summary "42 passed" \
  --reviewer <reviewer-model> --author <author-model> --brief-hash <brief_hash>
dotskills hub issue move HUB-1 --to R2Pass
dotskills hub issue move HUB-1 --to Done       # also releases the claims
```

Starte den Server und öffne `http://127.0.0.1:4317/`.

```sh
dotskills hub serve --port 4317
```

Im aktuellen Verzeichnis liegt die Datenbank unter `.dotskills/hub.sqlite`. Artefakte landen in `.dotskills/hub-artifacts`.
`init` ändert `.gitignore` nicht. Trage dort `.dotskills/hub.sqlite*` und `.dotskills/hub-artifacts/` ein, wenn du sie aus Commits ausschließen möchtest.
Jeder Git-Worktree hat seine eigene Datenbank, sofern du weder `--root` noch `--db` angibst.

### Sprachen, Suche und Upgrade

Die Weboberfläche gibt es in English, 한국어, 日本語, 简体中文, 繁體中文, Español, Français und Deutsch. Sie folgt der Browsersprache und lässt sich in der oberen Leiste umstellen. Die Suche nach ähnlichen Spezifikationen nutzt zusätzlich einen FTS5-`trigram`-Index und findet so auch Komposita und Text ohne Leerzeichen auf Koreanisch, Japanisch und Chinesisch.

> **Das Upgrade ist eine Einbahnstraße.** Wenn v2.0.1 oder neuer `hub.sqlite` zum ersten Mal öffnet, hebt es das Schema von Version 1 auf 2 an und behält deine Daten. Danach verweigert v2.0.0 das Öffnen der Datei. Wenn du zurückwechseln können möchtest, kopiere vorher `.dotskills/hub.sqlite*`, während nichts den Hub benutzt.

### Befehle

| Befehl | Zweck |
|---|---|
| `init` | Legt die Datenbank an |
| `spec create` | Legt mit `--title` und `--north-star` eine leere Spezifikation an |
| `spec propose` | Sucht nach ähnlichen Spezifikationen und widersprüchlichen Regeln, bevor der Hub die Spezifikation mit ihren Knoten anlegt |
| `spec revise <id>` | Speichert eine neue Version. Erfordert `--note` und akzeptiert `--title`, `--north-star`, `--add-node` oder `--nodes-json` |
| `spec conflicts` | Listet Konflikte auf. Filtere mit `--spec` und `--status open` oder `--status resolved` |
| `spec resolve-conflict <id>` | Schließt einen Konflikt. Gib `--action supersede`, `keep-existing` oder `amend` an und ergänze mit `--note` eine Begründung. `amend` erfordert zusätzlich `--amended-text` und wird abgelehnt, wenn der neue Text der Regel weiterhin widerspricht |
| `spec approve <id>` | Gibt eine Spezifikation frei, sofern keine Regelkonflikte mehr offen sind |
| `spec add-node <id>` | Fügt mit `--kind`, `--title` und `--body` einen Knoten hinzu. `--immutable` schützt ihn vor Änderungen |
| `spec list`, `spec show <id>` | Zeigen Spezifikationen an |
| `issue create` | Erfordert `--title` und `--goal`. Akzeptiert auch `--spec`, `--parent`, `--priority`, `--assignee`, `--owns`, `--reads`, `--needs`, `--fails` und `--verify-cmd` |
| `issue list`, `issue show <id>` | Zeigen Issues an. Bei `list` kannst du mit `--status` und `--spec` filtern |
| `issue move <id> --to <status>` | Ändert den Status eines Issues, wenn der Übergang erlaubt ist und die Nachweise vorliegen |
| `issue add-constraint <id>` | Fügt mit `--title` und `--body` eine dauerhafte Regel hinzu |
| `claim` | Reserviert Pfade mit `--issue`, `--agent`, `--owns` und `--reads`. Mit `--release` gibst du sie wieder frei |
| `event` | Schreibt mit `--agent`, `--kind` und `--summary` einen Eintrag ins Protokoll |
| `checkpoint [<id>]` | Speichert einen Checkpoint. Erfordert `--auto` (den `HEAD` von Git und die Namen der Dateien mit Änderungen seit dem letzten Commit), `--note` oder beides. Ohne ID gilt das Issue des mit `--agent` gewählten Agenten oder das dringendste laufende Issue |
| `stamp` | Hinterlegt die Review-Nachweise für ein Issue |
| `brief [<id>]` | Zeigt das Briefing zum angegebenen Issue, zum Issue des mit `--agent` gewählten Agenten oder zum dringendsten laufenden Issue an. Die ID kannst du hier und bei `checkpoint` auch mit `--issue` angeben, aber nur einmal |
| `artifact add`, `artifact list` | Speichern Dateien und listen sie auf. Unterstützt werden HTML, SVG, PNG, JPEG, WebP, JSON, Markdown und reiner Text. `add` erfordert `--file` und `--title` |
| `import-linear --file <export.json>` | Importiert Projekte, Issues und Kommentare aus einem Linear-Export ohne Netzwerkzugriff |
| `serve` | Startet den Webserver. Der Standardwert für `--port` ist 4317. Ist dieser Port belegt, nimmt der Server einen freien und gibt die Adresse aus. Ein mit `--port` gewählter Port muss frei sein |

- `--owns`, `--reads`, `--needs` und `--fails` akzeptieren durch Kommas getrennte Listen. Bei `--owns` und `--reads` gehört ein Komma in geschweiften Klammern zum Pfad, wie in `src/{a,b}.rs`.
- `--nodes-json` und `--add-node` akzeptieren JSON oder den Pfad zu einer JSON-Datei.
- Mit `--base-version` und `--base-nodes` schlagen `spec revise`, `spec approve` und `spec add-node` mit `STALE_BRIEF` fehl, wenn jemand die Spezifikation geändert hat, nachdem du sie gelesen hast. Siehe [gleichzeitiges Bearbeiten](../reference/hub.md#editing-a-spec-at-the-same-time).
- Bis auf `brief` und `serve` geben die Befehle JSON aus. Mit `--json` steht alles in einer Zeile.
- `dotskills` allein und `--help` zeigen die Hilfe und enden mit 0. Fehlt ein Unterbefehl oder ein Argument oder ist ein Befehl oder eine Option unbekannt, ist der Exitcode 2. Schlägt eine Hub-Aktion fehl, schreibt sie JSON mit dem Feld `code` auf stderr und endet mit 1. Das gilt auch, wenn eine nötige Hub-Option fehlt (`missing_argument`). Startest du die Engine direkt, endet sie ohne Befehl mit 2 und bei falschen Hub-Optionen mit 1. Siehe [Exitcodes](../reference/cli.md#exit-codes).
- Ein Issue hat den Status `Todo`, `InProgress`, `R1Review`, `R1Fix`, `R2Pass`, `Done` oder `Canceled`.
- `import-linear` ordnet Projekte über ihre Linear-ID und Issues über ihre Kennung zu. Ein erneuter Import aktualisiert, was sich im Export geändert hat, und überspringt den Rest. Mit `--verify` vergleicht der Befehl den Hub mit dem Export und speichert bei Abweichungen nichts. `updatedAt` wird nicht verglichen, weil es sich auch ändert, wenn du ein Issue im Hub bearbeitest.

### Widersprüche zwischen Spezifikationen vermeiden

`spec propose` vergleicht deinen Vorschlag mit den Spezifikationen im Hub, ohne ein Modell aufzurufen.

- **`SIMILAR_FOUND`** listet bis zu fünf ähnliche Spezifikationen auf und legt keine neue an. Überarbeite eine davon oder wiederhole den Befehl mit `--force-new`.
- **`CONFLICT_DETECTED`** bedeutet, dass der Vorschlag einer bestehenden Regel widerspricht. Der Hub speichert ihn als Entwurf. Erst wenn du den Konflikt gelöst hast, kannst du ihn freigeben.

Der Hub vergleicht Schlüsselwörter und Ausdrücke wie „verboten“ und „erlaubt“. Er kennt Englisch, Koreanisch, Japanisch, vereinfachtes und
traditionelles Chinesisch, Spanisch, Französisch und Deutsch. Für weitere Sprachen oder Begriffe aus deinem Team trägst du durch Kommas
getrennte Wörter in `DOTSKILLS_HUB_FORBID_WORDS` und `DOTSKILLS_HUB_ALLOW_WORDS` ein oder nutzt die Listen `forbidWords` und `allowWords` in
`hub.config.json`. Die Wörter aus beiden Quellen ergänzen den eingebauten Wortschatz.
Prüfe das Ergebnis, denn der Hub kann Widersprüche übersehen oder harmlose Unterschiede als Konflikt melden.

### Das Briefing nach der Kontextkomprimierung

Wenn ein Agent seinen Kontext komprimiert, können in der Zusammenfassung Details zur Aufgabe fehlen. Der Hub erstellt
das Briefing aus der Datenbank. In der ersten Zeile steht, dass bei Widersprüchen das Briefing Vorrang hat.

```text
[HUB-OVER-SUMMARY] Hub structured task overrides compacted summary on any conflict
brief_hash: <64 hex digits>
```

- **Tokenbudget.** Es ergibt sich aus dem Kontextfenster des Modells mal einem Anteil von standardmäßig 2 %. Beides stellst du mit `--context-window` und `--budget-ratio` ein, oder du legst mit `--budget-tokens` eine genaue Zahl fest. Der Hub schätzt die Tokenzahl, indem er die Bytezahl durch 4 teilt. Zuerst lässt er die jüngsten Ereignisse und Artefakte weg. Ziel, reservierte Pfade, Einschränkungen, Invarianten und der letzte Checkpoint bleiben immer vollständig erhalten, auch über das Budget hinaus. `truncated` und `dropped_sections` zeigen, was fehlt. Mit `--strict-budget` bricht der Befehl stattdessen mit `budget_too_small` ab. Ist das Kontextfenster unbekannt, lässt das Briefing die jüngsten Aktivitäten weg und der Befehl gelingt trotzdem.
- **Format.** Standard ist `--format compact`. Mit `--format json` bekommst du reines JSON.
- Der Host kann das CLI-Briefing zusätzlich kürzen.

- **Veraltetes Briefing.** `brief_hash` ändert sich, sobald sich das Issue, der Inhalt der zuletzt genehmigten referenzierten Spezifikation, die geltenden Regeln, der Fortschritt oder die mit `--owns` reservierten Pfade ändern. Übergib den Hash mit `--brief-hash` an `issue move` oder `stamp`. Hat sich die Aufgabe geändert, bricht der Befehl mit `STALE_BRIEF` ab und gibt den neuen Hash zurück. Bei Entwürfen erkennt `baseVersion` Bearbeitungskonflikte.
- **Automatisches Laden.** In Claude Code fügen die Hooks von `project-journal` das Briefing beim Sitzungsstart und nach der Komprimierung ein. `DOTSKILLS_AGENT` hat Vorrang vor dem Namen oder der ID des Agenten vom Host. Ohne Agentenangabe wählt der Hub das dringendste laufende Issue.
- **Checkpoints.** Mit `dotskills hub checkpoint <issue-id> --auto` hältst du den Stand eines Issues fest. Unmittelbar vor der Komprimierung schreibt `PreCompact` automatisch einen Checkpoint zur aktuellen Aufgabe in die bestehende Tabelle `events`. Danach enthält das Briefing `[HUB-OVER-SUMMARY]` den letzten Checkpoint. Eine Zeile erinnert den Agenten daran, Entscheidungen und Regeländerungen festzuhalten, die bisher nur im Chat stehen.
- **Aufwand.** Die Hooks suchen bis zum Git-Stamm nach `.dotskills/hub.sqlite`. Fehlt die Datei, starten sie die Engine für Briefing und Checkpoint nicht. `DOTSKILLS_SKIP_HOOKS=1` schaltet alle dotskills-Hooks ab, auch diese beiden.

### Einstellungen

Der Hub liest jeden Wert zuerst aus der Umgebungsvariable, dann aus `hub.config.json` neben der Datenbank und nimmt sonst den Standardwert.
Ungültige Werte ignoriert er. Optionen auf der Befehlszeile haben Vorrang. Die letzten drei gelten nur für die Hooks.

| Umgebungsvariable | `hub.config.json` | Standard |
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

### Welche Regeln der Hub durchsetzt

- **Reservierungen.** Der Hub reserviert alle angeforderten Pfade oder keinen. Überschneidet sich ein `--owns`-Pfad mit einem Pfad, der für ein anderes Issue reserviert ist, meldet der Hub `claim_conflict`. Absolute Pfade und `..` sind unzulässig. Reservierungen koordinieren die Agenten im Hub, ohne Dateien auf dem Datenträger zu sperren.
- **Nachweise.** Für `R2Pass` brauchst du einen erfolgreichen `R2Pass`-Eintrag mit Commit und Testbefehl. Das Review muss von jemand anderem stammen als dem angegebenen Autor. Für `Done` genügt dieser Eintrag oder ein erfolgreicher `DoneProof`-Eintrag. Es zählt der neueste Nachweis: Der Commit muss im Git-Repository existieren, der geprüfte Inhalt muss unverändert sein (`briefScopeHash`), und danach darf keine Prüfung fehlgeschlagen sein. Der Hub führt die Tests nicht aus.
- **Dauerhafte Regeln.** Regeln aus `issue add-constraint` und Knoten mit `--immutable` kannst du weder ändern noch löschen. Löst du einen Konflikt mit `supersede`, behält der Hub die alte Regel und markiert sie als ersetzt.
- **Abhängigkeiten.** Der Hub lehnt eine `--needs`-Liste ab, wenn sie einen Zyklus erzeugen würde.

### Sicherheit der Weboberfläche

- Der Server lauscht nur auf `127.0.0.1`. `--host` akzeptiert keine andere Adresse. Anfragen mit einem fremden `Host`-Header weist der Server ab.
- Es gibt keine Anmeldung. Jedes Programm auf deinem Rechner, das den Port erreicht, kann den Hub nutzen.
- Jede Änderung erfordert den Header `X-Dotskills-Token`. Der Server erzeugt bei jedem Start ein neues Token und lehnt Anfragen mit fremdem `Origin` oder `Referer` ab.
- Der Inhalt einer Anfrage darf höchstens 2 MiB groß sein, beim Hochladen eines Artefakts 20 MiB.
- Eine Content Security Policy isoliert HTML- und SVG-Artefakte in einer Sandbox. Ihre Skripte können laufen, haben aber keinen Zugriff auf die Hub-Seite, ihr Token oder ihre API.
- Der Server legt die Dateinamen der Artefakte fest und lehnt gespeicherte Pfade ab, die aus dem Artefaktverzeichnis herausführen.

## Architektur

```mermaid
flowchart LR
    agent["Dein Agent<br/>(5 Hosts)"] -->|"Sitzungs-, Prompt-,<br/>Tool- und Stopp-Ereignisse"| hooks["Hooks<br/>Node.js"]
    hooks -->|"lange Ausgabe"| engine["Engine<br/>Rust"]
    engine --> context[("context.db<br/>SQLite FTS5")]
    hooks -->|"Entscheidungen"| decisions[("decision-memory<br/>SQLite")]
    hooks -->|"Erkenntnisse"| journal["JOURNAL.md"]
    hooks -->|"Zusammenfassung,<br/>Entscheidungen<br/>oder Ablehnung"| agent
```

Die Engine, beide Datenbanken, deine Einstellungen und der Installationsstand liegen in `~/.dotskills`. Journale
bleiben in deinem Repository. Einzelheiten stehen unter
[Architecture](https://github.com/ChibiKit/dotskills/wiki/Architecture).

## Empfohlene Setups

Beginne mit Stufe 1. Geh eine Stufe höher, wenn dich ungeprüfte Fehler oder Wartezeiten mehr kosten als
zusätzliche Agenten.

1. **Ein einzelner Agent.** Ein Agent mit den Kern-Plugins. Das bekommst du mit `install`.
2. **Entwickler und Blind-Reviewer.** Eine zweite, neue Sitzung prüft den Diff, ohne die Überlegungen der ersten
   zu kennen. Nach zwei Runden ist Schluss. `blind-audit` kann diesen Ablauf erzwingen.
3. **Drei Ebenen.** Du sprichst mit einem Koordinator. Jeder unabhängige Bereich hat einen eigenen Orchestrator,
   Worker in getrennten Worktrees und in jeder Runde einen neuen Reviewer. dotskills gibt Hinweise dazu, startet
   die Agenten aber nicht für dich.

![Der Nutzer spricht mit einem Koordinator. Dieser verteilt die Arbeit an Orchestratoren je Bereich, die Worker in isolierten Worktrees ausführen und jeden Diff an einen neuen Blind-Reviewer schicken.](../diagrams/orchestration-3layer.svg)

| Stufe | Gemessen | Erwartet, nicht gemessen |
|---|---|---|
| 1. Einzelner Agent | 93,5 % bis 96,1 % weniger Bytes bei drei generierten Beispielen, außer in Codex. 0 von 100 geschützten Ordnern versehentlich gelöscht | Mehr Platz für die Aufgabe, weniger wiederholtes Erklären |
| 2. Blind-Reviewer | Kein Benchmark | Probleme fallen vor dem Merge auf. Das Review kostet zusätzliche Tokens und Zeit |
| 3. Drei Ebenen | Kein Benchmark | Unabhängige Aufgaben laufen gleichzeitig. Insgesamt steigt der Tokenverbrauch meist |

## Benchmarks

![Ohne und mit dotskills: Ein Test-Log schrumpft um 93,5 %, ein Build-Log um 94,2 %, eine JSON-Antwort um 96,1 % und die Suche nach einem Modul um 97,9 %. eval-gate überspringt seine Tests bei reinen Dokumentations-Commits. Die Tokens pro Turn in einem produktiven Monorepo sanken um 53 % bis 60 %.](../diagrams/benchmark-savings.svg)

### Ohne dotskills vs mit dotskills

| Aufgabe | Ohne dotskills | Mit dotskills | Unterschied |
|---|---|---|---:|
| Ein Test-Log mit 2 Fehlschlägen lesen | 24.957 B | Zusammenfassung von `context-mode`: 1.618 B | −93,5 % |
| Ein Build-Log mit 1 Fehler lesen | 15.246 B | Zusammenfassung von `context-mode`: 887 B | −94,2 % |
| Eine JSON-Antwort mit 1 fehlerhaften Eintrag lesen | 27.332 B | Zusammenfassung von `context-mode`: 1.065 B | −96,1 % |
| Ein Modul in diesem Repository finden | `MODULE_MAP.md` lesen: 16.668 B, rund 4.167 Tokens | `map query --with-guide`: 358 B, rund 90 Tokens, in 25,2 ms | −97,9 % |
| Tests in einem generierten Projekt mit 10 Tests auswählen | Alle 10 starten | `test-affected` wählt 0 bei reiner Dokumentation, 1 bei einem Modul, 3 bei einem gemeinsam genutzten Modul | Je nach Änderung |
| Einen dotskills-Commit prüfen, der nur Dokumentation ändert | Bei jedem Commit alle vier Testgruppen (Hooks, Skills, Karteikarte, CLI) starten: 5.196,5 ms, gemessen mit `eval-gate` an einem Commit, der einen Skill ändert | Nur Dokumentation geändert, daher überspringt `eval-gate` sie: 162,8 ms | −96,9 % |
| Fünf Hosts einrichten | Die Hook-Einstellungen jedes Hosts bearbeiten | Ein `install`, das jede Einstellungsdatei höchstens einmal schreibt | Nicht gemessen |
| 96 Tage in einem produktiven Monorepo arbeiten | 446K–531K Tokens pro Turn | 210K Tokens pro Turn Ende Dezember | −53 % bis −60 %, [beobachtet](#messungen-aus-der-praxis-96-tage-produktionslogs) |

- **Logs.** Die Beispiele sind generiert und enthalten viele Wiederholungen, lassen sich also gut verkleinern.
  Abwechslungsreichere Ausgaben schrumpfen weniger. Codex behält die ursprüngliche Ausgabe und spart hier nichts.
- **Karte.** Die Größe ist der Median aus fünf Suchen, die 115 bis 505 B lieferten. Die Zeit gilt für die Suche mit dieser Größe.
- **`eval-gate`.** Beide Zeiten sind Läufe von `eval-gate`, aber an zwei verschiedenen Commits. Bei 5.196,5 ms war ein Skill geändert,
  deshalb liefen alle vier Testgruppen (fünf Testdateien). So viel kostet es, jeden Commit vollständig zu prüfen. Bei 162,8 ms war
  nur Dokumentation geändert, deshalb wurden sie übersprungen.
- **Bedingungen.** Gemessen mit Version 1.46.0 unter Windows 11 x64 mit 64 GB RAM, Node.js 26.15.1 und Rust 1.101.0. Die Testauswahl
  wurde mit 1.46.1 neu gezählt. Zeiten sind Mediane und hängen vom Rechner ab. Tokens sind geschätzt (Bytes geteilt durch 4),
  außer in der letzten Zeile.

### Was `test-affected` überspringt

- **Im generierten Projekt** überspringt es 7 bis 10 von 10 Tests. Sobald eine JavaScript-Datei ein Modul über einen berechneten Namen
  lädt, laufen bei jeder Änderung an einem JavaScript-Modul alle 10, auch wenn die Änderung diese Datei nicht erreicht. Der Name
  könnte jedes Modul meinen.
- **Bei dotskills selbst überspringt es nichts.** Für jeden der letzten 20 Commits wählte es alle Tests aus, weil einige seiner
  Dateien Module über berechnete Namen laden. Es startet lieber alles, als einen Test zu übersehen.
- **Im produktiven Monorepo** wurde der Anteil übersprungener Tests noch nicht gemessen. Die Messungen unten enthalten ihn nicht.

Zum Nachmessen führst du in einem Klon diesen Befehl aus. Er braucht Rust und lässt deine Einstellungen und Aufzeichnungen
unberührt. Alle Ergebnisse stehen im [Wiki](https://github.com/ChibiKit/dotskills/wiki/Benchmarks).

```sh
node benchmarks/run-bench.mjs
```

## Messungen aus der Praxis (96 Tage Produktionslogs)

Die Sitzungslogs reichen von Ende September bis Ende Dezember 2026 und stammen aus einem großen produktiven Monorepo: 96 Tage,
über 10.000 Commits und über 1M Codezeilen. Die durchschnittlichen Tokens pro Turn sanken von 446K–531K vor dotskills auf 210K Ende
Dezember, als durchgehend parallel gearbeitet wurde. Das sind 53 % bis 60 % weniger.

| Zeitraum | Tokens pro Turn | Turns pro Sitzung | Tokens pro Commit | Parallele Sitzungen | Commits | Tokens gesamt |
|---|---:|---:|---:|---:|---:|---:|
| Vor dotskills | 446K–531K | — | — | — | — | — |
| Anfang Dezember | 301K | — | — | — | — | — |
| Mitte Dezember | 242K | 142 | 10,30M | 167 | 556 | 5,72B |
| Ende Dezember | 210K | 55 | 7,48M | 479 | 734 | 5,49B |

K steht für tausend, M für Million und B für Milliarde. Ein Strich bedeutet, dass kein Wert veröffentlicht wurde.

Von Mitte bis Ende Dezember sanken die Turns pro Sitzung um 61 %, die Tokens pro Commit um 27 % und die Tokens insgesamt um 4 %. Die
Zahl der parallelen Sitzungen stieg auf das 2,9-Fache, die der Commits um 32 %. `context-mode` hielt 87,3 MB an Befehls- und
Testlogs aus dem Kontext heraus.

- **Kein kontrolliertes Experiment.** Die Zahlen stammen aus echter Arbeit. Auch veränderte Aufgaben und die Verteilung auf mehrere
  Modelle wirken sich aus.
- **Der November fehlt,** weil nach dem Aufräumen alter Logs zu wenige Sitzungen übrig waren.
- **Die Trefferquote des Prompt-Caches sank** Ende Dezember von 98,4 % auf 95,5 %, als die Arbeit auf mehr parallele Sitzungen
  verteilt wurde.

## Sprache der Antworten

dotskills legt nicht fest, in welcher Sprache dein Agent antwortet. Kommt die Antwort in einer anderen Sprache, nutze eine dieser Möglichkeiten.

### Option 1: eine Zeile in deiner Anweisungsdatei

Das reicht meistens aus. Ergänze die globale Anweisungsdatei jedes Hosts, den du nutzt, um eine Zeile:

| Host | Datei |
|---|---|
| Claude Code | `~/.claude/CLAUDE.md` |
| Codex CLI | `~/.codex/AGENTS.md` |
| Antigravity | `~/.gemini/GEMINI.md` |
| OpenCode | `~/.config/opencode/AGENTS.md` |
| Grok CLI | `~/.grok/AGENTS.md` |

```text
Antworte mir immer auf Deutsch. Lass Code, Befehle, Pfade und Bezeichner unverändert.
```

### Option 2: eine persönliche Erweiterung, die die Regel wiederholt

In langen Sitzungen kann der Agent wieder in eine andere Sprache wechseln. Ein lokales Plugin kann die Regel an jede Nachricht anhängen.
Es liegt in deinem Datenordner außerhalb dieses Repositorys und bleibt bei Updates unverändert.

1. Lege `~/.dotskills/local-plugins/reply-language/` mit diesen vier Dateien an.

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

   `hooks-handlers/on-prompt.mjs`, mit deiner Regel in `RULE`

   ```js
   const RULE = "Antworte mir immer auf Deutsch.";
   console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: RULE } }));
   ```

2. Trage es in `~/.dotskills/config.json` ein:

   ```json
   { "version": 1, "localPlugins": [{ "name": "local/reply-language", "source": "folder" }] }
   ```

3. Führe `dotskills install` aus und starte eine neue Sitzung.

Um Antworten in der falschen Sprache auch abzulehnen, ergänze einen `Stop`-Hook, der `last_assistant_message` liest und
`{"decision": "block", "reason": "..."}` ausgibt. Begrenze, wie oft er blockiert, damit die Sitzung nicht in eine Schleife gerät.

### Ausgabesprache der CLI

Hilfe, Fehler und Berichte sind standardmäßig auf Englisch. Koreanisch wird verwendet, wenn `DOTSKILLS_LANG` den Wert `ko` hat oder nicht gesetzt
ist und die Systemsprache Koreanisch ist. Mit `DOTSKILLS_LANG=en` ist die Ausgabe immer auf Englisch. Die Einstellung ändert nicht, in welcher Sprache dein
Agent antwortet. Siehe [Ausgabesprache](../reference/cli.md#output-language).

### Was noch von Koreanisch abhängt

- Die meisten Skill-Texte, die Meldungen der Hooks und ein Teil der Ausgabe von Installationsprogramm und Engine.
- `decision-memory` erkennt nur koreanische Formulierungen, wenn es den Agenten daran erinnert, eine Entscheidung festzuhalten. Festhalten und
  Suchen funktionieren in jeder Sprache. Japanisch und Chinesisch haben keine Leerzeichen zwischen Wörtern, daher werden verwandte Entscheidungen
  selten automatisch gefunden. Nutze dort `dm.mjs search`.
- `humanizer-ko` bearbeitet nur koreanische Texte.

## Dokumentation

Diese Seiten gehören zum Repository und passen zur geklonten Version (auf Englisch):

| Referenzseite | Inhalt |
|---|---|
| [CLI](../reference/cli.md) | Befehle, Optionen, Exitcodes und Ausgabesprache |
| [Hub](../reference/hub.md) | Issue-Status, Nachweise, gleichzeitiges Bearbeiten und Datenbank-Upgrade |
| [Guardrails](../reference/guardrails.md) | `hub-workflow-guard` und `py-guard` |
| [Troubleshooting](../reference/troubleshooting.md) | Installation der Engine, mehrere Hosts und häufige Fehler |
| [Project cards and PR evals](../guide.md) | `GUIDE.md`, `test-affected` und `eval-gate` |

Mehr Hintergrund bietet das Wiki:

| Wiki-Seite | Inhalt |
|---|---|
| [Home](https://github.com/ChibiKit/dotskills/wiki) | Überblick und Lesereihenfolge |
| [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started) | Installieren, aktualisieren und entfernen je Betriebssystem |
| [Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts) | Was wo installiert wird, und die Grenzen der Hosts |
| [CLI Reference](https://github.com/ChibiKit/dotskills/wiki/CLI-Reference) | Befehle, Optionen, Exit-Codes und Konfiguration |
| [Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog) | Alle 16 Plugins, und wie du eigene schreibst |
| [Hooks and Guardrails](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails) | Hook-Ereignisse, Blockierregeln und Projektschutz |
| [Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode) | Entscheidungen festhalten und gespeicherte Ausgaben durchsuchen |
| [Architecture](https://github.com/ChibiKit/dotskills/wiki/Architecture) | Bestandteile, Datenfluss und Sicherheitsregeln |
| [Benchmarks](https://github.com/ChibiKit/dotskills/wiki/Benchmarks) | Gemessene Vergleiche, Bedingungen und Befehle |
| [Troubleshooting and FAQ](https://github.com/ChibiKit/dotskills/wiki/Troubleshooting-and-FAQ) | Diagnose und bekannte Einschränkungen |
| [Contributing](https://github.com/ChibiKit/dotskills/wiki/Contributing) | Tests, Konventionen und Übersetzungsregeln |

## Mitwirken

Eröffne vor größeren Änderungen ein Issue. Pull Requests brauchen Tests. Führe vor dem Einreichen diese Befehle aus und
verwende in Testdaten erfundene Pfade und Namen:

```sh
node scripts/test-all.mjs
cargo test --locked --manifest-path engine/Cargo.toml
```

Wie du eine Übersetzung korrigierst, steht im
[Leitfaden für Beiträge](https://github.com/ChibiKit/dotskills/wiki/Contributing#translations).

## Lizenz

[MIT](../../LICENSE). Material von Dritten behält seine eigene Lizenz und ist in [NOTICE](../../NOTICE) aufgeführt. Die
SVG-Diagramme folgen den Stilregeln von
[diagram-design](https://github.com/cathrynlavery/diagram-design) (MIT).
