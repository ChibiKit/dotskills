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

![El instalador configura Claude Code, Codex CLI, Antigravity, OpenCode y Grok CLI. Los cinco llaman a los mismos hooks de Node.js, que usan un motor en Rust con context.db, el índice del mapa de módulos y runtime.db, la memoria de decisiones en dos pasos, y los archivos GUIDE.md y JOURNAL.md de tu proyecto.](../diagrams/architecture.svg)

> Este documento es una traducción del [README en inglés](../../README.md). Si hay diferencias, vale la versión en inglés. La wiki está en inglés.

## Por qué dotskills

Los agentes de programación olvidan las decisiones, llenan el contexto de logs y dejan
worktrees abandonados. Si usas más de un agente, además tienes que configurarlos uno a uno.
dotskills resuelve todo esto una sola vez, en tu equipo, para cada agente que encuentra.

| Tarea | Sin dotskills | Con dotskills |
|---|---|---|
| Leer un log largo de pruebas o de compilación | El log ocupa el contexto, hasta el límite del propio host | `context-mode` da al agente los errores y un resumen breve. El texto completo se puede buscar con SQLite FTS5 durante 48 horas por defecto |
| Respetar las decisiones tomadas | Buscar en chats o notas antiguas | `decision-memory` actúa en dos pasos: resúmenes de una línea al iniciar la sesión y, antes de usar una herramienta, solo los registros que corresponden. Los críticos detienen la llamada una vez por sesión |
| Cambiar una decisión | La antigua vuelve a aparecer | `--replaces` la retira y `dm.mjs check` muestra las tareas abiertas de la checklist que aún la citan |
| Encontrar el archivo que hay que abrir | Leer el mapa de módulos entero | `map query --with-guide` devuelve tres archivos como máximo. En este repositorio hay que leer un 97,9 % menos |
| Entender para qué sirve un proyecto | Deducirlo del README y del código | Una ficha `GUIDE.md` de 3 KB como máximo: propósito, puntos de entrada, comprobaciones, invariantes y errores habituales |
| Elegir pruebas tras un cambio | Ejecutarlas todas o adivinar | `test-affected` muestra las pruebas a las que puede llegar el cambio. Si no está seguro, las elige todas |
| Revisar un commit del propio dotskills | Ejecutar siempre las pruebas de hooks, skills, ficha y CLI | `eval-gate` las ejecuta solo si el commit toca esas partes |
| Elegir un modelo de IA | Fiarse de lo que recuerda el agente | El plugin opcional `master-prompt` pide cuatro comprobaciones ese mismo día: disponibilidad, licencia comercial, hardware y coste unitario, y adecuación al idioma y al ámbito |
| Empezar una sesión nueva de Claude Code | Volver a explicar lo que ya se probó | Un hook recupera el `JOURNAL.md` del proyecto, si existe |
| Limpiar después de un push | Borrar a mano los worktrees fusionados | Se borran los worktrees limpios y ya fusionados. Los dudosos se conservan |
| Configurar varios agentes | Editar los hooks de cada host | Un solo `install` cubre todos los hosts que encuentra, hasta cinco. Cada archivo de ajustes se sustituye de una vez y `uninstall` lo revierte |

