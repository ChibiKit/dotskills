<div align="center">

# dotskills

**Skills, hooks y memoria local portátiles para agentes de programación.**<br/>
Una instalación, cinco hosts y ninguna configuración obligatoria.

[![Release](https://img.shields.io/github/v/release/ChibiKit/dotskills?color=4f5d75)](https://github.com/ChibiKit/dotskills/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-4f5d75)](../../LICENSE)
[![Node.js 22.16+ or 24+](https://img.shields.io/badge/node-22.16%2B%20%7C%2024%2B-4f5d75)](https://nodejs.org)
[![Hosts: 5](https://img.shields.io/badge/hosts-5-ef8354)](#hosts-compatibles)
[![Docs: Wiki](https://img.shields.io/badge/docs-wiki-ef8354)](https://github.com/ChibiKit/dotskills/wiki)

[English](../../README.md) | [한국어](README.ko.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | Español | [Français](README.fr.md) | [Deutsch](README.de.md)

[Inicio rápido](#inicio-rápido) · [Hosts compatibles](#hosts-compatibles) · [Funciones principales](#funciones-principales) · [Arquitectura](#arquitectura) · [Wiki](https://github.com/ChibiKit/dotskills/wiki)

</div>

![El instalador configura Claude Code, Codex CLI, Antigravity, OpenCode y Grok CLI. Los cinco llaman a los mismos hooks de Node.js, que usan un motor en Rust con un almacén SQLite FTS5 y leen la memoria de decisiones.](../diagrams/architecture.svg)

> Este documento es una traducción del [README en inglés](../../README.md). Si hay diferencias, vale la versión en inglés. La wiki está en inglés.

## Por qué dotskills

Los agentes de programación olvidan las decisiones, llenan el contexto de logs y dejan
worktrees abandonados. Si usas más de un agente, además tienes que configurarlos uno a uno.
dotskills resuelve todo esto una sola vez, en tu equipo, para cada agente que encuentra.

| Tarea | Antes | Después |
|---|---|---|
| Leer un log largo de pruebas o de compilación | El log ocupa el contexto, hasta el límite del propio host | El agente recibe los errores y un resumen breve. Puedes buscar en el texto completo mientras esté guardado, 48 horas por defecto |
| Recordar una decisión | Buscar en chats o notas antiguas | Las decisiones relacionadas se añaden a tu prompt |
| Cambiar una decisión | La antigua vuelve a aparecer | `--replaces` la retira y `dm.mjs check` muestra las tareas abiertas de la checklist que aún la citan |
| Empezar una sesión nueva de Claude Code | Volver a explicar lo que ya se probó | Un hook recupera el `JOURNAL.md` del proyecto, si existe |
| Limpiar después de un push | Borrar a mano los worktrees fusionados | Se borran los worktrees limpios y ya fusionados. Los dudosos se conservan |
| Configurar varios agentes | Editar los hooks de cada host | Un solo `install` cubre todos los hosts que encuentra y `uninstall` lo revierte |

El núcleo no tiene telemetría y los plugins del núcleo no envían tus datos a ningún sitio. Por ahora, la mayor parte
del texto de las skills y de la salida de los comandos está en coreano. Las skills funcionan con
prompts en cualquier idioma y puedes [elegir el idioma de las respuestas](#idioma-de-las-respuestas).

## Hosts compatibles

El instalador detecta los hosts que tienes y omite los demás.

| Función | Claude Code | Codex CLI | Antigravity | OpenCode ¹ | Grok CLI |
|---|:---:|:---:|:---:|:---:|:---:|
| `context-mode` | Sustituye la salida | Añade un resumen ² | Sustituye la salida | Sustituye la salida | Sustituye la salida |
| `decision-memory` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `verify-harness` | ✅ | ✅ | ✅ | Solo la skill | ✅ ³ |
| `blind-audit` | ✅ | ✅ | ✅ | — | ✅ ³ |
| `maintenance`: worktrees tras un push | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `maintenance`: carpetas temporales antiguas | ✅ | ✅ ⁴ | — | — | — |
| `project-journal`, `modular-build` | ✅ | — | — | — | — |
| Opcional: skills bajo demanda ⁵ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Opcional: `parallel-orchestration` | ✅ | ✅ | — | — | — |
| Opcional: `gortex` | ✅ | ✅ ⁴ | ✅ | — | — |
| Opcional: `jev` | ✅ | — | ✅ | — | ✅ ³ |
| Tus propios plugins | ✅ | ✅ | ✅ | ✅ | ✅ |

¹ Los hooks de OpenCode necesitan un `opencode.json` que ya exista. Si no lo tienes, crea uno que contenga `{}`.<br/>
² Codex conserva la salida original, así que `context-mode` no ahorra contexto ahí.<br/>
³ En las sesiones interactivas, Grok CLI solo ejecuta hooks en las carpetas de confianza. Ejecuta `/hooks-trust` una vez por proyecto.<br/>
⁴ En Codex, estos hooks vienen del marketplace de plugins de dotskills. Ejecuta `codex plugin marketplace add https://github.com/chibikit/dotskills.git` una vez y después `install` de nuevo.<br/>
⁵ `daily-simplify`, `humanizer-ko`, `impeccable`, `master-prompt`, `task-observer`, `visual-briefing`.

| Plataforma | Estado | Motor |
|---|---|---|
| Windows 11, x64 | Plataforma principal. Aquí se ejecutan las pruebas y los benchmarks | Se compila con Rust |
| Windows 10, x64 | El mismo código que en Windows 11. Sin pruebas propias | Se compila con Rust |
| macOS y Linux, x64 y arm64 | El código existe, pero no se ha probado en esta versión | Se compila con Rust |

Las ubicaciones de los archivos y los límites de cada host están en
[Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts).

## Inicio rápido

Necesitas Git y Node.js: 22.16 o posterior dentro de la rama 22.x, o bien 24 o posterior. A Node.js 23 le falta la
búsqueda de texto completo de SQLite que necesita `decision-memory`. Instala también [Rust](https://rustup.rs) si quieres
`context-mode` y la limpieza de carpetas temporales: aún no se publica un motor precompilado, así
que el instalador lo compila en tu equipo. Los demás plugins del núcleo solo necesitan Node.js.

```sh
# Clone somewhere permanent. The installed commands refer back to this folder.
git clone https://github.com/ChibiKit/dotskills.git
cd dotskills

node scripts/cli.mjs install --dry-run   # preview, changes nothing
node scripts/cli.mjs install
node scripts/cli.mjs doctor              # check the result
```

Clona el repositorio en una carpeta que no vayas a mover ni borrar, porque los comandos instalados
la siguen usando. Reinicia el agente y abre un repositorio Git: los plugins del núcleo ya están listos.

Para escribir `dotskills` en lugar de `node scripts/cli.mjs`, añade `~/.dotskills/bin` a tu `PATH`.
Ese programa es el motor, así que solo existe si Rust estaba disponible. `dotskills uninstall` revierte la
instalación y conserva tus decisiones, diarios y ajustes. Cómo actualizar y las notas de cada
sistema están en [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started).

## Funciones principales

### Skills

Los siete plugins del núcleo vienen activados. Los nueve opcionales se instalan cuando los pides:

```sh
dotskills enable visual-briefing
dotskills install
```

| Plugin del núcleo | Para qué sirve |
|---|---|
| `context-mode` | Guarda en local las salidas largas y da al agente un resumen breve. Necesita el motor |
| `decision-memory` | Registra las decisiones del proyecto y le recuerda al agente las vigentes |
| `project-journal` | Conserva hallazgos, caminos sin salida y próximos pasos entre sesiones |
| `modular-build` | Mantiene un mapa de módulos y avisa de los archivos demasiado grandes |
| `verify-harness` | Comprueba que los comandos documentados coinciden con el código y bloquea secretos escritos en él |
| `blind-audit` | Coordina revisiones independientes. Inactivo hasta que un proyecto lo active |
| `maintenance` | Borra carpetas temporales antiguas y worktrees fusionados |

| Plugin opcional | Para qué sirve |
|---|---|
| `daily-simplify` | Propone limpiezas a partir de datos locales, sin modificar nada |
| `gortex` | Herramientas de grafo de código. Descarga de GitHub un binario de terceros |
| `humanizer-ko` | Corrige textos en coreano que parecen escritos por una máquina |
| `impeccable` | Diseña, critica y pule interfaces. La primera vez descarga un motor de terceros de unos 22 MB y comprueba su SHA-256 |
| `jev` | Envía a una API externa el texto que sometes a juicio. Necesita tu propia clave |
| `master-prompt` | Añade reglas de trabajo comunes a las instrucciones globales de cada host |
| `parallel-orchestration` | Orienta sobre cómo repartir el trabajo entre agentes |
| `task-observer` | Convierte las molestias recurrentes en mejoras de las skills |
| `visual-briefing` | Compara en una página los cambios verificados |

También puedes añadir tus propios plugins. Consulta el
[Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog).

### Hooks

Los hooks se ejecutan en momentos fijos de la sesión, así que no dependen de que el agente
recuerde una regla. Añaden decisiones al prompt, acortan la salida de las herramientas o rechazan una llamada.

- `verify-harness` bloquea las ediciones que escriben claves de API, tokens o rutas personales en el
  código fuente. **Fuera de los proyectos de Python también bloquea la escritura de archivos Python.** Este
  comportamiento [se puede cambiar](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard).
- `maintenance` solo borra un worktree si está limpio, fusionado y sin usar. Un archivo
  `.dotskills-protect` vacío en la raíz de un proyecto desactiva la limpieza en él.

Todos los hooks y sus límites están en
[Hooks and Guardrails](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails).

### Memoria de decisiones

Las decisiones se guardan en una base de datos SQLite local, una por repositorio. Todos sus worktrees la comparten.

```sh
dm="$HOME/.dotskills/decision-memory/scripts/dm.mjs"
# "add" prints the id of the new record. Use that id with --replaces.
node "$dm" add decision --text "Use SQLite for local state"
node "$dm" add decision --text "Use Postgres for shared state" --replaces <id>
node "$dm" search "state"
node "$dm" check
```

Una decisión sustituida deja de aparecer en búsquedas, resúmenes y prompts. Los hooks añaden un resumen
al empezar la sesión y las decisiones relacionadas en cada prompt.

### Modo de contexto

Cuando un comando imprime unos 8 KB o más, `context-mode` guarda el texto completo en un índice SQLite FTS5
local. El agente ve los errores, un resumen y un `run_id`, y puede buscar el resto:

```sh
dotskills context search --run <run_id> "TypeError"
dotskills context stats
```

Los dos almacenes se explican en
[Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode).

## Arquitectura

```mermaid
flowchart LR
    agent["Tu agente<br/>(5 hosts)"] -->|"eventos de sesión, prompt,<br/>herramienta y fin"| hooks["Hooks<br/>Node.js"]
    hooks -->|"salida larga"| engine["Motor<br/>Rust"]
    engine --> context[("context.db<br/>SQLite FTS5")]
    hooks -->|"decisiones"| decisions[("decision-memory<br/>SQLite")]
    hooks -->|"hallazgos"| journal["JOURNAL.md"]
    hooks -->|"resumen, decisiones<br/>o un rechazo"| agent
```

El motor, las dos bases de datos, tus ajustes y el estado del instalador están en `~/.dotskills`. Los
diarios se quedan en tu repositorio. Los detalles están en
[Architecture](https://github.com/ChibiKit/dotskills/wiki/Architecture).

## Configuraciones recomendadas

Empieza por el nivel 1. Sube de nivel cuando los errores sin revisar o las esperas te cuesten más que
ejecutar más agentes.

1. **Un solo agente.** Un agente con los plugins del núcleo. Es lo que obtienes con `install`.
2. **Implementador y revisor a ciegas.** Una segunda sesión, nueva, revisa el diff sin conocer el
   razonamiento de la primera. Para después de dos rondas. `blind-audit` puede hacer cumplir este proceso.
3. **Tres capas.** Hablas con un único coordinador. Cada área independiente tiene su orquestador,
   trabajadores en worktrees separados y un revisor nuevo en cada ronda. dotskills da pautas,
   pero no inicia los agentes por ti.

![El usuario habla con un coordinador. Este asigna trabajo a orquestadores por área, que ejecutan trabajadores en worktrees aislados y envían cada diff a un revisor a ciegas nuevo.](../diagrams/orchestration-3layer.svg)

| Nivel | Medido | Esperado, sin medir |
|---|---|---|
| 1. Un solo agente | Entre un 93,5 % y un 96,1 % menos de bytes en tres muestras generadas, salvo en Codex. 0 de 100 carpetas protegidas borradas por error | Más espacio para la tarea y menos explicaciones repetidas |
| 2. Revisor a ciegas | Sin benchmark | Los problemas se detectan antes de fusionar. La revisión consume más tokens y tiempo |
| 3. Tres capas | Sin benchmark | Las tareas independientes avanzan a la vez. El total de tokens suele aumentar |

## Benchmarks

![context-mode redujo un log de pruebas un 93,5 %, uno de compilación un 94,2 % y una respuesta JSON un 96,1 %. La limpieza no borró ninguna carpeta protegida por error.](../diagrams/benchmark-savings.svg)

| Muestra de `context-mode` | Original | Resumen | Reducción |
|---|---:|---:|---:|
| Log de pruebas, 2 fallos | 24 957 B | 1618 B | 93,5 % |
| Log de compilación, 1 error | 15 246 B | 887 B | 94,2 % |
| Respuesta JSON, 1 elemento erróneo | 27 332 B | 1065 B | 96,1 % |

Las muestras son logs generados y repetitivos, que se comprimen bien. Una salida más variada se reduce menos.
Para repetir la medición, ejecuta esto en un clon. Necesita Rust y no toca tus ajustes ni tus registros:

```sh
node benchmarks/run-bench.mjs
```

Los tiempos de búsqueda y los resultados de la limpieza están en la
[salida completa](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode#benchmarks).

## Idioma de las respuestas

dotskills no fija el idioma en que responde tu agente. Si responde en otro idioma, añade una línea al
archivo de instrucciones globales de cada host que uses:

| Host | Archivo |
|---|---|
| Claude Code | `~/.claude/CLAUDE.md` |
| Codex CLI | `~/.codex/AGENTS.md` |
| Antigravity | `~/.gemini/GEMINI.md` |
| OpenCode | `~/.config/opencode/AGENTS.md` |
| Grok CLI | `~/.grok/AGENTS.md` |

```text
Respóndeme siempre en español. Deja el código, los comandos, las rutas y los identificadores tal como están.
```

Si en sesiones largas el idioma vuelve a cambiar, puedes crear un
[plugin local](../../README.md#option-2-a-personal-overlay-that-repeats-the-rule) que añade la regla a cada
mensaje (instrucciones en inglés).

## Documentación

| Página de la wiki | Contenido |
|---|---|
| [Home](https://github.com/ChibiKit/dotskills/wiki) | Visión general y orden de lectura |
| [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started) | Instalar, actualizar y desinstalar en cada sistema |
| [Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts) | Qué se instala en cada host y sus límites |
| [CLI Reference](https://github.com/ChibiKit/dotskills/wiki/CLI-Reference) | Comandos, opciones, códigos de salida y configuración |
| [Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog) | Los 16 plugins y cómo escribir los tuyos |
| [Hooks and Guardrails](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails) | Eventos, reglas de bloqueo y protección de proyectos |
| [Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode) | Registrar decisiones y buscar en las salidas guardadas |
| [Architecture](https://github.com/ChibiKit/dotskills/wiki/Architecture) | Componentes, flujo de datos y reglas de seguridad |
| [Troubleshooting and FAQ](https://github.com/ChibiKit/dotskills/wiki/Troubleshooting-and-FAQ) | Diagnóstico y limitaciones conocidas |
| [Contributing](https://github.com/ChibiKit/dotskills/wiki/Contributing) | Pruebas, convenciones y reglas de traducción |

## Contribuir

Abre una issue antes de empezar un cambio grande. Las pull requests necesitan pruebas. Ejecuta esto antes de
enviarlas y usa rutas y nombres inventados en los datos de prueba:

```sh
node scripts/test-all.mjs
cargo test --locked --manifest-path engine/Cargo.toml
```

Para corregir una traducción, consulta la
[guía de contribución](https://github.com/ChibiKit/dotskills/wiki/Contributing#translations).

## Licencia

[MIT](../../LICENSE). El material de terceros conserva su propia licencia y figura en [NOTICE](../../NOTICE).
Los diagramas SVG siguen las reglas de estilo de
[diagram-design](https://github.com/cathrynlavery/diagram-design) (MIT).
