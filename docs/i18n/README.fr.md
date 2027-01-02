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

![L’installateur configure Claude Code, Codex CLI, Antigravity, OpenCode et Grok CLI. Les cinq appellent les mêmes hooks Node.js, qui utilisent un moteur Rust avec context.db, l’index de la carte des modules et runtime.db, la mémoire des décisions en deux étapes, ainsi que les fichiers GUIDE.md et JOURNAL.md de votre projet.](../diagrams/architecture.svg)

> Ce document est une traduction du [README anglais](../../README.md). En cas de différence, la version anglaise fait foi. Le wiki est en anglais.

## Pourquoi dotskills

Les agents de code oublient les décisions, remplissent leur contexte de logs et laissent traîner des
worktrees. Si vous en utilisez plusieurs, il faut aussi configurer chacun à la main. dotskills règle
tout cela en une fois, sur votre machine, pour chaque agent trouvé.

| Tâche | Sans dotskills | Avec dotskills |
|---|---|---|
| Lire un long log de test ou de build | Le log occupe le contexte, jusqu’à la limite de l’hôte | `context-mode` donne à l’agent les erreurs et un court résumé. Le texte complet reste consultable avec SQLite FTS5, 48 heures par défaut |
| Respecter les décisions prises | Fouiller d’anciennes discussions ou notes | `decision-memory` procède en deux étapes : des résumés d’une ligne au début de la session, puis, avant un appel d’outil, seulement les entrées qui le concernent. Les plus critiques bloquent l’appel une fois par session |
| Changer une décision | L’ancienne revient sans cesse | `--replaces` la retire et `dm.mjs check` liste les tâches ouvertes de la checklist qui la citent encore |
| Trouver le fichier à ouvrir | Lire toute la carte des modules | `map query --with-guide` renvoie trois fichiers au plus. Dans ce dépôt, cela fait 97,9 % de lecture en moins |
| Comprendre à quoi sert un projet | Le déduire du README et du code | Une fiche `GUIDE.md` de 3 Ko au plus : but, points d’entrée, vérifications, invariants et erreurs fréquentes |
| Choisir les tests après une modification | Tout lancer, ou deviner | `test-affected` liste les tests que la modification peut atteindre. En cas de doute, il les choisit tous |
| Vérifier un commit de dotskills lui-même | Lancer chaque fois les tests des hooks, des skills, de la fiche et de la CLI | `eval-gate` ne les lance que si le commit touche à ces parties |
| Choisir un modèle d’IA | Se fier à la mémoire de l’agent | Le plugin en option `master-prompt` demande quatre vérifications le jour même : disponibilité, licence commerciale, matériel et coût unitaire, adéquation à la langue et au domaine |
| Ouvrir une nouvelle session Claude Code | Réexpliquer ce qui a été essayé | Un hook restaure le `JOURNAL.md` du projet, s’il existe |
| Nettoyer après un push | Supprimer à la main les worktrees fusionnés | Les worktrees propres et fusionnés sont supprimés. En cas de doute, ils sont conservés |
| Configurer plusieurs agents | Modifier les hooks de chaque hôte | Un seul `install` couvre tous les hôtes trouvés, jusqu’à cinq. Chaque fichier de réglages est remplacé d’un coup, et `uninstall` annule tout |

