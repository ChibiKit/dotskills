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

![Das Installationsprogramm richtet Claude Code, Codex CLI, Antigravity, OpenCode und Grok CLI ein. Alle fünf rufen gemeinsame Node.js-Hooks auf, die eine Rust-Engine mit SQLite-FTS5-Speicher nutzen und das Entscheidungsgedächtnis lesen.](../diagrams/architecture.svg)

> Dieses Dokument ist eine Übersetzung der [englischen README](../../README.md). Bei Abweichungen gilt die englische Fassung. Das Wiki ist auf Englisch.

## Warum dotskills

Coding-Agenten vergessen Entscheidungen, füllen ihren Kontext mit Logs und lassen Worktrees
zurück. Wer mehrere Agenten nutzt, muss außerdem jeden einzeln einrichten. dotskills erledigt das
einmal auf deinem Rechner, und zwar für jeden Agenten, den es findet.

| Aufgabe | Vorher | Nachher |
|---|---|---|
| Ein langes Test- oder Build-Log lesen | Das Log belegt den Kontext bis zur Grenze des Hosts | Der Agent bekommt die Fehler und eine kurze Zusammenfassung. Der volle Text ist durchsuchbar, solange er gespeichert ist, standardmäßig 48 Stunden |
| Sich an eine Entscheidung erinnern | Alte Chats oder Notizen durchsuchen | Passende Entscheidungen werden deinem Prompt hinzugefügt |
| Eine Entscheidung ändern | Die alte taucht immer wieder auf | `--replaces` setzt sie außer Kraft, und `dm.mjs check` zeigt offene Checklistenpunkte, die sie noch nennen |
| Eine neue Claude-Code-Sitzung beginnen | Noch einmal erklären, was schon versucht wurde | Ein Hook stellt das `JOURNAL.md` des Projekts wieder her, falls vorhanden |
| Nach einem Push aufräumen | Gemergte Worktrees von Hand löschen | Gemergte, saubere Worktrees werden entfernt. Im Zweifel bleiben sie erhalten |
| Mehrere Agenten einrichten | Die Hook-Einstellungen jedes Hosts bearbeiten | Ein `install` deckt alle gefundenen Hosts ab, `uninstall` macht es rückgängig |