La comparación medida está en [Benchmarks](#sin-dotskills-vs-con-dotskills).

El núcleo no tiene telemetría y los plugins del núcleo no envían tus datos a ningún sitio. Las skills funcionan con
prompts en cualquier idioma y puedes [elegir el idioma de las respuestas](#idioma-de-las-respuestas). La salida de los comandos está en
inglés de forma predeterminada, y en coreano con `DOTSKILLS_LANG=ko` o si la configuración regional del sistema es coreana. La
mayor parte del texto de las skills sigue en coreano.

## Hosts compatibles

El instalador detecta los hosts que tienes y omite los demás.

| Función | Claude Code | Codex CLI | Antigravity | OpenCode ¹ | Grok CLI |
|---|:---:|:---:|:---:|:---:|:---:|
| `context-mode` | Sustituye la salida | Añade un resumen ² | Sustituye la salida | Sustituye la salida | Sustituye la salida |
| `decision-memory` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `verify-harness` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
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
| Windows 11, x64 | Plataforma principal. Aquí se ejecutan las pruebas y los benchmarks | Precompilado o compilado con Rust |
| Windows 10, x64 | El mismo código que en Windows 11. Sin pruebas propias | Precompilado o compilado con Rust |
| macOS y Linux, x64 y arm64 | El código existe, pero no se ha probado en esta versión | Precompilado o compilado con Rust |

Las ubicaciones de los archivos y los límites de cada host están en
[Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts).

## Inicio rápido

Necesitas Git y Node.js: 22.16 o posterior dentro de la rama 22.x, o bien 24 o posterior. A Node.js 23 le falta la
búsqueda de texto completo de SQLite que necesita `decision-memory`. El instalador descarga un motor precompilado para Windows, macOS
o Linux y comprueba su SHA-256. Si ninguno sirve para tu equipo, lo compila con [Rust](https://rustup.rs). `context-mode`, el hub y la
limpieza de carpetas temporales necesitan el motor. Los demás plugins del núcleo solo necesitan Node.js.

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

Añade `~/.dotskills/bin` a tu `PATH` para ejecutar los comandos como `dotskills <command>` desde cualquier
carpeta. Ese programa es el motor. Si no se pudo instalar, ejecuta `npm link` en el clon.
Puedes usar `map check` sin el motor. Necesitas el motor nativo para `context`, `tmp-clean`, `hub`, `map index` y `map query`. Al desinstalar se conservan tus
decisiones, diarios y ajustes. Cómo desinstalar, cómo actualizar y las notas de cada sistema están en
[Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started) y en [solución de problemas](../reference/troubleshooting.md).

### Revisa tus archivos de instrucciones

```sh
dotskills doctor --instructions          # auditoría de solo lectura
dotskills instructions                   # vista previa, no cambia nada
dotskills instructions --only <IDs>      # Si cambian los ID, repite la vista previa y usa el nuevo hash.
dotskills instructions --apply --only <IDs> --plan <hash>
dotskills instructions --restore <ID>
```

`doctor --instructions` muestra en una sola pantalla el archivo de instrucciones principal de cada uno de los cinco hosts: duplicados, conflictos, restos y marcadores dañados. No escribe nada, y `--json` imprime el informe completo.

`instructions` solo muestra una vista previa de forma predeterminada. Para aplicar los cambios, indica los ID y el hash del plan que aparecen en ella. Antes de escribir se hace una copia de seguridad, el texto que no elegiste se conserva tal cual y no se escribe nada si un archivo cambió entretanto o sus marcadores están dañados. `--restore` recibe el ID de la aplicación y respeta los archivos que hayas editado después. Los mensajes usan el [idioma de salida de la CLI](#idioma-de-salida-de-la-cli).

## Funciones principales

### Novedades de la v2.1.0

- **Motor precompilado.** Las versiones publicadas incluyen el motor para Windows, macOS y Linux. Solo necesitas Rust si quieres compilarlo tú.
  Consulta la [instalación del motor](../reference/troubleshooting.md#engine-installation).
- **Control del flujo de trabajo.** En los proyectos que usan el hub, `hub-workflow-guard` comprueba cuatro cosas antes de que un agente trabaje: la issue, la
  especificación aprobada, el resumen al día y a quién pertenecen las rutas. No afecta a otros proyectos. Consulta las [protecciones](../reference/guardrails.md#hub-workflow-guard).
- **CLI en inglés y coreano.** Todos los comandos tienen `--help`. `dotskills` sin nada más muestra la ayuda y termina con 0. Si falta un argumento o un comando u opción es desconocido, el código es 2.
  El `hub` y el binario del motor tienen [excepciones](../reference/cli.md#exit-codes). Consulta la [referencia de la CLI](../reference/cli.md).
- **Pruebas basadas en commits reales.** `R2Pass` y `Done` exigen un commit que exista en el repositorio y una revisión del contenido actual.
  Fuera de un repositorio Git solo se comprueba el formato del ID del commit. Consulta las [pruebas de revisión](../reference/hub.md#evidence).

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
| `modular-build` | Mantiene un mapa de módulos y avisa de los archivos demasiado grandes. Para `guide check` y `map query --with-guide`, consulta [tarjetas de proyecto y evaluaciones de PR](../guide.md) |
| `verify-harness` | Comprueba que los comandos documentados coinciden con el código y bloquea secretos escritos en él |
| `blind-audit` | Coordina revisiones independientes. Inactivo hasta que un proyecto lo active |
| `maintenance` | Borra carpetas temporales antiguas y worktrees fusionados |

| Plugin opcional | Para qué sirve |
|---|---|
| `daily-simplify` | Propone limpiezas a partir de datos locales, sin modificar nada |
| `gortex` | Herramientas de grafo de código. Descarga de GitHub un binario de terceros |
| `humanizer-ko` | Corrige textos en coreano que parecen escritos por una máquina |
| `impeccable` | Diseña, critica y pule interfaces. La primera vez descarga un motor de terceros de unos 22 MB y comprueba su SHA-256 |
| `jev` | Envía tu texto al primer proveedor disponible en este orden — TypeSafe Jev → OpenAI Decisions → un modelo pequeño por API → una sola llamada ligera a una CLI con la sesión iniciada, sin necesidad de clave de API. Si ninguno puede responder, devuelve `degraded: true` |
| `master-prompt` | Añade reglas de trabajo comunes a las instrucciones globales de cada host. Una de ellas pide comprobar ese mismo día la disponibilidad, la licencia comercial, el coste y el idioma antes de elegir un modelo de IA |
| `parallel-orchestration` | Orienta sobre cómo repartir el trabajo entre agentes |
| `task-observer` | Convierte las molestias recurrentes en mejoras de las skills |
| `visual-briefing` | Compara en una página los cambios verificados |

También puedes añadir tus propios plugins. Consulta el
[Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog).

### Hooks

Los hooks se ejecutan en momentos fijos de la sesión, así que no dependen de que el agente
recuerde una regla. Añaden decisiones al prompt, acortan la salida de las herramientas o rechazan una llamada.

- `verify-harness` bloquea las ediciones que escriben claves de API, tokens o rutas personales en el
  código fuente. **Dentro de los proyectos de Rust también bloquea la escritura de archivos Python.** Este
  comportamiento [se puede cambiar](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard).
- `py-guard`, el hook de Python de `verify-harness`, se guía por el archivo de proyecto más cercano por encima del archivo que se modifica, no por el directorio de trabajo. Así, no bloquea una aplicación de Python con su propio archivo de proyecto dentro de un repositorio de Rust. Pon `mode` en `~/.dotskills/py-allow.json` a `off`, `rust-only`, `auto` (predeterminado) o `always`, o usa el botón **Protecciones** de `dotskills hub serve`, que edita el mismo archivo. Desde la v2.1.0 tampoco bloquea un paquete de maturin o PyO3 que tenga `Cargo.toml` y `pyproject.toml` en la misma carpeta.
- `hub-workflow-guard` rechaza el trabajo en un proyecto que usa el hub hasta que exista una issue, su especificación esté aprobada, el resumen esté al día y las rutas no pertenezcan a otra issue. No afecta a los proyectos sin hub. Consulta las [protecciones](../reference/guardrails.md).
- `decision-memory` rechaza los comandos de shell que mostrarían todas las variables de entorno o el valor de una con nombre de secreto, como `OPENAI_API_KEY`. Abarca PowerShell, los shells POSIX y el código de una línea para `node`, `bun`, `deno` y Python. Consultar los nombres o si una variable está definida sigue funcionando. Evita descuidos, pero no es un sandbox.
- `maintenance` solo borra un worktree si está limpio, fusionado y sin usar. Un archivo
  `.dotskills-protect` vacío en la raíz de un proyecto desactiva la limpieza en él.
- `dotskills hook-mode rust` pasa los hooks de decisiones al motor en Rust y `dotskills hook-mode js` los devuelve
  al instante. El valor por defecto es `js`.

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

Una decisión sustituida deja de aparecer en búsquedas, resúmenes y prompts. Los hooks usan los registros en dos pasos:

1. Al empezar la sesión, el agente recibe una lista de números con un resumen de una línea, de 2 KB como máximo.
2. Antes de ejecutar una herramienta, solo cuentan los registros cuyo ámbito coincide. Los críticos, los de seguridad
   y los de acciones destructivas detienen la llamada una vez por sesión. Los demás se añaden al contexto.

El grado y el ámbito se indican así: `--grade destructive --scope "git push"`. Las decisiones relacionadas se siguen
añadiendo a cada prompt.

### Modo de contexto

Cuando un comando imprime unos 8 KB o más, `context-mode` guarda el texto completo en un índice SQLite FTS5
local. El agente ve los errores, un resumen y un `run_id`, y puede buscar el resto:

```sh
dotskills context search --run <run_id> "TypeError"
dotskills context stats
```

Los dos almacenes se explican en
[Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode).

### Mapa del proyecto y selección de pruebas

Con estos comandos el agente lee menos código y ejecuta menos pruebas. Están disponibles sin activar nada y no
ejecutan nada que no hayas pedido.

```sh
dotskills map index
dotskills map query hook bridge --with-guide
dotskills guide check --root <project>
dotskills test-affected --root <project> --base main --explain
dotskills eval-gate --base main --dry-run
```

- `map` guarda en un índice local para qué sirve cada archivo. Una búsqueda devuelve tres archivos como máximo, no
  el mapa entero.
- `guide` revisa `GUIDE.md`, una ficha de hasta 3 KB que describe el proyecto.
- `test-affected` muestra las pruebas de Rust, JavaScript, TypeScript y Python a las que puede llegar un cambio. Si
  no está seguro, las elige todas.
- `eval-gate` sirve para trabajar en el propio dotskills. Solo ejecuta las pruebas de hooks, skills, ficha y CLI si
  un commit los toca.

## dotskills hub

El hub llega con la v2.0.0, junto con la alternativa de `jev` que no necesita clave de API. La v2.0.0 es compatible con los hooks,
las skills y los flujos de trabajo de la CLI de v1.x. El plugin opcional `jev` cambia a propósito en dos puntos: si no hay ningún backend
disponible para una pregunta, termina con el código 0 en lugar de 3, y rechaza los archivos secretos como `.env*` con el código 2. Consulta el [registro de cambios](../../CHANGELOG.md).

Con `dotskills hub`, compartes con tus agentes las especificaciones y las issues.
SQLite guarda las especificaciones, las issues y la lista de artefactos. Los archivos están en `.dotskills/hub-artifacts/`. Para una copia completa, detén el hub y copia la base y esa carpeta. Hay dos vistas.


- En la web puedes editar las especificaciones, seguir las issues en un tablero y consultar la galería de artefactos.
- Cada agente recibe una ficha de la tarea en curso que se ajusta a un límite de tokens.

SQLite usa el modo WAL y busca especificaciones similares con FTS5.
El hub forma parte del motor de Rust y no añade dependencias de Cargo. Si instalas dotskills sin el motor, no incluye el hub.

### Primeros pasos

Describe las reglas de la función en `nodes.json`.

```json
[
  { "kind": "Requirement", "title": "Search notes", "body": "Return matches while offline" },
  { "kind": "Invariant", "title": "Privacy", "body": "Never send note text to a server" }
]
```

Crea la especificación y una issue, reserva los archivos y lee la ficha.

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

Para cerrar la issue, adjunta las pruebas de la revisión.

```sh
dotskills hub issue move HUB-1 --to R1Review
dotskills hub brief HUB-1                      # prints the current brief_hash
dotskills hub stamp --issue HUB-1 --stage R2Pass --sha <commit> --test-cmd "npm test" --test-summary "42 passed" \
  --reviewer <reviewer-model> --author <author-model> --brief-hash <brief_hash>
dotskills hub issue move HUB-1 --to R2Pass
dotskills hub issue move HUB-1 --to Done       # also releases the claims
```

Inicia el servidor y abre `http://127.0.0.1:4317/`.

```sh
dotskills hub serve --port 4317
```

El hub guarda la base de datos en `.dotskills/hub.sqlite` y los artefactos en `.dotskills/hub-artifacts` dentro del directorio actual.
`init` no modifica `.gitignore`. Añade `.dotskills/hub.sqlite*` y `.dotskills/hub-artifacts/` si quieres excluirlos de los commits.
Cada worktree de Git tiene su propia base de datos salvo que indiques `--root` o `--db`.

### Idiomas, búsqueda y actualización

La interfaz web está disponible en English, 한국어, 日本語, 简体中文, 繁體中文, Español, Français y Deutsch. Sigue el idioma del navegador y puedes cambiarlo en la barra superior. La búsqueda de especificaciones similares usa además un índice `trigram` de FTS5, así que encuentra palabras compuestas y texto sin espacios en coreano, japonés y chino.

> **La actualización no tiene vuelta atrás.** La primera vez que v2.0.1 o una versión posterior abre `hub.sqlite`, actualiza el esquema de la versión 1 a la 2 y conserva tus datos. A partir de entonces, v2.0.0 se niega a abrir el archivo. Si quieres poder volver atrás, copia antes `.dotskills/hub.sqlite*` mientras nada esté usando el hub.

### Comandos

| Comando | Función |
|---|---|
| `init` | Crea la base de datos |
| `spec create` | Crea una especificación vacía con `--title` y `--north-star` |
| `spec propose` | Busca especificaciones similares y reglas contradictorias antes de crear la especificación con sus nodos |
| `spec revise <id>` | Guarda una versión nueva. Requiere `--note` y admite `--title`, `--north-star`, `--add-node` o `--nodes-json` |
| `spec conflicts` | Enumera los conflictos. Filtra por `--spec` y por `--status open` o `--status resolved` |
| `spec resolve-conflict <id>` | Cierra un conflicto. Indica `--action supersede`, `keep-existing` o `amend` y añade una nota con `--note`. `amend` también requiere `--amended-text` y se rechaza si el texto nuevo sigue contradiciendo la regla |
| `spec approve <id>` | Aprueba la especificación si no quedan conflictos abiertos entre reglas |
| `spec add-node <id>` | Añade un nodo con `--kind`, `--title` y `--body`. Con `--immutable` queda bloqueado |
| `spec list`, `spec show <id>` | Muestran las especificaciones |
| `issue create` | Requiere `--title` y `--goal`. También admite `--spec`, `--parent`, `--priority`, `--assignee`, `--owns`, `--reads`, `--needs`, `--fails` y `--verify-cmd` |
| `issue list`, `issue show <id>` | Muestran las issues. Con `list` puedes filtrar por `--status` y `--spec` |
| `issue move <id> --to <status>` | Cambia el estado de una issue si se permite la transición y constan las pruebas necesarias |
| `issue add-constraint <id>` | Añade una regla permanente con `--title` y `--body` |
| `claim` | Reserva rutas con `--issue`, `--agent`, `--owns` y `--reads`. Usa `--release` para liberarlas |
| `event` | Añade una entrada al registro con `--agent`, `--kind` y `--summary` |
| `checkpoint [<id>]` | Guarda un punto de control. Requiere `--auto` (el `HEAD` de Git y los nombres de los archivos con cambios sin confirmar), `--note` o ambos. Sin ID, usa la issue del agente indicado con `--agent` o la más urgente en curso |
| `stamp` | Registra las pruebas de revisión de una issue |
| `brief [<id>]` | Muestra la ficha de la issue indicada, la del agente que elijas con `--agent` o la más urgente en curso. También puedes indicar el ID con `--issue`, aquí y en `checkpoint`, pero solo una vez |
| `artifact add`, `artifact list` | Guardan y enumeran archivos HTML, SVG, PNG, JPEG, WebP, JSON, Markdown y de texto plano. `add` requiere `--file` y `--title` |
| `import-linear --file <export.json>` | Importa proyectos, issues y comentarios de una exportación de Linear sin acceder a la red |
| `serve` | Inicia el servidor web. El valor predeterminado de `--port` es 4317. Si ese puerto está ocupado, usa uno libre y muestra la dirección. Un puerto elegido con `--port` debe estar libre |

- `--owns`, `--reads`, `--needs` y `--fails` aceptan listas separadas por comas. En `--owns` y `--reads`, una coma entre llaves forma parte de la ruta, como en `src/{a,b}.rs`.
- `--nodes-json` y `--add-node` aceptan JSON o la ruta de un archivo JSON.
- Con `--base-version` y `--base-nodes`, `spec revise`, `spec approve` y `spec add-node` fallan con `STALE_BRIEF` si alguien cambió la especificación después de que la leyeras. Consulta la [edición simultánea](../reference/hub.md#editing-a-spec-at-the-same-time).
- Salvo `brief` y `serve`, los comandos devuelven JSON. Con `--json` se imprime en una sola línea.
- `dotskills` sin nada más y `--help` muestran la ayuda y terminan con 0. Si falta un subcomando o un argumento, o si un comando o una opción es desconocido, el código es 2. Si falla una operación del hub, escribe en stderr un JSON con un campo `code` y termina con 1. También ocurre si falta una opción obligatoria del hub (`missing_argument`). Si ejecutas directamente el binario del motor, termina con 2 cuando no indicas un comando y con 1 cuando una opción del hub es incorrecta. Consulta los [códigos de salida](../reference/cli.md#exit-codes).
- Los estados de una issue son `Todo`, `InProgress`, `R1Review`, `R1Fix`, `R2Pass`, `Done` y `Canceled`.
- `import-linear` identifica los proyectos por su ID de Linear y las issues por su identificador. Al repetir la importación, actualiza lo que ha cambiado en la exportación y omite el resto. Con `--verify` compara el hub con la exportación y, si hay diferencias, no guarda nada. No compara `updatedAt`, que también cambia al editar una issue en el hub.

### Cómo evitar contradicciones entre especificaciones

`spec propose` compara tu propuesta con las especificaciones del hub sin consultar ningún modelo.

- **`SIMILAR_FOUND`** enumera hasta cinco especificaciones similares y no crea ninguna. Revisa una de ellas o repite el comando con `--force-new`.
- **`CONFLICT_DETECTED`** indica que la propuesta contradice una regla vigente. El hub la guarda como borrador y bloquea la aprobación hasta que resuelvas el conflicto.

La comparación busca palabras clave y términos como «prohibido» y «permitir». Reconoce inglés, coreano, japonés, chino simplificado y
tradicional, español, francés y alemán. Para otro idioma o los términos de tu equipo, añade palabras separadas por comas en
`DOTSKILLS_HUB_FORBID_WORDS` y `DOTSKILLS_HUB_ALLOW_WORDS`, o las listas `forbidWords` y `allowWords` en `hub.config.json`. Las palabras de
ambos sitios se suman a las incluidas.
Revisa el resultado, porque puede pasar por alto una contradicción o señalar un conflicto donde no lo hay.

### Cómo recuperar la ficha tras compactar el contexto

Cuando un agente compacta el contexto, el resumen puede perder detalles de la tarea. El hub reconstruye la ficha a partir
de la base de datos. La primera línea indica que, en caso de discrepancia, prevalece la ficha.

```text
[HUB-OVER-SUMMARY] Hub structured task overrides compacted summary on any conflict
brief_hash: <64 hex digits>
```

- **Límite de tokens.** Es la ventana de contexto del modelo multiplicada por una proporción, del 2 % por defecto. Ajústalas con `--context-window` y `--budget-ratio`, o fija un número exacto con `--budget-tokens`. El hub estima los tokens dividiendo el número de bytes entre 4. Omite primero los eventos recientes y los artefactos. Nunca elimina ni recorta el objetivo, las rutas reservadas, las restricciones, los invariantes ni el último punto de control, aunque superen el límite. `truncated` y `dropped_sections` indican lo que falta. Con `--strict-budget`, el comando falla con `budget_too_small` si no caben. Si no se conoce la ventana de contexto, la ficha omite la actividad reciente y el comando funciona igual.
- **Formato.** El valor predeterminado es `--format compact`. Con `--format json` obtienes JSON sin texto adicional.
- El host puede acortar la ficha de la CLI según su propio límite.

- **Ficha desactualizada.** `brief_hash` cambia si cambian la issue, el contenido de la última versión aprobada de la especificación referenciada, las reglas aplicables, el progreso o las rutas reservadas con `--owns`. Pásalo a `issue move` o `stamp` con `--brief-hash`. Si la tarea ha cambiado, el comando falla con `STALE_BRIEF` y devuelve el nuevo hash. Los borradores usan `baseVersion` para detectar conflictos.
- **Carga automática.** En Claude Code, los hooks de `project-journal` añaden la ficha al inicio de la sesión y tras la compactación. `DOTSKILLS_AGENT` tiene prioridad sobre el nombre o ID del agente que indica el host. Si no hay agente, el hub elige la issue más urgente en curso.
- **Puntos de control.** Guarda el estado de una issue con `dotskills hub checkpoint <issue-id> --auto`. Justo antes de compactar el contexto, `PreCompact` registra un punto de control de la tarea actual en la tabla `events` existente. Tras la compactación, la ficha `[HUB-OVER-SUMMARY]` recupera el último punto de control y añade una línea que recuerda al agente que anote las decisiones y los cambios de reglas acordados solo en el chat.
- **Coste.** Los hooks buscan `.dotskills/hub.sqlite` hasta la raíz de Git. Si falta, no inician el motor para la ficha ni el punto de control. `DOTSKILLS_SKIP_HOOKS=1` desactiva todos los hooks de dotskills, incluidos estos dos.

### Configuración

El hub busca cada valor primero en la variable de entorno, después en `hub.config.json`, junto a la base de datos, y por último usa el
predeterminado. Ignora los valores no válidos. Las opciones de la línea de comandos tienen prioridad. Las tres últimas solo afectan a los hooks.

| Variable de entorno | `hub.config.json` | Predeterminado |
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

### Reglas que aplica el hub

- **Reservas.** El hub reserva todas las rutas solicitadas o ninguna. Si una ruta de `--owns` se solapa con la de otra issue, devuelve `claim_conflict`. No admite rutas absolutas ni `..`. Las reservas coordinan a los agentes que usan el hub sin bloquear los archivos en disco.
- **Pruebas de revisión.** Para pasar a `R2Pass` hace falta un sello `R2Pass` favorable con un commit, un comando de prueba y un revisor distinto del autor indicado. `Done` exige ese sello o un sello `DoneProof` favorable. Cuenta la prueba más reciente: el commit debe existir en el repositorio Git, el contenido revisado no debe haber cambiado (`briefScopeHash`) y ninguna comprobación posterior puede haber fallado. El hub no ejecuta los tests.
- **Reglas permanentes.** No puedes editar ni borrar las reglas de `issue add-constraint` ni los nodos añadidos con `--immutable`. Al resolver un conflicto con `supersede`, el hub conserva la regla anterior y la marca como sustituida.
- **Dependencias.** El hub rechaza las listas de `--needs` que crearían un ciclo.

### Seguridad de la interfaz web

- El servidor solo escucha en `127.0.0.1`. `--host` no acepta otras direcciones. El servidor rechaza las solicitudes con una cabecera `Host` ajena.
- No hace falta iniciar sesión. Cualquier programa de tu equipo con acceso al puerto puede usar el hub.
- Cada cambio requiere la cabecera `X-Dotskills-Token`. El servidor genera un token nuevo en cada arranque y rechaza las solicitudes con un `Origin` o `Referer` de otro sitio.
- El cuerpo de cada solicitud admite hasta 2 MiB, o 20 MiB al subir un artefacto.
- Una política de seguridad de contenido (CSP) aísla los artefactos HTML y SVG. Sus scripts pueden ejecutarse sin tener acceso a la página del hub, a su token ni a su API.
- El servidor elige los nombres de los archivos y rechaza las rutas guardadas que apunten fuera del directorio de artefactos.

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

![Sin dotskills y con dotskills: un log de pruebas se reduce un 93,5 %, uno de compilación un 94,2 %, una respuesta JSON un 96,1 % y la búsqueda de un módulo un 97,9 %. eval-gate omite sus pruebas en commits que solo cambian documentación. Los tokens por turno en un monorepo en producción bajaron entre un 53 % y un 60 %.](../diagrams/benchmark-savings.svg)

### Sin dotskills vs con dotskills

| Tarea | Sin dotskills | Con dotskills | Diferencia |
|---|---|---|---:|
| Leer un log de pruebas con 2 fallos | 24 957 B | Resumen de `context-mode`: 1618 B | −93,5 % |
| Leer un log de compilación con 1 error | 15 246 B | Resumen de `context-mode`: 887 B | −94,2 % |
| Leer una respuesta JSON con 1 elemento erróneo | 27 332 B | Resumen de `context-mode`: 1065 B | −96,1 % |
| Encontrar un módulo en este repositorio | Leer `MODULE_MAP.md`: 16 668 B, unos 4167 tokens | `map query --with-guide`: 358 B, unos 90 tokens, en 25,2 ms | −97,9 % |
| Elegir pruebas en un proyecto generado con 10 pruebas | Ejecutar las 10 | `test-affected` elige 0 si solo cambia la documentación, 1 si cambia un módulo y 3 si es un módulo compartido | Según el cambio |
| Revisar un commit de dotskills que solo cambia documentación | Ejecutar en cada commit los cuatro grupos de pruebas (hooks, skills, ficha y CLI): 5196,5 ms, medidos con `eval-gate` en un commit que cambia una skill | Solo cambia documentación, así que `eval-gate` las omite: 162,8 ms | −96,9 % |
| Configurar cinco hosts | Editar los hooks de cada host | Un `install`, que escribe cada archivo de ajustes una vez como máximo | Sin cronometrar |
| Trabajar 96 días en un monorepo en producción | 446K–531K tokens por turno | 210K tokens por turno a finales de diciembre | De −53 % a −60 %, [observado](#mediciones-de-campo-registro-de-producción-de-96-días) |

- **Logs.** Las muestras son generadas y repetitivas, por lo que se comprimen bien. Una salida más variada se reduce menos.
  Codex conserva la salida original y aquí no ahorra nada.
- **Mapa.** El tamaño es la mediana de cinco búsquedas, que devolvieron entre 115 y 505 B. El tiempo corresponde a la búsqueda de
  ese tamaño.
- **`eval-gate`.** Ambos tiempos son ejecuciones de `eval-gate`, en dos commits distintos. En el de 5196,5 ms cambió una skill y se
  ejecutaron los cuatro grupos (cinco archivos de pruebas): es lo que cuesta revisar por completo cada commit. En el de 162,8 ms solo
  cambió documentación y se omitieron.
- **Condiciones.** Medido con la versión 1.46.0 en Windows 11 x64 con 64 GB de RAM, Node.js 26.15.1 y Rust 1.101.0. Las pruebas elegidas
  se volvieron a contar con la 1.46.1. Los tiempos son medianas y dependen del equipo. Los tokens se estiman dividiendo los bytes
  entre 4, salvo en la última fila.

### Qué omite `test-affected`

- **En el proyecto generado** omite entre 7 y 10 de las 10 pruebas. En cuanto un archivo JavaScript carga un módulo con un nombre
  calculado, cualquier cambio en un módulo JavaScript ejecuta las 10, aunque no llegue a ese archivo: el nombre podría ser el de
  cualquier módulo.
- **En el propio dotskills no omite nada.** En cada uno de los 20 últimos commits eligió todas las pruebas, porque algunos de sus
  archivos cargan módulos con un nombre calculado. Prefiere ejecutarlo todo antes que pasar por alto una prueba.
- **En el monorepo en producción** la tasa de omisión aún no se ha medido. Las mediciones de campo de abajo no la incluyen.

Para repetir las mediciones, ejecuta esto en un clon. Necesita Rust y no toca tus ajustes ni tus registros. Todos los resultados
están en la [wiki](https://github.com/ChibiKit/dotskills/wiki/Benchmarks).

```sh
node benchmarks/run-bench.mjs
```

## Mediciones de campo (registro de producción de 96 días)

Los registros de sesión van de finales de septiembre a finales de diciembre de 2026 y proceden de un gran monorepo en producción:
96 días, más de 10 000 commits y más de 1M de líneas de código. La media de tokens por turno bajó de 446K–531K antes de usar
dotskills a 210K a finales de diciembre, ya con todo el trabajo en paralelo. Es entre un 53 % y un 60 % menos.

| Periodo | Tokens por turno | Turnos por sesión | Tokens por commit | Sesiones paralelas | Commits | Tokens totales |
|---|---:|---:|---:|---:|---:|---:|
| Antes de dotskills | 446K–531K | — | — | — | — | — |
| Principios de diciembre | 301K | — | — | — | — | — |
| Mediados de diciembre | 242K | 142 | 10,30M | 167 | 556 | 5,72B |
| Finales de diciembre | 210K | 55 | 7,48M | 479 | 734 | 5,49B |

K significa mil, M un millón y B mil millones. Una raya indica que no se ha publicado ningún valor.

De mediados a finales de diciembre, los turnos por sesión bajaron un 61 %, los tokens por commit un 27 % y los tokens totales un 4 %.
Las sesiones paralelas se multiplicaron por 2,9 y los commits aumentaron un 32 %. `context-mode` dejó fuera del contexto 87,3 MB de
logs de comandos y pruebas.

- **No es un experimento controlado.** Las cifras proceden de trabajo real, y también influyen los cambios en las tareas y el
  reparto entre varios modelos.
- **Falta noviembre** porque, tras limpiar los logs antiguos, quedaron muy pocas sesiones.
- **La tasa de aciertos de la caché de prompts bajó** del 98,4 % al 95,5 % a finales de diciembre, al repartir el trabajo en más
  sesiones paralelas.

## Idioma de las respuestas

dotskills no fija el idioma en que responde tu agente. Si responde en otro idioma, usa una de estas opciones.

### Opción 1: una línea en tu archivo de instrucciones

Suele ser suficiente. Añade una línea al archivo de instrucciones globales de cada host que uses:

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

### Opción 2: una capa personal que repite la regla

En sesiones largas, el agente puede volver a cambiar de idioma. Un plugin local puede añadir la regla a cada mensaje.
Está en tu carpeta de datos, fuera de este repositorio, así que las actualizaciones no lo tocan.

1. Crea `~/.dotskills/local-plugins/reply-language/` con estos cuatro archivos.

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

   `hooks-handlers/on-prompt.mjs`, con tu regla en `RULE`

   ```js
   const RULE = "Respóndeme siempre en español.";
   console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: RULE } }));
   ```

2. Regístralo en `~/.dotskills/config.json`:

   ```json
   { "version": 1, "localPlugins": [{ "name": "local/reply-language", "source": "folder" }] }
   ```

3. Ejecuta `dotskills install` y empieza una sesión nueva.

Para rechazar además las respuestas en otro idioma, añade un hook `Stop` que lea `last_assistant_message` e imprima
`{"decision": "block", "reason": "..."}`. Limita cuántas veces bloquea para que la sesión no entre en un bucle.

### Idioma de salida de la CLI

La ayuda, los errores y los informes están en inglés de forma predeterminada. Se usa el coreano si `DOTSKILLS_LANG` es `ko`, o si no está
definida y la configuración regional del sistema es coreana. Con `DOTSKILLS_LANG=en` la salida siempre está en inglés. Este ajuste no cambia el idioma
en que responde tu agente. Consulta el [idioma de salida](../reference/cli.md#output-language).

### Lo que aún depende del coreano

- La mayor parte del texto de las skills, los mensajes de los hooks y parte de la salida del instalador y del motor.
- `decision-memory` solo reconoce expresiones coreanas cuando recuerda al agente que registre una decisión. Registrar y buscar funciona en
  cualquier idioma. El japonés y el chino no separan las palabras con espacios, así que rara vez se encuentran solas las decisiones relacionadas.
  En ese caso, usa `dm.mjs search`.
- `humanizer-ko` solo corrige textos en coreano.

## Documentación

Estas páginas forman parte del repositorio y corresponden a la versión que clonaste (en inglés):

| Página de referencia | Contenido |
|---|---|
| [CLI](../reference/cli.md) | Comandos, opciones, códigos de salida e idioma de salida |
| [Hub](../reference/hub.md) | Estados de las issues, pruebas de revisión, edición simultánea y actualización de la base de datos |
| [Guardrails](../reference/guardrails.md) | `hub-workflow-guard` y `py-guard` |
| [Troubleshooting](../reference/troubleshooting.md) | Instalación del motor, varios hosts y errores comunes |
| [Project cards and PR evals](../guide.md) | `GUIDE.md`, `test-affected` y `eval-gate` |

La wiki ofrece más contexto:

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
| [Benchmarks](https://github.com/ChibiKit/dotskills/wiki/Benchmarks) | Comparaciones medidas, condiciones y comandos |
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
