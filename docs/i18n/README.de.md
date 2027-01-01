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

Den gemessenen Vergleich findest du unter [Benchmarks](#ohne-und-mit-dotskills).

Der Kern enthält keine Telemetrie, und die Kern-Plugins senden deine Daten nirgendwohin. Die meisten Skill-Texte und
Befehlsausgaben sind derzeit auf Koreanisch. Skills funktionieren mit Prompts in jeder Sprache, und die
[Sprache der Antworten](#sprache-der-antworten) kannst du selbst festlegen.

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
  schreiben. **Außerhalb von Python-Projekten blockiert es auch das Schreiben von Python-Dateien.** Das
  [lässt sich ändern](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard).
- `maintenance` entfernt einen Worktree nur, wenn er sauber, gemergt und unbenutzt ist. Eine leere Datei
  `.dotskills-protect` im Projektstamm schaltet das Aufräumen für dieses Projekt ab.
- `node scripts/cli.mjs hook-mode rust` übergibt die Entscheidungs-Hooks an die Rust-Engine, `node scripts/cli.mjs hook-mode js` schaltet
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

node scripts/cli.mjs guide check --root <project>
node scripts/cli.mjs test-affected --root <project> --base main --explain
node scripts/cli.mjs eval-gate --base main --dry-run
```

Die letzten drei und `hook-mode` startest du im Klon. Das `dotskills`-Programm der Engine kennt sie noch nicht.

- `map` hält in einem lokalen Index fest, wofür jede Datei da ist. Eine Suche liefert höchstens drei Dateien statt der
  ganzen Karte.
- `guide` prüft `GUIDE.md`, eine höchstens 3 KB große Karteikarte zum Projekt.
- `test-affected` zeigt die Rust-, JavaScript-, TypeScript- und Python-Tests, die eine Änderung erreichen kann. Im
  Zweifel wählt es alle aus.
- `eval-gate` ist für die Arbeit an dotskills selbst gedacht. Es startet die Tests für Hooks, Skills, Karteikarte und
  CLI nur, wenn ein Commit diese Teile berührt.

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

### Ohne und mit dotskills

| Aufgabe | Ohne dotskills | Mit dotskills 1.46.0 | Unterschied |
|---|---|---|---:|
| Ein Test-Log mit 2 Fehlschlägen lesen | 24.957 B im Kontext | 1.618 B Zusammenfassung. Der volle Text bleibt mit SQLite FTS5 durchsuchbar | −93,5 % |
| Ein Modul in diesem Repository finden | `MODULE_MAP.md` lesen: 16.668 B, rund 4.167 Tokens | `map query --with-guide`: 358 B, rund 90 Tokens, in 25,2 ms | −97,9 % |
| Tests in einem generierten Projekt mit 10 Tests auswählen | Alle 10 starten | `test-affected` wählt 0 bei reiner Dokumentation, 1 bei einem Modul, 3 bei einem gemeinsam genutzten Modul | Je nach Änderung |
| Einen dotskills-Commit mit `eval-gate` prüfen | Ein Skill wurde geändert, die Tests für Hooks, Skills, Karteikarte und CLI laufen: 5.196,5 ms | Nur Dokumentation wurde geändert, sie werden übersprungen: 162,8 ms | −96,9 % |
| Fünf Hosts einrichten | Die Hook-Einstellungen jedes Hosts bearbeiten | Ein `install`, das jede Einstellungsdatei höchstens einmal schreibt | Nicht gemessen |

Der Wert für die Karte ist der Median aus fünf Suchen, die 115 bis 505 B lieferten. Die Zeit gilt für die Suche mit der mittleren Größe. Die `eval-gate`-Zeile vergleicht einen Commit, der einen Skill ändert, mit einem, der nur Dokumentation ändert, nicht denselben Commit vorher und nachher. Im generierten Projekt werden alle
10 Tests ausgewählt, sobald eine Datei ein Modul über einen berechneten Namen lädt. **Bei dotskills selbst ist das so: Für
jeden der letzten 20 Commits bis 1.46.0 wählte `test-affected` alle Tests aus.** Wie viel du sparst, hängt davon ab, wie
dein Code Module importiert.

### Von 1.44.4 bis 1.46.0

| Messgröße | 1.44.4 | 1.46.0 | Änderung |
|---|---:|---:|---:|
| Hook-Befehle beim Sitzungsstart, Kern-Plugins | 4 | 1 | −75 % |
| Sitzungsstart, bis alle Hooks fertig sind | 153,2 ms | 85,0 ms | −44,5 % |
| Wiederholte Entscheidungsprüfung, 1.000 Entscheidungen und 500 offene Aufgaben | 19,16 ms | 3,74 ms | −80,5 % |
| `node scripts/cli.mjs --help` | 73,9 ms | 55,7 ms | −24,6 % |
| Sechs große `SKILL.md`-Dateien zusammen | 95.617 B | 9.717 B | −89,8 % |
| Dateien mit Sitzungszustand, generiert, 5 % aktuell | 37.801 | 1.891 | −95,0 % |
| `context.db`, generiert, 260 gespeicherte Ausgaben | 93,9 MB | 16,5 MB | −82,4 % |
| Hook-Zustand in Rust, 30 Prozesse, 15.000 Operationen | — | 0 Sperrfehler, Median 0,08 ms | Neu |

Die letzten drei Zeilen stammen aus den Tests der Engine mit generierten Daten. Die Zustandsdateien werden weniger, weil
Sitzungen gelöscht werden, die 7 Tage nicht benutzt wurden. `context.db` schrumpft, weil der Index den Text nicht mehr
doppelt speichert und weil die Grenze von 20 MiB nur die 79 zuletzt benutzten Ausgaben behält.

Gemessen unter Windows 11 x64 mit 64 GB RAM, Node.js 26.15.1 und Rust 1.101.0. Zeiten sind Mediane und hängen vom Rechner
ab. Tokens sind als Bytes geteilt durch 4 geschätzt. Alle Ergebnisse und die Befehle stehen im
[Wiki](https://github.com/ChibiKit/dotskills/wiki/Benchmarks).

Die Feldmessungen aus 96 Tagen Produktionsprotokollen stehen in der [englischen README](../../README.md#field-measurements-96-day-production-log).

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