Der Kern enthält keine Telemetrie, und die Kern-Plugins senden deine Daten nirgendwohin. Die meisten Skill-Texte und
Befehlsausgaben sind derzeit auf Koreanisch. Skills funktionieren mit Prompts in jeder Sprache, und die
[Sprache der Antworten](#sprache-der-antworten) kannst du selbst festlegen.

## Unterstützte Hosts

Das Installationsprogramm erkennt vorhandene Hosts und überspringt die übrigen.

| Funktion | Claude Code | Codex CLI | Antigravity | OpenCode ¹ | Grok CLI |
|---|:---:|:---:|:---:|:---:|:---:|
| `context-mode` | Ersetzt die Ausgabe | Fügt eine Zusammenfassung an ² | Ersetzt die Ausgabe | Ersetzt die Ausgabe | Ersetzt die Ausgabe |
| `decision-memory` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `verify-harness` | ✅ | ✅ | ✅ | Nur Skill | ✅ ³ |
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
| Windows 11, x64 | Hauptplattform. Hier laufen Tests und Benchmarks | Wird mit Rust gebaut |
| Windows 10, x64 | Gleicher Code wie unter Windows 11. Nicht eigens getestet | Wird mit Rust gebaut |
| macOS und Linux, x64 und arm64 | Code ist vorhanden, wurde für diese Version aber nicht getestet | Wird mit Rust gebaut |

Speicherorte und Grenzen der einzelnen Hosts stehen unter
[Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts).

## Schnellstart

Du brauchst Git und Node.js: in der 22.x-Reihe ab 22.16, sonst ab 24. Node.js 23 fehlt die
SQLite-Volltextsuche, die `decision-memory` braucht. Für `context-mode` und das Aufräumen temporärer Ordner
brauchst du außerdem [Rust](https://rustup.rs): Es gibt noch keine vorgefertigte Engine, deshalb wird sie bei
der Installation auf deinem Rechner gebaut. Die übrigen Kern-Plugins kommen mit Node.js aus.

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

Um `dotskills` statt `node scripts/cli.mjs` zu tippen, nimm `~/.dotskills/bin` in deinen `PATH` auf. Dieses
Programm ist die Engine und existiert daher nur, wenn Rust verfügbar war. `dotskills uninstall` macht die
Installation rückgängig und behält deine Entscheidungen, Journale und Einstellungen. Hinweise zu Updates und
Betriebssystemen stehen unter [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started).

## Hauptfunktionen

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
| `modular-build` | Pflegt eine Modulkarte und meldet zu große Dateien |
| `verify-harness` | Prüft, ob dokumentierte Befehle zum Code passen, und blockiert fest eingetragene Geheimnisse |
| `blind-audit` | Koordiniert unabhängige Reviews. Inaktiv, bis ein Projekt es einschaltet |
| `maintenance` | Entfernt alte temporäre Ordner und gemergte Worktrees |

| Optionales Plugin | Zweck |
|---|---|
| `daily-simplify` | Schlägt anhand lokaler Belege Aufräumarbeiten vor und ändert nichts |
| `gortex` | Werkzeuge für Codegraphen. Lädt ein Fremdprogramm von GitHub |
| `humanizer-ko` | Überarbeitet koreanische Texte, die maschinell klingen |
| `impeccable` | Entwirft, beurteilt und verfeinert Oberflächen. Lädt beim ersten Start eine etwa 22 MB große Fremd-Engine und prüft deren SHA-256 |
| `jev` | Sendet Text, den du beurteilen lässt, an eine externe API. Braucht deinen eigenen Schlüssel |
| `master-prompt` | Ergänzt die globalen Anweisungen jedes Hosts um gemeinsame Arbeitsregeln |
| `parallel-orchestration` | Hilft, Arbeit auf mehrere Agenten zu verteilen |
| `task-observer` | Macht aus wiederkehrenden Reibungen Verbesserungen an Skills |
| `visual-briefing` | Vergleicht geprüfte Änderungen auf einer Seite |

Du kannst auch eigene Plugins hinzufügen. Mehr dazu im
[Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog).

### Hooks

Hooks laufen an festen Punkten einer Sitzung. Das Verhalten hängt also nicht davon ab, ob der Agent an eine
Regel denkt. Sie fügen Entscheidungen in einen Prompt ein, kürzen Ausgaben oder lehnen einen Aufruf ab.

- `verify-harness` blockiert Änderungen, die API-Schlüssel, Tokens oder persönliche Home-Pfade in Quelldateien
  schreiben. **Außerhalb von Python-Projekten blockiert es auch das Schreiben von Python-Dateien.** Das
  [lässt sich ändern](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard).
- `maintenance` entfernt einen Worktree nur, wenn er sauber, gemergt und unbenutzt ist. Eine leere Datei
  `.dotskills-protect` im Projektstamm schaltet das Aufräumen für dieses Projekt ab.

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

Eine ersetzte Entscheidung erscheint nicht mehr in Suchen, Zusammenfassungen oder Prompts. Hooks fügen beim Start
der Sitzung eine Übersicht und bei jedem Prompt passende Entscheidungen hinzu.

### Kontextmodus

Gibt ein Befehl etwa 8 KB oder mehr aus, speichert `context-mode` den vollen Text in einem lokalen
SQLite-FTS5-Index. Der Agent sieht die Fehler, eine Zusammenfassung und eine `run_id` und kann den Rest durchsuchen:

```sh
dotskills context search --run <run_id> "TypeError"
dotskills context stats
```

Beide Speicher werden unter
[Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode) erklärt.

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

![context-mode verkleinerte ein Test-Log um 93,5 %, ein Build-Log um 94,2 % und eine JSON-Antwort um 96,1 %. Beim Aufräumen wurde kein geschützter Ordner versehentlich gelöscht.](../diagrams/benchmark-savings.svg)

| Beispiel für `context-mode` | Original | Zusammenfassung | Ersparnis |
|---|---:|---:|---:|
| Test-Log, 2 Fehlschläge | 24.957 B | 1.618 B | 93,5 % |
| Build-Log, 1 Fehler | 15.246 B | 887 B | 94,2 % |
| JSON-Antwort, 1 fehlerhafter Eintrag | 27.332 B | 1.065 B | 96,1 % |

Die Beispiele sind generierte Logs mit vielen Wiederholungen und lassen sich gut verkleinern. Abwechslungsreichere
Ausgaben schrumpfen weniger. Zum Nachmessen führst du in einem Klon diesen Befehl aus. Er braucht Rust und lässt deine
Einstellungen und Aufzeichnungen unberührt:

```sh
node benchmarks/run-bench.mjs
```

Suchzeiten und Aufräumergebnisse stehen in der
[vollständigen Ausgabe](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode#benchmarks).

## Sprache der Antworten

dotskills legt nicht fest, in welcher Sprache dein Agent antwortet. Kommt die Antwort in einer anderen Sprache,
ergänze die globale Anweisungsdatei jedes Hosts, den du nutzt, um eine Zeile:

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

Wechselt die Sprache in langen Sitzungen trotzdem, kannst du ein
[lokales Plugin](../../README.md#option-2-a-personal-overlay-that-repeats-the-rule) anlegen, das die Regel an jede
Nachricht anhängt (Anleitung auf Englisch).

## Dokumentation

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
