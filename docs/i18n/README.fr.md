<div align="center">

# dotskills

**Skills, hooks et mémoire locale portables pour les agents de code.**<br/>
Une installation, cinq hôtes, aucune configuration obligatoire.

[![Release](https://img.shields.io/github/v/release/ChibiKit/dotskills?color=4f5d75)](https://github.com/ChibiKit/dotskills/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-4f5d75)](../../LICENSE)
[![Node.js 22.16+ or 24+](https://img.shields.io/badge/node-22.16%2B%20%7C%2024%2B-4f5d75)](https://nodejs.org)
[![Hosts: 5](https://img.shields.io/badge/hosts-5-ef8354)](#hôtes-pris-en-charge)
[![Docs: Wiki](https://img.shields.io/badge/docs-wiki-ef8354)](https://github.com/ChibiKit/dotskills/wiki)

[English](../../README.md) | [한국어](README.ko.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [Español](README.es.md) | Français | [Deutsch](README.de.md)

[Démarrage rapide](#démarrage-rapide) · [Hôtes pris en charge](#hôtes-pris-en-charge) · [Fonctions principales](#fonctions-principales) · [Architecture](#architecture) · [Wiki](https://github.com/ChibiKit/dotskills/wiki)

</div>

![L’installateur configure Claude Code, Codex CLI, Antigravity, OpenCode et Grok CLI. Les cinq appellent les mêmes hooks Node.js, qui utilisent un moteur Rust avec un stockage SQLite FTS5 et lisent la mémoire des décisions.](../diagrams/architecture.svg)

> Ce document est une traduction du [README anglais](../../README.md). En cas de différence, la version anglaise fait foi. Le wiki est en anglais.

## Pourquoi dotskills

Les agents de code oublient les décisions, remplissent leur contexte de logs et laissent traîner des
worktrees. Si vous en utilisez plusieurs, il faut aussi configurer chacun à la main. dotskills règle
tout cela en une fois, sur votre machine, pour chaque agent trouvé.

| Tâche | Avant | Après |
|---|---|---|
| Lire un long log de test ou de build | Le log occupe le contexte, jusqu’à la limite de l’hôte | L’agent reçoit les erreurs et un court résumé. Vous pouvez chercher dans le texte complet tant qu’il est conservé, 48 heures par défaut |
| Retrouver une décision | Fouiller d’anciennes discussions ou notes | Les décisions liées sont ajoutées à votre prompt |
| Changer une décision | L’ancienne revient sans cesse | `--replaces` la retire et `dm.mjs check` liste les tâches ouvertes de la checklist qui la citent encore |
| Ouvrir une nouvelle session Claude Code | Réexpliquer ce qui a été essayé | Un hook restaure le `JOURNAL.md` du projet, s’il existe |
| Nettoyer après un push | Supprimer à la main les worktrees fusionnés | Les worktrees propres et fusionnés sont supprimés. En cas de doute, ils sont conservés |
| Configurer plusieurs agents | Modifier les hooks de chaque hôte | Un seul `install` couvre tous les hôtes trouvés, et `uninstall` annule tout |

La comparaison mesurée se trouve dans les [benchmarks](#sans-et-avec-dotskills).

Le cœur n’a pas de télémétrie et les plugins de base n’envoient vos données nulle part. Pour l’instant, la plupart
des textes de skills et des sorties de commandes sont en coréen. Les skills acceptent des prompts dans toutes
les langues, et vous pouvez [choisir la langue des réponses](#langue-des-réponses).

## Hôtes pris en charge

L’installateur détecte les hôtes présents et ignore les autres.

| Fonction | Claude Code | Codex CLI | Antigravity | OpenCode ¹ | Grok CLI |
|---|:---:|:---:|:---:|:---:|:---:|
| `context-mode` | Remplace la sortie | Ajoute un résumé ² | Remplace la sortie | Remplace la sortie | Remplace la sortie |
| `decision-memory` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `verify-harness` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `blind-audit` | ✅ | ✅ | ✅ | — | ✅ ³ |
| `maintenance` : worktrees après un push | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `maintenance` : anciens dossiers temporaires | ✅ | ✅ ⁴ | — | — | — |
| `project-journal`, `modular-build` | ✅ | — | — | — | — |
| En option : skills à la demande ⁵ | ✅ | ✅ | ✅ | ✅ | ✅ |
| En option : `parallel-orchestration` | ✅ | ✅ | — | — | — |
| En option : `gortex` | ✅ | ✅ ⁴ | ✅ | — | — |
| En option : `jev` | ✅ | — | ✅ | — | ✅ ³ |
| Vos propres plugins | ✅ | ✅ | ✅ | ✅ | ✅ |

¹ Les hooks d’OpenCode ont besoin d’un `opencode.json` existant. Si vous n’en avez pas, créez-en un qui contient `{}`.<br/>
² Codex conserve la sortie d’origine : `context-mode` n’y économise donc pas de contexte.<br/>
³ En session interactive, Grok CLI n’exécute les hooks que dans les dossiers de confiance. Lancez `/hooks-trust` une fois par projet.<br/>
⁴ Dans Codex, ces hooks viennent du marketplace de plugins de dotskills. Lancez une fois `codex plugin marketplace add https://github.com/chibikit/dotskills.git`, puis relancez `install`.<br/>
⁵ `daily-simplify`, `humanizer-ko`, `impeccable`, `master-prompt`, `task-observer`, `visual-briefing`.

| Plateforme | État | Moteur |
|---|---|---|
| Windows 11, x64 | Plateforme principale. Les tests et benchmarks y sont exécutés | Compilé avec Rust |
| Windows 10, x64 | Même code que Windows 11. Pas testé séparément | Compilé avec Rust |
| macOS et Linux, x64 et arm64 | Le code existe, mais n’a pas été testé pour cette version | Compilé avec Rust |

Les emplacements des fichiers et les limites de chaque hôte sont décrits dans
[Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts).

## Démarrage rapide

Il vous faut Git et Node.js : 22.16 ou plus récent dans la branche 22.x, sinon 24 ou plus récent. Il manque à
Node.js 23 la recherche plein texte de SQLite dont `decision-memory` a besoin. Installez aussi [Rust](https://rustup.rs) si vous voulez
`context-mode` et le nettoyage des dossiers temporaires : aucun moteur précompilé n’est encore publié, donc
l’installateur le compile sur votre machine. Les autres plugins de base n’ont besoin que de Node.js.

```sh
# Clone somewhere permanent. The installed commands refer back to this folder.
git clone https://github.com/ChibiKit/dotskills.git
cd dotskills

node scripts/cli.mjs install --dry-run   # preview, changes nothing
node scripts/cli.mjs install
node scripts/cli.mjs doctor              # check the result
```

Clonez le dépôt dans un dossier que vous ne déplacerez pas et ne supprimerez pas : les commandes installées
continuent de s’y référer. Redémarrez votre agent et ouvrez un dépôt Git. Les plugins de base sont prêts.

Pour taper `dotskills` au lieu de `node scripts/cli.mjs`, ajoutez `~/.dotskills/bin` à votre `PATH`. Ce
programme est le moteur : il n’est donc présent que si Rust était disponible. `dotskills uninstall` annule
l’installation et conserve vos décisions, journaux et réglages. La mise à jour et les notes par système sont
dans [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started).

## Fonctions principales

### Skills

Les sept plugins de base sont activés par défaut. Les neuf plugins en option s’installent à la demande :

```sh
dotskills enable visual-briefing
dotskills install
```

| Plugin de base | Rôle |
|---|---|
| `context-mode` | Stocke localement les longues sorties et donne à l’agent un court résumé. Nécessite le moteur |
| `decision-memory` | Enregistre les décisions du projet et rappelle à l’agent celles en vigueur |
| `project-journal` | Garde les découvertes, les impasses et les prochaines étapes d’une session à l’autre |
| `modular-build` | Tient à jour une carte des modules et signale les fichiers trop gros |
| `verify-harness` | Vérifie que les commandes documentées correspondent au code et bloque les secrets écrits en dur |
| `blind-audit` | Coordonne des relectures indépendantes. Inactif tant qu’un projet ne l’active pas |
| `maintenance` | Supprime les vieux dossiers temporaires et les worktrees fusionnés |

| Plugin en option | Rôle |
|---|---|
| `daily-simplify` | Propose des nettoyages à partir de données locales, sans rien modifier |
| `gortex` | Outils de graphe de code. Télécharge un binaire tiers depuis GitHub |
| `humanizer-ko` | Corrige les textes coréens qui semblent écrits par une machine |
| `impeccable` | Conçoit, critique et peaufine des interfaces. Le premier lancement télécharge un moteur tiers d’environ 22 Mo et vérifie son SHA-256 |
| `jev` | Envoie à une API externe le texte que vous soumettez à son jugement. Nécessite votre propre clé |
| `master-prompt` | Ajoute des règles de travail communes aux instructions globales de chaque hôte. L’une d’elles demande de vérifier le jour même la disponibilité, la licence commerciale, le coût et la langue avant de choisir un modèle d’IA |
| `parallel-orchestration` | Aide à répartir le travail entre plusieurs agents |
| `task-observer` | Transforme les frictions récurrentes en améliorations de skills |
| `visual-briefing` | Compare sur une page les changements vérifiés |

Vous pouvez aussi ajouter vos propres plugins : voir le
[Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog).

### Hooks

Les hooks s’exécutent à des moments fixes de la session. Le résultat ne dépend donc pas de la mémoire de
l’agent. Ils ajoutent des décisions à un prompt, raccourcissent la sortie d’un outil ou refusent un appel.

- `verify-harness` bloque les modifications qui écrivent des clés d’API, des jetons ou des chemins personnels
  dans le code source. **En dehors des projets Python, il bloque aussi l’écriture de fichiers Python.** Ce
  comportement [est modifiable](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard).
- `maintenance` ne supprime un worktree que s’il est propre, fusionné et inutilisé. Un fichier
  `.dotskills-protect` vide à la racine d’un projet y désactive le nettoyage.
- `node scripts/cli.mjs hook-mode rust` confie les hooks de décisions au moteur Rust, et `node scripts/cli.mjs hook-mode js` revient
  aussitôt en arrière. La valeur par défaut est `js`.

Tous les hooks et leurs limites sont décrits dans
[Hooks and Guardrails](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails).

### Mémoire des décisions

Les décisions sont stockées dans une base SQLite locale, une par dépôt. Tous ses worktrees la partagent.

```sh
dm="$HOME/.dotskills/decision-memory/scripts/dm.mjs"
# "add" prints the id of the new record. Use that id with --replaces.
node "$dm" add decision --text "Use SQLite for local state"
node "$dm" add decision --text "Use Postgres for shared state" --replaces <id>
node "$dm" search "state"
node "$dm" check
```

Une décision remplacée n’apparaît plus dans les recherches, les résumés ni les prompts. Les hooks utilisent les
enregistrements en deux temps :

1. Au début de la session, l’agent reçoit une liste de numéros avec un résumé d’une ligne, 2 Ko au plus.
2. Avant l’exécution d’un outil, seuls comptent les enregistrements dont la portée correspond. Ceux qui sont critiques,
   liés à la sécurité ou à une action destructrice arrêtent l’appel une fois par session. Les autres sont ajoutés au
   contexte.

Le niveau et la portée s’indiquent ainsi : `--grade destructive --scope "git push"`. Les décisions liées sont toujours
ajoutées à chaque prompt.

### Mode contexte

Quand une commande affiche environ 8 Ko ou plus, `context-mode` enregistre le texte complet dans un index
SQLite FTS5 local. L’agent voit les erreurs, un résumé et un `run_id`, et peut chercher dans le reste :

```sh
dotskills context search --run <run_id> "TypeError"
dotskills context stats
```

Les deux stockages sont expliqués dans
[Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode).

### Carte du projet et choix des tests

Avec ces commandes, l’agent lit moins de code et lance moins de tests. Elles sont disponibles sans activation et
n’exécutent rien que vous n’ayez demandé.

```sh
dotskills map index
dotskills map query hook bridge --with-guide

node scripts/cli.mjs guide check --root <project>
node scripts/cli.mjs test-affected --root <project> --base main --explain
node scripts/cli.mjs eval-gate --base main --dry-run
```

Lancez les trois dernières, ainsi que `hook-mode`, depuis le clone. Le programme `dotskills` du moteur ne les prend pas encore en charge.

- `map` garde dans un index local le rôle de chaque fichier. Une recherche renvoie trois fichiers au plus, et non la
  carte entière.
- `guide` vérifie `GUIDE.md`, une fiche de 3 Ko au plus qui décrit le projet.
- `test-affected` affiche les tests Rust, JavaScript, TypeScript et Python qu’une modification peut atteindre. En cas
  de doute, il les choisit tous.
- `eval-gate` sert à travailler sur dotskills lui-même. Il ne lance les tests des hooks, des skills, de la fiche et de
  la CLI que si un commit y touche.

## Architecture

```mermaid
flowchart LR
    agent["Votre agent<br/>(5 hôtes)"] -->|"session, prompt, outil<br/>et fin de tour"| hooks["Hooks<br/>Node.js"]
    hooks -->|"longue sortie"| engine["Moteur<br/>Rust"]
    engine --> context[("context.db<br/>SQLite FTS5")]
    hooks -->|"décisions"| decisions[("decision-memory<br/>SQLite")]
    hooks -->|"découvertes"| journal["JOURNAL.md"]
    hooks -->|"résumé, décisions liées<br/>ou refus"| agent
```

Le moteur, les deux bases, vos réglages et l’état de l’installateur se trouvent dans `~/.dotskills`. Les
journaux restent dans votre dépôt. Pour les détails, voir
[Architecture](https://github.com/ChibiKit/dotskills/wiki/Architecture).

## Configurations recommandées

Commencez au niveau 1. Passez au suivant quand les erreurs non relues ou l’attente vous coûtent plus cher que
des agents supplémentaires.

1. **Un seul agent.** Un agent avec les plugins de base. C’est ce que donne `install`.
2. **Un développeur et un relecteur à l’aveugle.** Une seconde session, toute neuve, relit le diff sans connaître
   le raisonnement de la première. Arrêtez après deux tours. `blind-audit` peut imposer cette procédure.
3. **Trois couches.** Vous parlez à un seul coordinateur. Chaque domaine indépendant a son orchestrateur, des
   agents dans des worktrees séparés et un nouveau relecteur à chaque tour. dotskills donne des conseils mais ne
   lance pas les agents à votre place.

![L’utilisateur parle à un coordinateur. Celui-ci confie le travail à des orchestrateurs par domaine, qui font tourner des agents dans des worktrees isolés et envoient chaque diff à un nouveau relecteur à l’aveugle.](../diagrams/orchestration-3layer.svg)

| Niveau | Mesuré | Attendu, non mesuré |
|---|---|---|
| 1. Un seul agent | De 93,5 % à 96,1 % d’octets en moins sur trois échantillons générés, sauf dans Codex. 0 dossier protégé sur 100 supprimé par erreur | Plus de place pour la tâche, moins de réexplications |
| 2. Relecteur à l’aveugle | Pas de benchmark | Les problèmes sont repérés avant la fusion. La relecture coûte des tokens et du temps |
| 3. Trois couches | Pas de benchmark | Les tâches indépendantes avancent en parallèle. Le total de tokens augmente en général |

## Benchmarks

![context-mode a réduit un log de test de 93,5 %, un log de build de 94,2 % et une réponse JSON de 96,1 %. Le nettoyage n’a supprimé aucun dossier protégé par erreur.](../diagrams/benchmark-savings.svg)

| Échantillon `context-mode` | Brut | Résumé | Réduction |
|---|---:|---:|---:|
| Log de test, 2 échecs | 24 957 o | 1 618 o | 93,5 % |
| Log de build, 1 erreur | 15 246 o | 887 o | 94,2 % |
| Réponse JSON, 1 élément anormal | 27 332 o | 1 065 o | 96,1 % |

Les échantillons sont des logs générés et répétitifs, qui se compressent bien. Une sortie plus variée est moins
réduite. Pour refaire la mesure, lancez cette commande dans un clone. Elle nécessite Rust et ne touche ni à vos
réglages ni à vos données :

```sh
node benchmarks/run-bench.mjs
```

### Sans et avec dotskills

| Tâche | Sans dotskills | Avec dotskills 1.46.0 | Écart |
|---|---|---|---:|
| Lire un log de test avec 2 échecs | 24 957 o dans le contexte | Résumé de 1 618 o. Le texte complet reste consultable avec SQLite FTS5 | −93,5 % |
| Trouver un module dans ce dépôt | Lire `MODULE_MAP.md` : 16 668 o, environ 4 167 tokens | `map query --with-guide` : 358 o, environ 90 tokens, en 25,2 ms | −97,9 % |
| Choisir les tests d’un projet généré qui en compte 10 | Lancer les 10 | `test-affected` en choisit 0 pour la documentation, 1 pour un module, 3 pour un module partagé | Selon la modification |
| Vérifier un commit de dotskills avec `eval-gate` | Une skill a changé, les tests des hooks, des skills, de la fiche et de la CLI sont lancés : 5 196,5 ms | Seule la documentation a changé, ils sont sautés : 162,8 ms | −96,9 % |
| Configurer cinq hôtes | Modifier les hooks de chaque hôte | Un seul `install`, qui écrit chaque fichier de réglages une fois au plus | Non chronométré |

La valeur de la carte est la médiane de cinq recherches, qui ont renvoyé de 115 à 505 o. Le temps est celui de la recherche de taille médiane. La ligne `eval-gate` compare un commit qui modifie une skill à un commit qui ne touche que la documentation, et non un même commit avant et après. Dans le projet généré, les
10 tests sont choisis dès qu’un fichier charge un module par un nom calculé. **dotskills est dans ce cas : pour chacun de
ses 20 derniers commits jusqu’à la 1.46.0, `test-affected` a choisi tous les tests.** Le gain dépend de la façon dont
votre code importe ses modules.

### De la 1.44.4 à la 1.46.0

| Mesure | 1.44.4 | 1.46.0 | Évolution |
|---|---:|---:|---:|
| Commandes de hook au début de session, plugins de base | 4 | 1 | −75 % |
| Début de session jusqu’à la fin de tous les hooks | 153,2 ms | 85,0 ms | −44,5 % |
| Contrôle répété des décisions, 1 000 décisions et 500 tâches ouvertes | 19,16 ms | 3,74 ms | −80,5 % |
| `node scripts/cli.mjs --help` | 73,9 ms | 55,7 ms | −24,6 % |
| Six gros fichiers `SKILL.md` au total | 95 617 o | 9 717 o | −89,8 % |
| Fichiers d’état de session, données générées, 5 % récents | 37 801 | 1 891 | −95,0 % |
| `context.db`, données générées, 260 sorties enregistrées | 93,9 MB | 16,5 MB | −82,4 % |
| État des hooks en Rust, 30 processus, 15 000 opérations | — | 0 erreur de verrou, médiane de 0,08 ms | Nouveau |

Les trois dernières lignes viennent des tests du moteur, avec des données générées. Les fichiers d’état diminuent parce que
les sessions inutilisées depuis 7 jours sont supprimées. `context.db` est plus petit parce que l’index n’enregistre plus le
texte en double et parce que la limite de 20 Mio ne garde que les 79 sorties utilisées le plus récemment.

Mesuré sous Windows 11 x64 avec 64 Go de RAM, Node.js 26.15.1 et Rust 1.101.0. Les temps sont des médianes et dépendent de
la machine. Les tokens sont estimés en divisant les octets par 4. Tous les résultats et les commandes sont dans le
[wiki](https://github.com/ChibiKit/dotskills/wiki/Benchmarks).

Les mesures de terrain tirées de 96 jours de journaux de production se trouvent dans le [README en anglais](../../README.md#field-measurements-96-day-production-log).

## Langue des réponses

dotskills ne fixe pas la langue dans laquelle votre agent répond. S’il répond dans une autre langue, ajoutez une
ligne au fichier d’instructions globales de chaque hôte utilisé :

| Hôte | Fichier |
|---|---|
| Claude Code | `~/.claude/CLAUDE.md` |
| Codex CLI | `~/.codex/AGENTS.md` |
| Antigravity | `~/.gemini/GEMINI.md` |
| OpenCode | `~/.config/opencode/AGENTS.md` |
| Grok CLI | `~/.grok/AGENTS.md` |

```text
Réponds-moi toujours en français. Laisse le code, les commandes, les chemins et les identifiants tels quels.
```

Si la langue change à nouveau pendant les longues sessions, vous pouvez créer un
[plugin local](../../README.md#option-2-a-personal-overlay-that-repeats-the-rule) qui ajoute la règle à chaque
message (instructions en anglais).

## Documentation

| Page du wiki | Contenu |
|---|---|
| [Home](https://github.com/ChibiKit/dotskills/wiki) | Présentation et ordre de lecture |
| [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started) | Installer, mettre à jour et désinstaller sur chaque système |
| [Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts) | Ce qui est installé dans chaque hôte, et ses limites |
| [CLI Reference](https://github.com/ChibiKit/dotskills/wiki/CLI-Reference) | Commandes, options, codes de sortie et configuration |
| [Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog) | Les 16 plugins, et comment écrire les vôtres |
| [Hooks and Guardrails](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails) | Événements, règles de blocage et protection des projets |
| [Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode) | Enregistrer des décisions et chercher dans les sorties stockées |
| [Architecture](https://github.com/ChibiKit/dotskills/wiki/Architecture) | Composants, flux de données et règles de sûreté |
| [Benchmarks](https://github.com/ChibiKit/dotskills/wiki/Benchmarks) | Comparaisons mesurées, conditions et commandes |
| [Troubleshooting and FAQ](https://github.com/ChibiKit/dotskills/wiki/Troubleshooting-and-FAQ) | Diagnostic et limites connues |
| [Contributing](https://github.com/ChibiKit/dotskills/wiki/Contributing) | Tests, conventions et règles de traduction |

## Contribuer

Ouvrez une issue avant de commencer un gros changement. Les pull requests doivent contenir des tests. Lancez ces
commandes avant l’envoi, et utilisez des chemins et des noms fictifs dans les données de test :

```sh
node scripts/test-all.mjs
cargo test --locked --manifest-path engine/Cargo.toml
```

Pour corriger une traduction, suivez le
[guide de contribution](https://github.com/ChibiKit/dotskills/wiki/Contributing#translations).

## Licence

[MIT](../../LICENSE). Les éléments tiers gardent leur propre licence et sont listés dans [NOTICE](../../NOTICE).
Les schémas SVG suivent les règles de style de
[diagram-design](https://github.com/cathrynlavery/diagram-design) (MIT).