La comparaison mesurée se trouve dans les [benchmarks](#sans-dotskills-vs-avec-dotskills).

Le cœur n’a pas de télémétrie et les plugins de base n’envoient vos données nulle part. Les skills acceptent des prompts dans toutes
les langues, et vous pouvez [choisir la langue des réponses](#langue-des-réponses). La sortie des commandes est en anglais par défaut,
et en coréen avec `DOTSKILLS_LANG=ko` ou si les paramètres régionaux du système sont coréens. La plupart des textes de skills sont
encore en coréen.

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
| Windows 11, x64 | Plateforme principale. Les tests et benchmarks y sont exécutés | Précompilé, ou compilé avec Rust |
| Windows 10, x64 | Même code que Windows 11. Pas testé séparément | Précompilé, ou compilé avec Rust |
| macOS et Linux, x64 et arm64 | Le code existe, mais n’a pas été testé pour cette version | Précompilé, ou compilé avec Rust |

Les emplacements des fichiers et les limites de chaque hôte sont décrits dans
[Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts).

## Démarrage rapide

Il vous faut Git et Node.js : 22.16 ou plus récent dans la branche 22.x, sinon 24 ou plus récent. Il manque à
Node.js 23 la recherche plein texte de SQLite dont `decision-memory` a besoin. L’installateur télécharge un moteur précompilé pour Windows,
macOS ou Linux et vérifie son SHA-256. Si aucun ne convient à votre machine, il le compile avec [Rust](https://rustup.rs). `context-mode`, le hub
et le nettoyage des dossiers temporaires ont besoin du moteur. Les autres plugins de base n’ont besoin que de Node.js.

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

Ajoutez `~/.dotskills/bin` à votre `PATH` pour lancer les commandes sous la forme `dotskills <command>` depuis
n’importe quel dossier. Ce programme est le moteur. S’il n’a pas pu être installé, lancez plutôt
`npm link` dans le clone. `map check` fonctionne sans le moteur. Le moteur natif est nécessaire pour `context`, `tmp-clean`, `hub`, `map index` et `map query`. La
désinstallation conserve vos décisions, journaux et réglages. La désinstallation, la mise à jour et les notes par système
sont décrites dans [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started) et dans la page de [dépannage](../reference/troubleshooting.md).

### Vérifier vos fichiers d’instructions

```sh
dotskills doctor --instructions          # audit en lecture seule
dotskills instructions                   # aperçu, ne modifie rien
dotskills instructions --only <IDs>      # Si les ID changent, relancez cet aperçu et utilisez le nouveau hash.
dotskills instructions --apply --only <IDs> --plan <hash>
dotskills instructions --restore <ID>
```

`doctor --instructions` présente sur un seul écran le fichier d’instructions principal de chacun des cinq hôtes : doublons, conflits, restes et marqueurs endommagés. La commande n’écrit rien, et `--json` affiche le rapport complet.

Par défaut, `instructions` ne produit qu’un aperçu. Pour appliquer les changements, indiquez les identifiants et l’empreinte du plan affichés dans celui-ci. Les fichiers sont d’abord sauvegardés, le texte non sélectionné reste tel quel, et rien n’est écrit si un fichier a changé entre-temps ou si ses marqueurs sont endommagés. `--restore` prend l’identifiant de l’application et conserve les fichiers que vous avez modifiés ensuite. Les messages suivent la [langue de sortie de la CLI](#langue-de-sortie-de-la-cli).

## Fonctions principales

### Nouveautés de la v2.1.0

- **Moteur précompilé.** Les versions publiées contiennent le moteur pour Windows, macOS et Linux. Rust ne sert que si vous voulez le compiler vous-même.
  Voir l’[installation du moteur](../reference/troubleshooting.md#engine-installation).
- **Contrôle du flux de travail.** Dans les projets qui utilisent le hub, `hub-workflow-guard` vérifie quatre points avant qu’un agent travaille : l’issue, la
  spécification approuvée, le brief à jour et l’appartenance des chemins. Les autres projets ne sont pas concernés. Voir les [garde-fous](../reference/guardrails.md#hub-workflow-guard).
- **CLI en anglais et en coréen.** Chaque commande accepte `--help`. `dotskills` seul affiche l’aide et se termine avec le code 0. Un argument manquant, une commande inconnue ou une option inconnue donne le code 2.
  Le `hub` et le binaire du moteur ont des [exceptions](../reference/cli.md#exit-codes). Voir la [référence de la CLI](../reference/cli.md).
- **Justificatifs liés à de vrais commits.** `R2Pass` et `Done` exigent un commit présent dans le dépôt et une revue du contenu actuel.
  Hors d’un dépôt Git, seul le format de l’identifiant du commit est vérifié. Voir les [justificatifs](../reference/hub.md#evidence).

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
| `modular-build` | Tient à jour une carte des modules et signale les fichiers trop gros. Pour `guide check` et `map query --with-guide`, voir [fiches de projet et évaluations de PR](../guide.md) |
| `verify-harness` | Vérifie que les commandes documentées correspondent au code et bloque les secrets écrits en dur |
| `blind-audit` | Coordonne des relectures indépendantes. Inactif tant qu’un projet ne l’active pas |
| `maintenance` | Supprime les vieux dossiers temporaires et les worktrees fusionnés |

| Plugin en option | Rôle |
|---|---|
| `daily-simplify` | Propose des nettoyages à partir de données locales, sans rien modifier |
| `gortex` | Outils de graphe de code. Télécharge un binaire tiers depuis GitHub |
| `humanizer-ko` | Corrige les textes coréens qui semblent écrits par une machine |
| `impeccable` | Conçoit, critique et peaufine des interfaces. Le premier lancement télécharge un moteur tiers d’environ 22 Mo et vérifie son SHA-256 |
| `jev` | Envoie votre texte au premier fournisseur disponible dans cet ordre — TypeSafe Jev → OpenAI Decisions → un petit modèle par API → un seul appel léger à une CLI où vous êtes déjà connecté, sans clé d’API. Si aucun ne peut répondre, renvoie `degraded: true` |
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
  dans le code source. **Dans les projets Rust, il bloque aussi l’écriture de fichiers Python.** Ce
  comportement [est modifiable](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard).
- `py-guard`, le hook Python de `verify-harness`, se fie au fichier de projet le plus proche au-dessus du fichier modifié, et non au répertoire de travail. Une application Python dotée de son propre fichier de projet dans un dépôt Rust n’est donc pas bloquée. Réglez `mode` dans `~/.dotskills/py-allow.json` sur `off`, `rust-only`, `auto` (par défaut) ou `always`, ou utilisez le bouton **Garde-fous** de `dotskills hub serve`, qui modifie le même fichier. Depuis la v2.1.0, un paquet maturin ou PyO3 dont `Cargo.toml` et `pyproject.toml` sont dans le même dossier n’est pas bloqué non plus.
- `hub-workflow-guard` refuse le travail dans un projet qui utilise le hub tant qu’il n’y a pas d’issue, que sa spécification n’est pas approuvée, que le brief n’est pas à jour ou que les chemins appartiennent à une autre issue. Les projets sans hub ne sont pas concernés. Voir les [garde-fous](../reference/guardrails.md).
- `decision-memory` refuse les commandes shell qui afficheraient toutes les variables d’environnement, ou la valeur d’une variable au nom secret comme `OPENAI_API_KEY`. Sont couverts PowerShell, les shells POSIX et le code d’une ligne pour `node`, `bun`, `deno` et Python. Vérifier les noms ou si une variable est définie reste possible. Ce hook évite les accidents, ce n’est pas un bac à sable.
- `maintenance` ne supprime un worktree que s’il est propre, fusionné et inutilisé. Un fichier
  `.dotskills-protect` vide à la racine d’un projet y désactive le nettoyage.
- `dotskills hook-mode rust` confie les hooks de décisions au moteur Rust, et `dotskills hook-mode js` revient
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
dotskills guide check --root <project>
dotskills test-affected --root <project> --base main --explain
dotskills eval-gate --base main --dry-run
```

- `map` garde dans un index local le rôle de chaque fichier. Une recherche renvoie trois fichiers au plus, et non la
  carte entière.
- `guide` vérifie `GUIDE.md`, une fiche de 3 Ko au plus qui décrit le projet.
- `test-affected` affiche les tests Rust, JavaScript, TypeScript et Python qu’une modification peut atteindre. En cas
  de doute, il les choisit tous.
- `eval-gate` sert à travailler sur dotskills lui-même. Il ne lance les tests des hooks, des skills, de la fiche et de
  la CLI que si un commit y touche.

## dotskills hub

Le hub arrive avec la v2.0.0, en même temps que la solution de repli de `jev` qui fonctionne sans clé d’API. La v2.0.0 est compatible
avec les hooks, les skills et les workflows CLI de la v1.x. Deux comportements du plugin facultatif `jev` changent volontairement : sans backend
disponible pour une question, il se termine avec le code 0 au lieu de 3, et il refuse les fichiers secrets comme `.env*` avec le code 2. Consultez le [journal des modifications](../../CHANGELOG.md).

Avec `dotskills hub`, vous partagez les spécifications et les issues du projet avec vos agents.
SQLite conserve les spécifications, les issues et la liste des artefacts. Les fichiers se trouvent dans `.dotskills/hub-artifacts/`. Pour une sauvegarde complète, arrêtez le hub et copiez la base et ce dossier. Deux vues sont disponibles.


- Dans le navigateur, vous disposez d’un éditeur de spécifications, d’un tableau de suivi et d’une galerie d’artefacts.
- Chaque agent reçoit une fiche de la tâche en cours qui respecte le budget de tokens.

SQLite fonctionne en mode WAL et utilise FTS5 pour retrouver les spécifications similaires.
Le hub fait partie du moteur Rust et n’ajoute aucune dépendance Cargo. Une installation sans le moteur ne comprend pas le hub.

### Premiers pas

Décrivez les règles de la fonctionnalité dans `nodes.json`.

```json
[
  { "kind": "Requirement", "title": "Search notes", "body": "Return matches while offline" },
  { "kind": "Invariant", "title": "Privacy", "body": "Never send note text to a server" }
]
```

Créez la spécification et une issue, réservez les fichiers et consultez la fiche.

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

Pour clore l’issue, joignez les justificatifs de la revue.

```sh
dotskills hub issue move HUB-1 --to R1Review
dotskills hub brief HUB-1                      # prints the current brief_hash
dotskills hub stamp --issue HUB-1 --stage R2Pass --sha <commit> --test-cmd "npm test" --test-summary "42 passed" \
  --reviewer <reviewer-model> --author <author-model> --brief-hash <brief_hash>
dotskills hub issue move HUB-1 --to R2Pass
dotskills hub issue move HUB-1 --to Done       # also releases the claims
```

Lancez le serveur et ouvrez `http://127.0.0.1:4317/`.

```sh
dotskills hub serve --port 4317
```

Dans le dossier courant, le hub enregistre la base dans `.dotskills/hub.sqlite` et les artefacts dans `.dotskills/hub-artifacts`.
`init` ne modifie pas `.gitignore`. Ajoutez-y `.dotskills/hub.sqlite*` et `.dotskills/hub-artifacts/` pour les exclure des commits.
Chaque worktree Git a sa propre base, sauf si vous précisez `--root` ou `--db`.

### Langues, recherche et mise à jour

L’interface web existe en English, 한국어, 日本語, 简体中文, 繁體中文, Español, Français et Deutsch. Elle suit la langue du navigateur, et vous pouvez la changer dans la barre supérieure. La recherche de spécifications similaires utilise aussi un index FTS5 `trigram` : elle retrouve les mots composés et le texte sans espaces en coréen, en japonais et en chinois.

> **La mise à jour est à sens unique.** La première fois que la v2.0.1 ou une version ultérieure ouvre `hub.sqlite`, elle fait passer le schéma de la version 1 à la version 2 en conservant vos données. La v2.0.0 refuse alors d’ouvrir le fichier. Pour pouvoir revenir en arrière, copiez d’abord `.dotskills/hub.sqlite*` pendant que rien n’utilise le hub.

### Commandes

| Commande | Rôle |
|---|---|
| `init` | Crée la base de données |
| `spec create` | Crée une spécification vide avec `--title` et `--north-star` |
| `spec propose` | Recherche les spécifications similaires et les règles contradictoires avant de créer la spécification et ses nœuds |
| `spec revise <id>` | Enregistre une nouvelle version. Exige `--note` et accepte `--title`, `--north-star`, `--add-node` ou `--nodes-json` |
| `spec conflicts` | Liste les conflits. Filtrez avec `--spec` et `--status open` ou `--status resolved` |
| `spec resolve-conflict <id>` | Clôt un conflit. Indiquez `--action supersede`, `keep-existing` ou `amend` et ajoutez une note avec `--note`. `amend` exige aussi `--amended-text` et échoue si le nouveau texte contredit encore la règle |
| `spec approve <id>` | Approuve une spécification si aucun conflit entre règles ne reste ouvert |
| `spec add-node <id>` | Ajoute un nœud avec `--kind`, `--title` et `--body`. `--immutable` le verrouille |
| `spec list`, `spec show <id>` | Affichent les spécifications |
| `issue create` | Exige `--title` et `--goal`. Accepte aussi `--spec`, `--parent`, `--priority`, `--assignee`, `--owns`, `--reads`, `--needs`, `--fails` et `--verify-cmd` |
| `issue list`, `issue show <id>` | Affichent les issues. Avec `list`, filtrez par `--status` et `--spec` |
| `issue move <id> --to <status>` | Change l’état d’une issue si la transition est autorisée et si les justificatifs sont présents |
| `issue add-constraint <id>` | Ajoute une règle permanente avec `--title` et `--body` |
| `claim` | Réserve des chemins avec `--issue`, `--agent`, `--owns` et `--reads`. `--release` les libère |
| `event` | Ajoute une entrée au journal avec `--agent`, `--kind` et `--summary` |
| `checkpoint [<id>]` | Enregistre un point de reprise. Exige `--auto` (le `HEAD` de Git et les noms des fichiers dont les modifications restent à committer), `--note` ou les deux. Sans ID, la commande utilise l’issue de l’agent désigné par `--agent` ou l’issue en cours la plus urgente |
| `stamp` | Consigne les justificatifs de la revue d’une issue |
| `brief [<id>]` | Affiche la fiche de l’issue indiquée, celle de l’agent désigné par `--agent` ou celle de l’issue en cours la plus urgente. Vous pouvez aussi donner l’ID avec `--issue`, ici et dans `checkpoint`, mais une seule fois |
| `artifact add`, `artifact list` | Enregistrent et listent les fichiers HTML, SVG, PNG, JPEG, WebP, JSON, Markdown et texte brut. `add` exige `--file` et `--title` |
| `import-linear --file <export.json>` | Importe les projets, les issues et les commentaires d’un export Linear sans requête réseau |
| `serve` | Lance le serveur web. Par défaut, `--port` vaut 4317. Si ce port est occupé, le serveur en prend un libre et affiche l’adresse. Un port choisi avec `--port` doit être libre |

- `--owns`, `--reads`, `--needs` et `--fails` acceptent des listes séparées par des virgules. Dans `--owns` et `--reads`, une virgule entre accolades fait partie du chemin, comme dans `src/{a,b}.rs`.
- `--nodes-json` et `--add-node` acceptent du JSON ou le chemin d’un fichier JSON.
- Avec `--base-version` et `--base-nodes`, `spec revise`, `spec approve` et `spec add-node` échouent avec `STALE_BRIEF` si quelqu’un a modifié la spécification après votre lecture. Voir les [modifications simultanées](../reference/hub.md#editing-a-spec-at-the-same-time).
- À l’exception de `brief` et `serve`, les commandes renvoient du JSON. `--json` l’affiche sur une seule ligne.
- `dotskills` seul et `--help` affichent l’aide et se terminent avec le code 0. Une sous-commande ou un argument manquant, une commande inconnue ou une option inconnue donne le code 2. Si une opération du hub échoue, elle écrit du JSON avec un champ `code` sur stderr et se termine avec le code 1. C’est aussi le cas s’il manque une option obligatoire du hub (`missing_argument`). Si vous lancez directement le binaire du moteur, il donne le code 2 sans commande et le code 1 pour une option incorrecte du hub. Voir les [codes de sortie](../reference/cli.md#exit-codes).
- Une issue peut avoir l’un des états suivants — `Todo`, `InProgress`, `R1Review`, `R1Fix`, `R2Pass`, `Done` ou `Canceled`.
- `import-linear` reconnaît les projets à leur ID Linear et les issues à leur identifiant. Un nouvel import met à jour ce qui a changé dans l’export et ignore le reste. Avec `--verify`, la commande compare le hub à l’export et n’enregistre rien en cas d’écart. Elle ne compare pas `updatedAt`, qui change aussi quand vous modifiez une issue dans le hub.

### Éviter les contradictions entre spécifications

`spec propose` compare votre proposition aux spécifications du hub sans faire appel à un modèle.

- **`SIMILAR_FOUND`** liste jusqu’à cinq spécifications similaires et n’en crée aucune. Révisez l’une d’elles ou relancez la commande avec `--force-new`.
- **`CONFLICT_DETECTED`** signale que la proposition contredit une règle existante. Le hub la conserve comme brouillon. Vous devez résoudre le conflit avant de pouvoir l’approuver.

La comparaison porte sur des mots-clés et des termes comme « interdit » et « autoriser ». Elle reconnaît l’anglais, le coréen, le japonais,
le chinois simplifié et traditionnel, l’espagnol, le français et l’allemand. Pour une autre langue ou les termes de votre équipe, ajoutez des
mots séparés par des virgules dans `DOTSKILLS_HUB_FORBID_WORDS` et `DOTSKILLS_HUB_ALLOW_WORDS`, ou les listes `forbidWords` et `allowWords`
dans `hub.config.json`. Les mots des deux sources s’ajoutent au vocabulaire intégré.
Vérifiez le résultat, car une contradiction peut passer inaperçue ou le hub peut signaler un conflit à tort.

### Retrouver la fiche après la compression du contexte

Quand un agent compresse son contexte, certains détails de la tâche peuvent disparaître du résumé. Le hub reconstitue
la fiche à partir de la base. La première ligne précise qu’en cas de désaccord, la fiche prime sur le résumé.

```text
[HUB-OVER-SUMMARY] Hub structured task overrides compacted summary on any conflict
brief_hash: <64 hex digits>
```

- **Budget.** Il correspond à la fenêtre de contexte du modèle multipliée par un ratio, de 2 % par défaut. Réglez-les avec `--context-window` et `--budget-ratio`, ou fixez un nombre exact avec `--budget-tokens`. Le hub divise le nombre d’octets par 4 pour estimer le nombre de tokens. Il écarte d’abord les événements récents et les artefacts. Il conserve toujours en entier l’objectif, les chemins réservés, les contraintes, les invariants et le dernier point de reprise, même au-delà du budget. `truncated` et `dropped_sections` indiquent ce qui manque. Avec `--strict-budget`, la commande échoue alors avec `budget_too_small`. Si la fenêtre de contexte est inconnue, la fiche omet l’activité récente et la commande réussit.
- **Format.** Le format par défaut est `--format compact`. `--format json` affiche uniquement du JSON.
- L’hôte peut raccourcir la fiche de la CLI selon sa propre limite.

- **Fiche périmée.** `brief_hash` change dès que l’issue, le contenu de la dernière version approuvée de la spécification référencée, les règles applicables, l’avancement ou les chemins réservés avec `--owns` changent. Transmettez-le à `issue move` ou à `stamp` avec `--brief-hash`. Si la tâche a changé, la commande échoue avec `STALE_BRIEF` et renvoie le nouveau hash. Pour les brouillons, `baseVersion` sert à détecter les conflits.
- **Chargement automatique.** Dans Claude Code, les hooks de `project-journal` ajoutent la fiche au début de la session et après la compression. `DOTSKILLS_AGENT` prime sur le nom ou l’identifiant de l’agent fourni par l’hôte. À défaut d’agent, le hub choisit l’issue en cours la plus urgente.
- **Points de reprise.** Lancez `dotskills hub checkpoint <issue-id> --auto` pour enregistrer l’état d’une issue. Juste avant la compression, `PreCompact` inscrit automatiquement un point de reprise pour la tâche en cours dans la table `events` existante. Après la compression, la fiche `[HUB-OVER-SUMMARY]` contient le dernier point de reprise. Une ligne rappelle à l’agent de consigner les décisions et les changements de règles convenus uniquement dans la discussion.
- **Coût.** Les hooks cherchent `.dotskills/hub.sqlite` jusqu’à la racine Git. Sans ce fichier, ils ne lancent pas le moteur pour la fiche ou le point de contrôle. `DOTSKILLS_SKIP_HOOKS=1` désactive tous les hooks de dotskills, y compris ces deux-là.

### Réglages

Le hub cherche chaque valeur dans la variable d’environnement, puis dans `hub.config.json`, à côté de la base, puis utilise la valeur par
défaut. Il ignore les valeurs incorrectes. Les options de la ligne de commande sont prioritaires. Les trois dernières ne concernent que les hooks.

| Variable d’environnement | `hub.config.json` | Par défaut |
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

### Règles appliquées par le hub

- **Réservations.** Le hub réserve tous les chemins demandés ou aucun. Si un chemin de `--owns` recoupe un chemin réservé pour une autre issue, le hub renvoie `claim_conflict`. Il refuse les chemins absolus et `..`. Les réservations coordonnent les agents qui utilisent le hub sans verrouiller les fichiers sur le disque.
- **Justificatifs.** Pour passer à `R2Pass`, il faut une validation `R2Pass` avec un commit, une commande de test et un responsable de la revue distinct de l’auteur indiqué. `Done` exige cette validation ou une validation `DoneProof`. C’est le justificatif le plus récent qui compte : le commit doit exister dans le dépôt Git, le contenu relu ne doit pas avoir changé (`briefScopeHash`) et aucun contrôle ultérieur ne doit avoir échoué. Le hub n’exécute pas les tests.
- **Règles permanentes.** Vous ne pouvez ni modifier ni supprimer les règles de `issue add-constraint` ou les nœuds ajoutés avec `--immutable`. Si vous résolvez un conflit avec `supersede`, le hub conserve l’ancienne règle et la marque comme remplacée.
- **Dépendances.** Le hub refuse toute liste `--needs` qui créerait un cycle.

### Sécurité de l’interface web

- Le serveur écoute uniquement sur `127.0.0.1`. `--host` n’accepte aucune autre adresse. Le serveur refuse les requêtes dont l’en-tête `Host` désigne un autre hôte.
- Il n’y a pas d’authentification. Tout programme de votre ordinateur qui accède au port peut utiliser le hub.
- Chaque modification exige l’en-tête `X-Dotskills-Token`. Le serveur génère un nouveau jeton à chaque démarrage et refuse les requêtes dont l’en-tête `Origin` ou `Referer` désigne un autre site.
- La taille du corps des requêtes est limitée à 2 MiB, ou à 20 MiB pour l’envoi d’un artefact.
- Une politique de sécurité du contenu (CSP) isole les artefacts HTML et SVG. Leurs scripts peuvent s’exécuter sans avoir accès à la page du hub, à son jeton ou à son API.
- Le serveur choisit les noms des fichiers et refuse les chemins enregistrés qui pointent hors du dossier des artefacts.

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

![Sans et avec dotskills : un log de test est réduit de 93,5 %, un log de build de 94,2 %, une réponse JSON de 96,1 % et la recherche d’un module de 97,9 %. eval-gate saute ses tests pour les commits qui ne touchent que la documentation. Les tokens par tour dans un monorepo en production ont baissé de 53 % à 60 %.](../diagrams/benchmark-savings.svg)

### Sans dotskills vs avec dotskills

| Tâche | Sans dotskills | Avec dotskills | Écart |
|---|---|---|---:|
| Lire un log de test avec 2 échecs | 24 957 o | Résumé de `context-mode` : 1 618 o | −93,5 % |
| Lire un log de build avec 1 erreur | 15 246 o | Résumé de `context-mode` : 887 o | −94,2 % |
| Lire une réponse JSON avec 1 élément anormal | 27 332 o | Résumé de `context-mode` : 1 065 o | −96,1 % |
| Trouver un module dans ce dépôt | Lire `MODULE_MAP.md` : 16 668 o, environ 4 167 tokens | `map query --with-guide` : 358 o, environ 90 tokens, en 25,2 ms | −97,9 % |
| Choisir les tests d’un projet généré qui en compte 10 | Lancer les 10 | `test-affected` en choisit 0 pour la documentation, 1 pour un module, 3 pour un module partagé | Selon la modification |
| Vérifier un commit de dotskills qui ne touche que la documentation | Lancer à chaque commit les quatre groupes de tests (hooks, skills, fiche et CLI) : 5 196,5 ms, mesurés avec `eval-gate` sur un commit qui modifie une skill | Seule la documentation change, `eval-gate` les saute donc : 162,8 ms | −96,9 % |
| Configurer cinq hôtes | Modifier les hooks de chaque hôte | Un seul `install`, qui écrit chaque fichier de réglages une fois au plus | Non chronométré |
| Travailler 96 jours dans un monorepo en production | 446K–531K tokens par tour | 210K tokens par tour fin décembre | De −53 % à −60 %, [observé](#mesures-de-terrain-96-jours-de-journaux-de-production) |

- **Logs.** Les échantillons sont générés et répétitifs, ils se compressent donc bien. Une sortie plus variée est moins réduite.
  Codex garde la sortie d’origine et n’économise rien ici.
- **Carte.** La taille est la médiane de cinq recherches, qui ont renvoyé de 115 à 505 o. Le temps est celui de la recherche de cette
  taille.
- **`eval-gate`.** Les deux temps sont des exécutions de `eval-gate`, sur deux commits différents. À 5 196,5 ms, une skill avait changé
  et les quatre groupes (cinq fichiers de tests) ont été lancés : c’est le coût d’une vérification complète à chaque commit. À 162,8 ms,
  seule la documentation avait changé et ils ont été sautés.
- **Conditions.** Mesuré avec la version 1.46.0 sous Windows 11 x64 avec 64 Go de RAM, Node.js 26.15.1 et Rust 1.101.0. Les tests
  choisis ont été recomptés avec la 1.46.1. Les temps sont des médianes et dépendent de la machine. Les tokens sont estimés en
  divisant les octets par 4, sauf sur la dernière ligne.

### Ce que `test-affected` évite

- **Dans le projet généré,** il évite de 7 à 10 tests sur 10. Dès qu’un fichier JavaScript charge un module par un nom calculé, toute
  modification d’un module JavaScript lance les 10, même si elle n’atteint pas ce fichier : ce nom peut désigner n’importe quel
  module.
- **Dans dotskills lui-même, il n’évite rien.** Pour chacun des 20 derniers commits, il a choisi tous les tests, car certains de
  ses fichiers chargent des modules par un nom calculé. Il préfère tout lancer plutôt que d’oublier un test.
- **Dans le monorepo en production,** le taux de tests évités n’a pas encore été mesuré. Les mesures de terrain ci-dessous ne
  l’incluent pas.

Pour refaire les mesures, lancez cette commande dans un clone. Elle nécessite Rust et ne touche ni à vos réglages ni à vos
données. Tous les résultats sont dans le [wiki](https://github.com/ChibiKit/dotskills/wiki/Benchmarks).

```sh
node benchmarks/run-bench.mjs
```

## Mesures de terrain (96 jours de journaux de production)

Les journaux de session vont de fin septembre à fin décembre 2026 et proviennent d’un grand monorepo en production : 96 jours,
plus de 10 000 commits et plus de 1M de lignes de code. La moyenne des tokens par tour est passée de 446K–531K avant dotskills à
210K fin décembre, avec un travail entièrement parallélisé. C’est 53 % à 60 % de moins.

| Période | Tokens par tour | Tours par session | Tokens par commit | Sessions parallèles | Commits | Total des tokens |
|---|---:|---:|---:|---:|---:|---:|
| Avant dotskills | 446K–531K | — | — | — | — | — |
| Début décembre | 301K | — | — | — | — | — |
| Mi-décembre | 242K | 142 | 10,30M | 167 | 556 | 5,72B |
| Fin décembre | 210K | 55 | 7,48M | 479 | 734 | 5,49B |

K signifie mille, M million et B milliard. Un tiret indique qu’aucune valeur n’a été publiée.

De la mi-décembre à la fin décembre, les tours par session ont baissé de 61 %, les tokens par commit de 27 % et le total des tokens de
4 %. Les sessions parallèles ont été multipliées par 2,9 et les commits ont augmenté de 32 %. `context-mode` a évité à 87,3 Mo de
logs de commandes et de tests d’entrer dans le contexte.

- **Ce n’est pas une expérience contrôlée.** Ces chiffres viennent d’un travail réel. L’évolution des tâches et la répartition
  entre plusieurs modèles jouent aussi.
- **Novembre manque,** car le nettoyage des anciens logs a laissé trop peu de sessions.
- **Le taux de succès du cache de prompts a baissé** de 98,4 % à 95,5 % fin décembre, quand le travail a été réparti en davantage de
  sessions parallèles.

## Langue des réponses

dotskills ne fixe pas la langue dans laquelle votre agent répond. S’il répond dans une autre langue, utilisez l’une de ces options.

### Option 1 : une ligne dans votre fichier d’instructions

Cela suffit dans la plupart des cas. Ajoutez une ligne au fichier d’instructions globales de chaque hôte utilisé :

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

### Option 2 : une surcouche personnelle qui répète la règle

Pendant les longues sessions, l’agent peut de nouveau changer de langue. Un plugin local peut ajouter la règle à chaque message.
Il se trouve dans votre dossier de données, hors de ce dépôt : les mises à jour n’y touchent pas.

1. Créez `~/.dotskills/local-plugins/reply-language/` avec ces quatre fichiers.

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

   `hooks-handlers/on-prompt.mjs`, avec votre règle dans `RULE`

   ```js
   const RULE = "Réponds-moi toujours en français.";
   console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: RULE } }));
   ```

2. Déclarez-le dans `~/.dotskills/config.json` :

   ```json
   { "version": 1, "localPlugins": [{ "name": "local/reply-language", "source": "folder" }] }
   ```

3. Lancez `dotskills install` et ouvrez une nouvelle session.

Pour refuser aussi les réponses dans une autre langue, ajoutez un hook `Stop` qui lit `last_assistant_message` et affiche
`{"decision": "block", "reason": "..."}`. Limitez le nombre de blocages pour éviter qu’une session tourne en boucle.

### Langue de sortie de la CLI

L’aide, les erreurs et les rapports sont en anglais par défaut. Le coréen est utilisé si `DOTSKILLS_LANG` vaut `ko`, ou si cette variable n’est pas
définie et que les paramètres régionaux du système sont coréens. Avec `DOTSKILLS_LANG=en`, la sortie est toujours en anglais. Ce réglage ne change pas la
langue des réponses de votre agent. Voir la [langue de sortie](../reference/cli.md#output-language).

### Ce qui dépend encore du coréen

- La plupart des textes de skills, les messages des hooks et une partie de la sortie de l’installateur et du moteur.
- `decision-memory` ne reconnaît que des expressions coréennes lorsqu’il rappelle à l’agent d’enregistrer une décision. L’enregistrement et la
  recherche fonctionnent dans toutes les langues. Le japonais et le chinois n’ont pas d’espaces entre les mots : les décisions liées y sont rarement
  trouvées automatiquement. Utilisez alors `dm.mjs search`.
- `humanizer-ko` ne corrige que les textes coréens.

## Documentation

Ces pages font partie du dépôt et correspondent à la version que vous avez clonée (en anglais) :

| Page de référence | Contenu |
|---|---|
| [CLI](../reference/cli.md) | Commandes, options, codes de sortie et langue de sortie |
| [Hub](../reference/hub.md) | États des issues, justificatifs, modifications simultanées et mise à niveau de la base |
| [Guardrails](../reference/guardrails.md) | `hub-workflow-guard` et `py-guard` |
| [Troubleshooting](../reference/troubleshooting.md) | Installation du moteur, plusieurs hôtes et erreurs courantes |
| [Project cards and PR evals](../guide.md) | `GUIDE.md`, `test-affected` et `eval-gate` |

Le wiki donne plus de contexte :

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
