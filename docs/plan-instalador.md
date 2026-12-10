# Plan del instalador de Windows (I0)

Estado: plan, 2026-12-08. Lo ejecuta el piloto automático (punto 10) sesión por sesión; el avance queda en `docs/avance-instalador.md`.

Manda, en este orden: `CLAUDE.md`, la sección **Reconciliación 2026-12** de `docs/adr/001-empaquetado-windows.md` y este plan. Donde la parte vieja del ADR (S4–S8) contradiga a la reconciliación, manda la reconciliación.

**Objetivo.** Un `MiniDeck-Setup.exe` que deje MiniDeck como una app normal: ícono propio en Inicio y en el escritorio, ícono en la bandeja con menú (Abrir panel, Emparejar iPad, Reiniciar, Detener, Salir, Ver log), arranque solo al iniciar sesión, sin consola, node incluido (versión fija verificada por SHA256), firewall resuelto y desinstalador limpio. El iPad ya emparejado no se vuelve a emparejar.

**Rama de trabajo:** `instalador`, creada desde `plan-instalador`. Nadie hace merge a `main` salvo Luis, al final.

---

## 1. Qué ya existe y sirve

VERIFICADO leyendo el código en `0fd1ac6` (main). Tabla completa en el ADR, "Reconciliación 2026-12 → Qué existe".

- **Se reutiliza tal cual:** `--data-dir` y la protección icacls de la carpeta de datos (S2); la guarda de carpeta ajena y la lista única de nombres (`src/data-files.ts`); la migración E1–E4 con `.migrando` y config al último (S3); el logger con rotación, BOM y redacción (S); PID + puerto como barrera de una instancia (S); `panel-url.local.json` protegido (S); el camino de cierre ordenado que usa `/api/apagar` (S); el modo sin consola `--autostart` (todo al log, error fatal al log y salida 1).
- **Cambia:** la migración tiene que copiar `iconos/` (hoy solo avisa) y negarse si el MiniDeck del repo está corriendo; node necesita un modo `--bandeja` (cierre por stdin, salida 4 si ya corre, mensajes sin `npm run`); `autostart.ts remove` tiene que comprobar que la tarea **MiniDeck** es la suya antes de borrarla.
- **Sobra en la instalación (sigue en el modo repo):** la tarea programada y `MiniDeckOculto.exe`. El instalador las retira al migrar. El canal JSON por stdin/stdout del ADR original no se construye: queda solo "cerrar stdin = detener".

## 2. Diferencias de S con el ADR: decididas

Detalle y argumento en contra de cada una en el ADR ("Decisiones"). Resumen:

| Tema | ADR original | S construyó | Queda | En contra (una línea) |
|---|---|---|---|---|
| Logs | `%LOCALAPPDATA%\MiniDeck\logs` | `<datos>\logs` | **`%APPDATA%\MiniDeck\logs`** (lo de S) | Roaming en equipos de dominio; en un PC personal no aplica |
| Arranque | Clave Run de HKCU | Tarea programada + lanzador | **Clave Run** (la bandeja relanza node) | Si la bandeja misma cae, nadie la relanza hasta el próximo inicio de sesión |
| Una instancia | Mutex + pipe | PID + puerto | **Las dos:** mutex y eventos en la bandeja; PID + puerto en node | Dos mecanismos que mantener |
| Detener | Línea JSON por stdin | `POST /api/apagar` | **Bandeja: cerrar stdin. Repo: `/api/apagar`.** Instalador/desinstalador: `MiniDeck.exe --salir` | La URL del panel vive en disco (protegida), no solo en memoria |
| ¿Lanzador C# = bandeja? | Bandeja nueva | Lanzador oculto | **Sí, programa nuevo** `installer/bandeja/MiniDeck.cs`; `MiniDeckOculto.cs` no se toca | Política de reinicio duplicada en dos `.cs` |

## 3. Migración desde el modo repo

Meta: el iPad **no** se vuelve a emparejar y no se pierde nada: token (`config.local.json`), botones (`buttons.local.json` y respaldos), imágenes (`iconos/`) y OBS (`obs.local.json`).

1. **Página opcional del instalador** "¿Ya usabas MiniDeck desde el repo?". Si sí, Luis elige la carpeta `server` del repo. Se acepta solo si tiene `config.local.json` y `src\index.ts`.
2. **El MiniDeck del repo tiene que estar detenido.** `--migrate-from` (I2) lo comprueba con el PID del origen y el puerto de la config del origen; si está corriendo sale con **código 5** y el instalador dice: "Detén el MiniDeck del repo (en la carpeta server: `npm run autostart:stop`) y pulsa Reintentar". El instalador nunca lo detiene por su cuenta.
3. **Migrar:** `runtime\node.exe app\src\index.ts --data-dir "%APPDATA%\MiniDeck" --migrate-from "<server del repo>"`. 0 y 3 = éxito; 5 = reintentar; cualquier otro = error que impide seguir (sin primer arranque, para que nunca se cree un token nuevo).
   - I2 agrega `iconos/`: solo nombres `<sha256>.png` cuyo contenido da ese mismo sha256, hasta 512, por `.migrando\iconos\` y antes de `config.local.json` (que sigue siendo lo último). Un `.png` cuyo hash no calza no se copia (una línea de aviso, sin ruta); los temporales `tmp-*.part` nunca.
   - El origen no cambia (se copia, no se mueve). El token no cambia (byte a byte, ya probado en S3).
4. **Retirar la tarea "MiniDeck" del modo repo**, después de migrar con éxito: `runtime\node.exe app\src\autostart.ts remove --solo-la-de-minideck` (I3). Lee la tarea con `schtasks /Query /TN MiniDeck /XML`; si su acción es `%LOCALAPPDATA%\MiniDeck\arranque\MiniDeckOculto.exe`, la borra (sin admin) junto con ese lanzador. Si apunta a otra cosa, no la toca y lo dice. Si no se retira, las dos instancias compiten por el puerto al iniciar sesión: la segunda sale (PID + puerto) y el log lo dice.
5. **Dos configs:** el repo conserva su `config.local.json`; el aviso de S3 ("hay una instalación con su propia configuración") ya aparece si alguien vuelve a correr `npm start` en el repo.
6. `MiniDeck.bat` (fuera del repo) lo retira Luis en la prueba final (U2).

## 4. Firewall

La red de Luis hoy está en perfil **Público**. Decisión (argumento en contra en el ADR, decisión 7):

| Regla (nombre ASCII, para `netsh`) | Acción | Perfiles | Limitada a |
|---|---|---|---|
| `MiniDeck iPad` | permitir, entrada | **solo Privado** | programa `{app}\runtime\node.exe`, TCP, puerto local 47800, `remoteip=localsubnet` |
| `MiniDeck bloqueo red publica` | bloquear, entrada | Público y Dominio | programa `{app}\runtime\node.exe`, todos los puertos |
| `MiniDeck` (la del README) | se **borra** | — | — |

- Comandos exactos que corre `MiniDeck.exe --firewall instalar` (elevado, con `netsh.exe` de System32 y `<node>` calculado por el propio exe desde su carpeta):
  ```
  netsh advfirewall firewall delete rule name="MiniDeck"
  netsh advfirewall firewall delete rule name="MiniDeck iPad"
  netsh advfirewall firewall delete rule name="MiniDeck bloqueo red publica"
  netsh advfirewall firewall add rule name="MiniDeck iPad" dir=in action=allow program="<node>" protocol=TCP localport=47800 remoteip=localsubnet profile=private enable=yes
  netsh advfirewall firewall add rule name="MiniDeck bloqueo red publica" dir=in action=block program="<node>" profile=public,domain enable=yes
  ```
  Un `delete` que no encuentra la regla no es error. `--firewall quitar` corre solo los dos `delete` de las reglas nuevas. `--firewall plan instalar|quitar` imprime esas líneas sin ejecutar nada (para las pruebas).
- **UAC:** 1 al instalar (casilla "Abrir el puerto para el iPad en redes privadas", marcada por defecto), 0 al actualizar (`MiniDeck.exe --firewall estado` sin elevar; si no puede leer las reglas sin admin, se eleva igual: NO SÉ, se prueba en U1), 1 al desinstalar (opcional).
- **Red en Público:** `MiniDeck.exe --red` imprime `privada`, `publica`, `dominio` o `desconocida` (API de Network List Manager por COM, sin PowerShell). El instalador, si da `publica`, muestra: "Tu red está como Pública: el iPad no podrá conectar. Si es la red de tu casa, márcala como Privada en Configuración → Red e Internet → (tu red) → Tipo de perfil de red." La bandeja muestra el mismo aviso una vez por arranque. Nadie cambia el perfil por Luis.
- Si `port` en la config no es 47800, node lo deja en el log en modo bandeja ("la regla del firewall es para 47800") (I1).
- No se tocan las reglas que Windows creó para el node de desarrollo.

## 5. Ícono propio

- `installer/icono/minideck.svg`, diseño propio (nada de Lucide ni marcas ajenas): `viewBox="0 0 256 256"`, solo `<rect>` (con `rx`) y `<circle>`, rellenos planos. Fondo cuadrado redondeado `#161A21` con borde `#252B35`; cuatro teclas 2×2 redondeadas, una de ellas de acento `#4C8DFF` y las otras `#F1F3F6`. A 16 px se tiene que leer como "cuadrado con cuatro teclas".
- `installer/icono/generar-ico.mjs`, sin dependencias: entiende **solo** ese subconjunto (cualquier otro elemento o atributo = error), rasteriza con supermuestreo 4×4 a 16, 20, 24, 32, 40, 48, 64 y 256 px, codifica PNG con `node:zlib` (nivel 9, sin fecha ni metadatos) y arma el `.ico` con entradas PNG.
- **Reproducible:** dos corridas con el mismo node dan los mismos bytes (prueba). El `.ico` **no se versiona**: `*.ico` va al `.gitignore` y a la lista de `binarios.yml`.
- Usos: `/win32icon` de la bandeja (ícono del exe y de los accesos directos), `NotifyIcon`, `SetupIconFile` y `UninstallDisplayIcon` del instalador.

## 6. Construcción

- **Dónde:** en el PC de Luis (`node installer/construir.mjs`). El workflow `instalador.yml` (`windows-latest`) corre lo mismo con `--sin-iscc` y las pruebas de `installer/`, y **nunca sube artefactos**.
- **Herramientas fijadas:**
  - node del runtime: **v26.14.0** (la misma que se usa hoy para desarrollar y probar), `node-v26.14.0-win-x64.zip`. Versión y SHA256 son constantes en `installer/versiones.mjs`. El SHA256 se toma una vez de `https://nodejs.org/dist/v26.14.0/SHASUMS256.txt` en I6 y queda versionado; el build **no** baja SHASUMS en cada corrida y falla si el hash no coincide. Caché en `installer/.cache/` (ignorada).
  - Bandeja: `csc.exe` de `%WINDIR%\Microsoft.NET\Framework64\v4.0.30319` (C# 5).
  - Instalador: **Inno Setup 7** (7.1.1 o posterior; la 7 es la que recomienda jrsoftware.org desde 2026); el build busca ISCC en la variable `ISCC`, `%ProgramFiles%\Inno Setup 7\ISCC.exe`, `%ProgramFiles(x86)%\Inno Setup 7\ISCC.exe` y `%LOCALAPPDATA%\Programs\Inno Setup 7\ISCC.exe`, exige que diga "Inno Setup 7." y anota la versión exacta en su salida. Lo instala Luis (U0); el CI lo instala con versión fija (I7b).
  - Dependencias de node: `npm ci --omit=dev --ignore-scripts` (sin scripts de instalación; robotjs usa su prebuild N-API y el build comprueba que carga con el node incluido).
- **Qué entra (lista blanca):**
  ```
  dist\MiniDeck\
    MiniDeck.exe                 bandeja (compilada en el build)
    MiniDeck.ico                 generado desde el SVG
    runtime\node.exe             solo node.exe del zip oficial
    app\src\**                   de server\src (incluye panel\public)
    app\package.json, app\package-lock.json
    app\buttons.example.json, app\obs.example.json
    app\node_modules\**          npm ci --omit=dev --ignore-scripts
    icons\index.json, icons\*.svg, icons\LICENSE
    LICENCIAS\                   LICENSE de node, de cada dependencia de producción y del set de íconos
  ```
- **Qué nunca entra** (el build recorre `dist\` y falla si aparece): `*.local.*`, `*.bak.json`, `.env*`, `logs\`, `iconos\`, `server\test\`, `server\tools\`, `.stryker-tmp\`, `reports\`, `ios\`, `docs\`, dependencias de desarrollo (vitest, typescript, stryker), cualquier archivo fuera de la lista blanca. Ningún archivo se copia desde `%APPDATA%`.
- **Prueba de humo del build** (sin abrir puertos en la red ni ventanas): con el node incluido, `import('@jitsi/robotjs')` desde `app\`; y `--bandeja --solo-local --data-dir <temporal>` con una config de prueba en puertos libres altos: espera `panel-url.local.json`, cierra stdin y exige salida 0. `--solo-local` (I1) hace que el deck escuche en 127.0.0.1, así Windows no muestra su aviso de firewall.
- **Salida:** `installer\Output\MiniDeck-Setup.exe` (ignorado) y su SHA256 en la consola.

## 7. Desinstalar y actualizar

- **Desinstalar borra:** `%LOCALAPPDATA%\Programs\MiniDeck\` entero, accesos de Inicio y escritorio, el valor `MiniDeck` de la clave Run, la entrada de "Aplicaciones" y (con 1 UAC, opcional) las dos reglas de firewall.
- **Conserva por defecto:** `%APPDATA%\MiniDeck\` completo (token, botones, OBS, `iconos\`, `logs\`). Así reinstalar no obliga a emparejar.
- **Borrar datos:** pregunta "¿Borrar también tu configuración y el emparejamiento del iPad?", **No** por defecto y No en modo silencioso. Con Sí, antes de borrar el programa: `runtime\node.exe app\src\index.ts --data-dir "%APPDATA%\MiniDeck" --borrar-datos` (I3): solo nombres de `src/data-files.ts`, sin seguir enlaces, y la carpeta si queda vacía. Nunca `DelTree` de Inno.
- **Antes de desinstalar o actualizar:** `MiniDeck.exe --salir` (evento `Local\MiniDeck.Salir`), espera hasta 15 s a que se libere el mutex. Es el único mecanismo (sin `AppMutex` de Inno, ver C11): lo corren `PrepareToInstall` e `InitializeUninstall`; si `--salir` sale con 1, un mensaje pide cerrar MiniDeck desde la bandeja y el instalador o desinstalador aborta limpio.
- **Actualizar:** mismo `AppId`; se instala encima en la misma carpeta; los datos no se tocan; la regla de firewall sigue valiendo (misma ruta de `node.exe`); al terminar, casilla "Abrir MiniDeck". Una versión vieja sin `--salir` no existe (la primera ya lo trae).

---

## 8. Sesiones

| # | Qué | Toca | Usuario en el PC |
|---|---|---|---|
| I1 | node: modo `--bandeja`, `--solo-local`, salida 4, avisos, `#emparejar` en el panel | `server/src/index.ts`, `instance.ts`, panel público | — |
| I2 | Migración completa: `iconos/` y origen en uso (código 5) | `server/src/migrate.ts`, `data-files.ts` | — |
| I3 | `--borrar-datos` y retiro seguro de la tarea del repo | `server/src/index.ts`, `autostart.ts`, `platform/windows-autostart.ts` | — |
| V-S | **Verificador del servidor** (`8eb7bf6`..fin de I3) | solo lectura | — |
| I4 | Ícono propio y su generador | `installer/icono/`, `.gitignore`, `binarios.yml` | — |
| I5 | Bandeja C# | `installer/bandeja/`, `installer/test/` | — |
| I6 | Construcción: `dist\` por lista blanca, node fijado, CI de Windows | `installer/construir.mjs`, `installer/versiones.mjs`, `.github/workflows/instalador.yml` | — |
| U0 | Luis instala Inno Setup 7 | — | **Sí** |
| I7 | Instalador Inno + archivo de Windows Sandbox | `installer/MiniDeck.iss`, `installer/sandbox/` | — |
| I7b | Prueba de instalación en CI (instalar, actualizar, desinstalar en `windows-latest`) | `.github/workflows/instalador.yml`, `installer/ci/` | — |
| V-I | **Verificador del instalador** (inicio de I4..fin de I7b) | solo lectura | — |
| U1 | Prueba en Windows Sandbox — **OPCIONAL (no bloquea)** | — | Opcional (UAC, activar Sandbox) |
| I8 | Documentación y cierre del ADR | `README.md`, `server/README.md`, ADR | — |
| U2 | Instalar en el PC real y probar | — | **Sí** (UAC, iPad, OBS) |

Estimado: **9 sesiones de construcción + 2 verificadores + 2 pasos obligatorios de Luis** (U1 es opcional), más una vuelta de arreglo por cada NO LISTO.

Modelo: todas las sesiones de construcción usan el agente `constructor` (Opus: varias tocan red, cierre de procesos, permisos o datos, y cada vuelta fallida en I5–I7 le cuesta a Luis una prueba manual). I4 alcanzaría con Sonnet; se usa el mismo agente para no tener dos definiciones. En contra: I4 gasta más tokens de lo necesario. Los verificadores usan el agente `verificador` (Opus, sesión nueva).

Cada prompt de abajo es completo (lleva sus REGLAS FIJAS con el bloque SEGURIDAD de `seguridad-repos` tal cual) y se pasa tal cual al agente `constructor`.

---

### I1: modo bandeja en node

**Modelo:** agente `constructor` (Opus). Toca cierre de procesos y stdin: un error deja huérfanos o una bandeja que relanza en bucle.

**PROMPT PARA CLAUDE CODE (I1)**
```
Sesión I1 de docs/plan-instalador.md: modo --bandeja en node. Rama: instalador (si no existe: git checkout plan-instalador && git pull && git checkout -b instalador; si existe: git checkout instalador && git pull).

Lee: CLAUDE.md; docs/plan-instalador.md (puntos 1 a 7 y esta sesión); la sección "Reconciliación 2026-12" de docs/adr/001-empaquetado-windows.md; server/README.md (secciones "Panel de configuración", "Arrancar con Windows, sin ventana", "Cerrar el servidor"); server/src/index.ts, server/src/instance.ts, server/src/logger.ts, server/src/runtime-files.ts, server/src/panel/http.ts (solo /api/apagar), server/src/panel/public/panel.js y model.js; server/test/arranque-tarea.test.ts, server/test/detener.test.ts, server/test/instancia-unica.test.ts como modelo de pruebas.

Tarea:
1. RunMode "bandeja" (flag --bandeja). Igual que --autostart (todo al log, sin consola, error fatal al log y salida 1) y además:
   a. Exige --data-dir: sin él, una línea de error y salida 1, sin crear nada.
   b. stdin "end" o "close" = el mismo cierre ordenado que /api/apagar (métricas, espejo, micrófono, server.close, salida 0). Una sola vez aunque lleguen stdin y /api/apagar juntos o stdin se cierre dos veces. stdin cerrado ANTES de que el servidor escuche: sale con 0 sin dejar PID ni panel-url.
   c. Si ya hay otro MiniDeck (runningInstance): mensaje y salida 4 (EXIT_ALREADY_RUNNING, constante exportada). Los demás modos siguen saliendo con 0.
   d. Mensajes sin "npm run": primer arranque "Empareja el iPad desde el ícono de MiniDeck en la bandeja: Emparejar iPad."; panel listo "Panel listo: ábrelo desde el ícono de MiniDeck en la bandeja."; puerto ocupado con su variante de bandeja. La URL del panel y el token nunca se imprimen.
   e. Si config.port no es 47800: una línea al log "La regla del firewall del instalador es para el puerto 47800; con otro puerto el iPad no conectará."
2. Flag --solo-local (cualquier modo): el deck escucha en 127.0.0.1 en vez de 0.0.0.0 (usa el listenHost que ya existe en StartOptions). Para la prueba de humo del build.
3. Panel: si la URL trae el fragmento #emparejar, al cargar abre el diálogo de Emparejar iPad (lo mismo que el botón) y limpia el fragmento con history.replaceState. La lógica de decisión va en model.js (función pura probada); panel.js solo la llama. El fragmento nunca llega al servidor; no cambies las guardias del panel.
4. README del servidor: sección corta "Modo bandeja (instalador)" con los códigos de salida 0/4/1 y los flags --bandeja y --solo-local.

Pruebas primero (commit "I1: pruebas en rojo (…)"), con stdin falso (PassThrough), exit falso, findRunning falso y el logger en carpeta temporal: cierre por stdin; stdin y /api/apagar a la vez = un solo cierre; stdin cerrado antes de escuchar; salida 4 con otro MiniDeck; --bandeja sin --data-dir; ningún mensaje de bandeja contiene "npm run", la URL ni el token (busca ambos tokens en el log); --solo-local escucha en 127.0.0.1; aviso de puerto distinto de 47800; model.js decide "emparejar" solo con el fragmento exacto #emparejar.

Qué se puede romper: npm start / pair / panel / --autostart (el lanzador del modo repo toma 0 como "detenido" y cualquier otro como caída: no cambies sus códigos); el cierre ordenado de autostart:stop; las capturas vivas al salir (screen-salidas); la redacción del log.

Terminado cuando: npm test, npm run typecheck verdes; las pruebas nuevas fallaron antes del código por aserción; `git grep -n "npm run" server/src` no muestra textos nuevos del modo bandeja; README con la sección nueva; CI verde.

REGLAS FIJAS (no se negocian):
- Una sola tarea: esta sesión. No adelantes trabajo de otras sesiones.
- Lee solo lo que nombra este prompt (y lo que haga falta para entenderlo, sin abrir *.local.* ni .env).
- Pruebas primero: escribe las pruebas nuevas, córrelas y míralas FALLAR por una aserción (nunca ejecutando algo real) y haz el commit de pruebas en rojo. Después el código.
- Antes de correr una prueba que pueda lanzar procesos, teclas o red: conecta primero el falso (spawn, runSync, teclado, stdin) y comprueba que el código lo usa. Una opción que el código aún no lee se ignora en silencio y la prueba ejecuta lo real.
- No debilites pruebas: prohibido borrar, saltar (skip/only/todo), relajar aserciones o subir timeouts de pruebas existentes. Si una prueba existente choca con este plan, PARA y explica.
- PROHIBIDO interactuar con ventanas, apps o procesos que ya estén abiertos en el equipo (incluido el MiniDeck que esté corriendo, OBS y la tarea MiniDeck). Solo procesos que la prueba crea y cierra; nunca matar por nombre.
- Sin UAC ni admin. No toques el firewall, tareas programadas, la clave Run ni los datos reales de %APPDATA%\MiniDeck o de server/*.local.json.
- vitest: corre con server como carpeta actual y la letra de unidad en MAYÚSCULA (Set-Location con "C:\", nunca "c:\"); con minúscula falla todo el suite.
- Al final, una vez: npm test y npm run typecheck (y npm run test:ataque si tocaste src/server.ts o los cupos). Todo verde.
- CI: después del push revisa los workflows de la rama (gh run list --branch instalador). Máximo 3 intentos de arreglo por fallo; al tercero, PARA.
- Revisión adversarial antes del commit final: ataca tu código (orden de eventos, cierres dobles, errores a mitad, entradas hostiles) y deja una prueba por caso encontrado.
- SEGURIDAD: cero tokens, claves, IPs reales, rutas de usuario, nombres de equipo o datos personales en commits. Valores sensibles solo en archivos ignorados; ejemplos con valores ficticios. No leas ni copies archivos *.local.* ni .env. Antes de cada commit: git diff --cached + gitleaks sobre lo staged. Si encuentras algo, NO commitees y avísame.
- PARA y reporta sin seguir si: necesitas UAC, admin o una prueba manual; aparece una decisión que el plan y el ADR no cubren; algo es irreversible (reescribir historial, force push, borrar datos del usuario); tendrías que tocar procesos o ventanas abiertas del usuario.
- Al terminar: commit, git pull --rebase, push a instalador (nunca a main, nunca merge), reporte de 10 a 15 líneas (qué hiciste, pruebas nuevas, commits, CI, NO SÉ) y PARAS.
```

---

### I2: migración completa

**Modelo:** agente `constructor` (Opus). Toca datos del usuario y el token: un error desempareja el iPad.

**PROMPT PARA CLAUDE CODE (I2)**
```
Sesión I2 de docs/plan-instalador.md: la migración copia iconos/ y se niega si el MiniDeck del repo está corriendo. Rama: instalador (git checkout instalador && git pull).

Lee: CLAUDE.md; docs/plan-instalador.md (puntos 1 a 7, sobre todo el 3, y esta sesión); la sección "Reconciliación 2026-12" del ADR-001 y la parte "Migración" del ADR; server/src/migrate.ts, server/src/data-files.ts, server/src/icon-store.ts (límites y nombres), server/src/instance.ts, server/src/runtime-files.ts; server/test/migracion.test.ts y server/test/datos-iconos.test.ts como modelo.

Tarea:
1. --migrate-from copia iconos/: solo entradas tipo archivo cuyo nombre en minúsculas calce <sha256>.png y cuyo contenido tenga ese sha256; máximo el tope de icon-store; nunca tmp-*.part, enlaces ni subcarpetas. Van por .migrando\iconos\ (con fsync y comparación byte a byte como el resto) y se renombran ANTES de config.local.json, que sigue siendo lo último. Un .png con hash que no calza: no se copia, una línea de aviso sin ruta. E1–E4 se mantienen; en E4 una imagen que ya existe con el mismo contenido se salta y una con contenido distinto es error, igual que los demás archivos. assertOnlyMigratedFiles acepta .migrando\iconos\ con esos nombres. Borra el aviso "las imágenes no se migran" y la nota "Pendiente para el empaquetado" del README del servidor.
2. Origen en uso: antes de tocar nada, si el origen tiene un PID vivo y fresco (livePid) o el puerto de SU config está ocupado (probe inyectable), sale con código 5 (EXIT_SOURCE_RUNNING, exportado) y el mensaje "El MiniDeck del repo está corriendo: detenlo (npm run autostart:stop en su carpeta server) y vuelve a intentar." Sin rutas. No crea .migrando ni la carpeta de datos.
3. Actualiza la tabla de códigos de migrate.ts, del ADR (sección Migración) y del README: 0, 3, 5, 1.

Pruebas primero (commit "I2: pruebas en rojo (…)"), en carpetas temporales y con el probe de puerto falso (nunca el puerto real): imágenes copiadas y config al último (orden de renombres registrado con el MigrateFs inyectable); hash que no calza; tmp-*.part, enlace y subcarpeta ignorados; tope de cantidad; fallo a mitad con imágenes (queda .migrando, no hay config, reintento completa); E4 con imagen igual y distinta; origen con PID vivo → 5 sin crear nada; puerto del origen ocupado → 5; el token (hash del config) igual antes y después; el origen sin cambios (hash de cada archivo).

Qué se puede romper: el token (config tiene que seguir siendo lo último y byte a byte); la guarda de carpeta ajena (que acepte solo lo que debe); migraciones que hoy funcionan sin iconos/; el arranque del servidor con .migrando presente (sigue bloqueado).

Terminado cuando: npm test y npm run typecheck verdes; las pruebas nuevas fallaron antes del código por aserción; README y ADR con los códigos 0/3/5/1; ningún texto "no se migran"; CI verde.

Autorización de Luis 2026-12-08:
A) Se permite invertir server/test/datos-iconos.test.ts:87 y server/test/iconos-panel.test.ts:395, sin borrarlas y quedando MÁS estrictas:
   - .migrando acepta solo iconos/<sha256>.png (64 hex en minúsculas, entrada tipo archivo). Sigue rechazando con prueba propia cada uno: otro nombre, mayúsculas, subcarpeta, enlace/junction y tmp-*.part.
   - --migrate-from: las imágenes llegan iguales byte a byte; un .png con hash que no calza no se copia; el texto "no se migran" ya no aparece.
   Esta autorización vale SOLO para esas dos pruebas. Cualquier otra prueba existente que choque: PARA.
B) El código 5 se comprueba antes de todo, también antes de E1 y E2. Prueba nueva: destino ya migrado (E1/E2) + origen corriendo → 5.

REGLAS FIJAS (no se negocian):
- Una sola tarea: esta sesión. No adelantes trabajo de otras sesiones.
- Lee solo lo que nombra este prompt (y lo que haga falta para entenderlo, sin abrir *.local.* ni .env).
- Pruebas primero: escribe las pruebas nuevas, córrelas y míralas FALLAR por una aserción (nunca ejecutando algo real) y haz el commit de pruebas en rojo. Después el código.
- Antes de correr una prueba que pueda lanzar procesos, teclas o red: conecta primero el falso (spawn, runSync, teclado, stdin) y comprueba que el código lo usa. Una opción que el código aún no lee se ignora en silencio y la prueba ejecuta lo real.
- No debilites pruebas: prohibido borrar, saltar (skip/only/todo), relajar aserciones o subir timeouts de pruebas existentes. Si una prueba existente choca con este plan, PARA y explica.
- PROHIBIDO interactuar con ventanas, apps o procesos que ya estén abiertos en el equipo (incluido el MiniDeck que esté corriendo, OBS y la tarea MiniDeck). Solo procesos que la prueba crea y cierra; nunca matar por nombre.
- Sin UAC ni admin. No toques el firewall, tareas programadas, la clave Run ni los datos reales de %APPDATA%\MiniDeck o de server/*.local.json.
- vitest: corre con server como carpeta actual y la letra de unidad en MAYÚSCULA (Set-Location con "C:\", nunca "c:\"); con minúscula falla todo el suite.
- Al final, una vez: npm test y npm run typecheck (y npm run test:ataque si tocaste src/server.ts o los cupos). Todo verde.
- CI: después del push revisa los workflows de la rama (gh run list --branch instalador). Máximo 3 intentos de arreglo por fallo; al tercero, PARA.
- Revisión adversarial antes del commit final: ataca tu código (orden de eventos, cierres dobles, errores a mitad, entradas hostiles) y deja una prueba por caso encontrado.
- SEGURIDAD: cero tokens, claves, IPs reales, rutas de usuario, nombres de equipo o datos personales en commits. Valores sensibles solo en archivos ignorados; ejemplos con valores ficticios. No leas ni copies archivos *.local.* ni .env. Antes de cada commit: git diff --cached + gitleaks sobre lo staged. Si encuentras algo, NO commitees y avísame.
- PARA y reporta sin seguir si: necesitas UAC, admin o una prueba manual; aparece una decisión que el plan y el ADR no cubren; algo es irreversible (reescribir historial, force push, borrar datos del usuario); tendrías que tocar procesos o ventanas abiertas del usuario.
- Al terminar: commit, git pull --rebase, push a instalador (nunca a main, nunca merge), reporte de 10 a 15 líneas (qué hiciste, pruebas nuevas, commits, CI, NO SÉ) y PARAS.
```

---

### I3: borrar datos y retirar la tarea del repo

**Modelo:** agente `constructor` (Opus). Es código que borra archivos del usuario y tareas de Windows.

**PROMPT PARA CLAUDE CODE (I3)**
```
Sesión I3 de docs/plan-instalador.md: --borrar-datos y retiro seguro de la tarea "MiniDeck" del modo repo. Rama: instalador (git checkout instalador && git pull).

Lee: CLAUDE.md; docs/plan-instalador.md (puntos 1 a 7, sobre todo 3 y 7, y esta sesión); la sección "Reconciliación 2026-12" del ADR-001 (decisiones 10 y 11); server/src/index.ts (main, resolveDirs, dataDirArg, runMigrate), server/src/data-files.ts, server/src/instance.ts, server/src/autostart.ts, server/src/platform/windows-autostart.ts; server/test/arranque-tarea.test.ts y server/test/datos.test.ts como modelo.

Tarea:
1. node src/index.ts --data-dir <ruta> --borrar-datos: borra los datos de MiniDeck de esa carpeta y sale, sin arrancar el servidor.
   - Exige --data-dir (modo instalado). Valida la ruta igual que dataDirArg. NO llama a preparePrivateDir ni crea la carpeta. Carpeta inexistente: salida 0 "No había datos".
   - Si hay un MiniDeck corriendo con esa carpeta (runningInstance, probe inyectable): salida 4 sin borrar nada.
   - Borra solo entradas tipo ARCHIVO cuyo nombre esté en las listas de src/data-files.ts (incluidos los de ejecución y temporales), los de logs/ (LOG_NAMES), los de iconos/ (isIconImagesEntry) y los de .migrando/ (assertOnlyMigratedFiles); después quita logs/, iconos/, .migrando/ y la carpeta si quedaron vacías. Con lstat: un enlace o junction no se sigue ni se borra su destino; se deja y cuenta como ajeno.
   - Si queda algo ajeno: salida 0 con "Quedaron archivos que no son de MiniDeck; no se tocaron." Error de disco: salida 1. Mensajes sin rutas.
2. autostart.ts remove --solo-la-de-minideck (para el instalador): antes de borrar, lee la tarea con schtasks /Query /TN MiniDeck /XML (runOutput inyectable) y solo la borra si el <Command> de su acción es exactamente la ruta del lanzador (%LOCALAPPDATA%\MiniDeck\arranque\MiniDeckOculto.exe, sin distinguir mayúsculas). Si apunta a otra cosa: no la borra, salida 0 con "Hay una tarea MiniDeck que no creó MiniDeck: no se tocó." Sin la tarea: borra el lanzador si quedó y sale 0. El remove sin el flag sigue igual que hoy.
3. Agrega ambos al README del servidor (sección "Modo bandeja (instalador)").

Pruebas primero (commit "I3: pruebas en rojo (…)"), en carpetas temporales, con runSync/runOutput falsos (nunca schtasks real) y probe falso: carpeta solo con archivos de MiniDeck → queda vacía y se borra; archivo ajeno → se conserva junto con su carpeta; junction dentro de la carpeta de datos apuntando a una carpeta temporal con un archivo → el archivo sigue ahí; MiniDeck corriendo → 4 y nada borrado; sin --data-dir → error; carpeta inexistente → 0 sin crearla; --borrar-datos nunca invoca icacls (runSync falso sin llamadas); tarea con Command del lanzador → /Delete; con otro Command → sin /Delete; XML roto o vacío → sin /Delete.

Qué se puede romper: datos ajenos si una ruta o un nombre se compara mal (mayúsculas, enlaces); el autostart:remove del modo repo; borrar algo con la carpeta de datos equivocada (--data-dir apuntando al repo: dataDirArg ya lo prohíbe, compruébalo con una prueba).

Terminado cuando: npm test y npm run typecheck verdes; las pruebas nuevas fallaron antes del código por aserción; README con ambos comandos; CI verde.

REGLAS FIJAS (no se negocian):
- Una sola tarea: esta sesión. No adelantes trabajo de otras sesiones.
- Lee solo lo que nombra este prompt (y lo que haga falta para entenderlo, sin abrir *.local.* ni .env).
- Pruebas primero: escribe las pruebas nuevas, córrelas y míralas FALLAR por una aserción (nunca ejecutando algo real) y haz el commit de pruebas en rojo. Después el código.
- Antes de correr una prueba que pueda lanzar procesos, teclas o red: conecta primero el falso (spawn, runSync, teclado, stdin) y comprueba que el código lo usa. Una opción que el código aún no lee se ignora en silencio y la prueba ejecuta lo real.
- No debilites pruebas: prohibido borrar, saltar (skip/only/todo), relajar aserciones o subir timeouts de pruebas existentes. Si una prueba existente choca con este plan, PARA y explica.
- PROHIBIDO interactuar con ventanas, apps o procesos que ya estén abiertos en el equipo (incluido el MiniDeck que esté corriendo, OBS y la tarea MiniDeck). Solo procesos que la prueba crea y cierra; nunca matar por nombre.
- Sin UAC ni admin. No toques el firewall, tareas programadas, la clave Run ni los datos reales de %APPDATA%\MiniDeck o de server/*.local.json.
- vitest: corre con server como carpeta actual y la letra de unidad en MAYÚSCULA (Set-Location con "C:\", nunca "c:\"); con minúscula falla todo el suite.
- Al final, una vez: npm test y npm run typecheck (y npm run test:ataque si tocaste src/server.ts o los cupos). Todo verde.
- CI: después del push revisa los workflows de la rama (gh run list --branch instalador). Máximo 3 intentos de arreglo por fallo; al tercero, PARA.
- Revisión adversarial antes del commit final: ataca tu código (orden de eventos, cierres dobles, errores a mitad, entradas hostiles) y deja una prueba por caso encontrado.
- SEGURIDAD: cero tokens, claves, IPs reales, rutas de usuario, nombres de equipo o datos personales en commits. Valores sensibles solo en archivos ignorados; ejemplos con valores ficticios. No leas ni copies archivos *.local.* ni .env. Antes de cada commit: git diff --cached + gitleaks sobre lo staged. Si encuentras algo, NO commitees y avísame.
- PARA y reporta sin seguir si: necesitas UAC, admin o una prueba manual; aparece una decisión que el plan y el ADR no cubren; algo es irreversible (reescribir historial, force push, borrar datos del usuario); tendrías que tocar procesos o ventanas abiertas del usuario.
- Al terminar: commit, git pull --rebase, push a instalador (nunca a main, nunca merge), reporte de 10 a 15 líneas (qué hiciste, pruebas nuevas, commits, CI, NO SÉ) y PARAS.
```

---

### I4: ícono propio

**Modelo:** agente `constructor` (Opus; Sonnet alcanzaría). En contra: más tokens de los necesarios.

**PROMPT PARA CLAUDE CODE (I4)**
```
Sesión I4 de docs/plan-instalador.md: ícono propio de MiniDeck y su generador .ico reproducible. Rama: instalador (git checkout instalador && git pull).

Lee: CLAUDE.md; docs/plan-instalador.md (puntos 5 y 6 y esta sesión); la decisión 8 de la "Reconciliación 2026-12" del ADR-001; .gitignore; .github/workflows/binarios.yml; scripts/gen-icons.mjs solo como ejemplo de estilo.

Tarea:
1. installer/icono/minideck.svg: diseño propio según el punto 5 del plan (viewBox 0 0 256 256, solo <rect> con rx y <circle>, rellenos planos, fondo #161A21 con borde #252B35, cuatro teclas 2x2, una de acento #4C8DFF y tres #F1F3F6). Nada copiado de Lucide ni de marcas ajenas. Legible a 16 px.
2. installer/icono/generar-ico.mjs, sin dependencias (solo node:): lee el SVG, rechaza cualquier elemento o atributo fuera del subconjunto (error con el nombre del elemento), rasteriza con supermuestreo 4x4 a 16, 20, 24, 32, 40, 48, 64 y 256 px, codifica PNG RGBA con node:zlib nivel 9 sin chunks de fecha ni texto, y escribe un .ico con entradas PNG. Uso: node installer/icono/generar-ico.mjs <salida.ico>. También exporta las funciones para las pruebas.
3. Pruebas con el runner de node (node --test installer/test/), sin dependencias: el .ico tiene las 8 entradas con sus tamaños; cada PNG tiene firma, IHDR y CRC válidos; el píxel del centro de la tecla de acento a 256 px es #4C8DFF (±2 por canal) y una esquina es transparente; dos corridas dan los mismos bytes; un SVG con <path> o con un atributo desconocido da error.
4. .gitignore: *.ico e installer/.cache/. binarios.yml: agrega ico a la lista de extensiones prohibidas.
5. installer/README.md: qué es la carpeta, cómo correr las pruebas (node --test installer/test/) y cómo generar el ícono.

Pruebas primero (commit "I4: pruebas en rojo (…)"): fallan porque el generador no existe o no exporta las funciones.

Qué se puede romper: binarios.yml (que siga pasando con el repo actual: compruébalo con el mismo grep local); un .ico versionado por error.

Terminado cuando: node --test installer/test/ verde; git ls-files no lista ningún .ico; binarios.yml verde en CI; el PNG de 16 px (exportado a una carpeta temporal) se ve como cuadrado con cuatro teclas (descríbelo en el reporte; no abras visores).

REGLAS FIJAS (no se negocian):
- Una sola tarea: esta sesión. No adelantes trabajo de otras sesiones.
- Lee solo lo que nombra este prompt (y lo que haga falta para entenderlo, sin abrir *.local.* ni .env).
- Pruebas primero: escribe las pruebas nuevas, córrelas y míralas FALLAR por una aserción (nunca ejecutando algo real) y haz el commit de pruebas en rojo. Después el código.
- Antes de correr una prueba que pueda lanzar procesos, teclas o red: conecta primero el falso (spawn, runSync, teclado, stdin) y comprueba que el código lo usa. Una opción que el código aún no lee se ignora en silencio y la prueba ejecuta lo real.
- No debilites pruebas: prohibido borrar, saltar (skip/only/todo), relajar aserciones o subir timeouts de pruebas existentes. Si una prueba existente choca con este plan, PARA y explica.
- PROHIBIDO interactuar con ventanas, apps o procesos que ya estén abiertos en el equipo (incluido el MiniDeck que esté corriendo, OBS y la tarea MiniDeck). Solo procesos que la prueba crea y cierra; nunca matar por nombre.
- Sin UAC ni admin. No toques el firewall, tareas programadas, la clave Run ni los datos reales de %APPDATA%\MiniDeck o de server/*.local.json.
- vitest (si tocas server/): corre con server como carpeta actual y la letra de unidad en MAYÚSCULA (Set-Location con "C:\", nunca "c:\").
- Al final, una vez: node --test installer/test/ (y npm test + npm run typecheck si tocaste server/). Todo verde.
- CI: después del push revisa los workflows de la rama (gh run list --branch instalador). Máximo 3 intentos de arreglo por fallo; al tercero, PARA.
- Revisión adversarial antes del commit final: ataca tu código (entradas hostiles, SVG raro, tamaños límite) y deja una prueba por caso encontrado.
- SEGURIDAD: cero tokens, claves, IPs reales, rutas de usuario, nombres de equipo o datos personales en commits. Valores sensibles solo en archivos ignorados; ejemplos con valores ficticios. No leas ni copies archivos *.local.* ni .env. Antes de cada commit: git diff --cached + gitleaks sobre lo staged. Si encuentras algo, NO commitees y avísame.
- PARA y reporta sin seguir si: necesitas UAC, admin o una prueba manual; aparece una decisión que el plan y el ADR no cubren; algo es irreversible (reescribir historial, force push, borrar datos del usuario); tendrías que tocar procesos o ventanas abiertas del usuario.
- Al terminar: commit, git pull --rebase, push a instalador (nunca a main, nunca merge), reporte de 10 a 15 líneas (qué hiciste, pruebas nuevas, commits, CI, NO SÉ) y PARAS.
```

---

### I5: bandeja C#

**Modelo:** agente `constructor` (Opus). Procesos, Job Object, elevación y firewall: lo más delicado del plan; cada vuelta fallida aparece recién en las pruebas manuales de Luis.

**PROMPT PARA CLAUDE CODE (I5)**
```
Sesión I5 de docs/plan-instalador.md: la bandeja MiniDeck.exe en C#. Rama: instalador (git checkout instalador && git pull).

Lee: CLAUDE.md; docs/plan-instalador.md (puntos 2, 4, 6 y 7 y esta sesión); la "Reconciliación 2026-12" del ADR-001 (decisiones 2 a 7) y los "Hechos de partida" del ADR (libuv y Job Objects); server/tools/arranque/MiniDeckOculto.cs (política de reinicio y log: cópialas, no las compartas); server/src/runtime-files.ts (formato y validación de panel-url.local.json); server/src/platform/windows-autostart.ts (cómo se llama a csc); server/test/arranque-tarea.test.ts (la prueba "C# 5"); lo que dejaron I1 (códigos 0/4/1, --bandeja, --solo-local, #emparejar) e I4 (installer/icono/).

Tarea: installer/bandeja/MiniDeck.cs (C# 5: sin interpolación $"", sin =>, sin ?.; compila con csc de .NET Framework 4.x) e installer/bandeja/compilar.mjs (csc /nologo /target:winexe /optimize+ /win32icon:<ico> /r:System.Windows.Forms.dll /r:System.Drawing.dll /out:<exe> <cs>; argumentos fijos, sin shell; si falla, dice por qué y no deja el exe a medias).

Modos (argumentos exactos; cualquier otro = salida 64):
- (sin argumentos) bandeja normal:
  - Mutex Local\MiniDeck.Bandeja. Si ya existe: activa el evento Local\MiniDeck.AbrirPanel y sale con 0.
  - Rutas desde la carpeta del propio exe: runtime\node.exe, app\src\index.ts; datos en Environment.GetFolderPath(ApplicationData)\MiniDeck. Si falta node o el script: globo "MiniDeck está incompleto: reinstálalo" y queda detenido.
  - Lanza node con: "<app>\src\index.ts" --bandeja --data-dir "<datos>"; UseShellExecute=false, CreateNoWindow=true, RedirectStandardInput=true, WorkingDirectory=<carpeta del exe>\app. Recién lanzado, AssignProcessToJobObject a un Job con JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK (P/Invoke). Si el Job no se puede crear o asignar: deja una línea en el log y sigue (node igual muere al cerrarse su stdin).
  - Salida de node: 0 = detenido (no relanza); 4 = "Otro MiniDeck ya está corriendo" (no relanza); otro = caída: relanza con la política de MiniDeckOculto.cs (5 s, hasta 3 en 10 min, reloj monótono). Cada relanzamiento, una línea en <datos>\logs\minideck.log con el mismo formato y BOM que MiniDeckOculto.cs.
  - NotifyIcon con MiniDeck.ico de la carpeta del exe y tooltip de estado (funcionando, detenido, reiniciando, otro MiniDeck corriendo). Menú: Abrir panel, Emparejar iPad, Reiniciar, Detener (o Iniciar si está detenido), Ver log, Salir. Doble clic = Abrir panel.
  - Abrir panel / Emparejar iPad: lee <datos>\panel-url.local.json, valida la URL con la misma expresión que validPanelUrl (^http://127\.0\.0\.1:\d{1,5}/[A-Za-z0-9_-]{43}/$, puerto 1-65535) y la abre con el navegador predeterminado (Emparejar: la misma URL + "#emparejar"). URL inválida o archivo ausente: globo "El panel no está listo; mira el log", nunca abre otra cosa. La URL no va al log.
  - Detener: cierra stdin de node, espera hasta 10 s; si sigue vivo, TerminateJobObject (o Kill de ESE proceso). Reiniciar = Detener + lanzar, con el contador de caídas en cero. Salir = Detener + quitar el ícono + liberar el mutex + salir.
  - Ver log: %WINDIR%\System32\notepad.exe "<datos>\logs\minideck.log" (si no existe, globo).
  - Evento Local\MiniDeck.Salir activado: igual que Salir. Evento AbrirPanel: igual que Abrir panel. SystemEvents.SessionEnding: Detener con espera máxima de 5 s.
  - Una vez por arranque, si --red daría "publica": globo con el aviso del punto 4 del plan.
- --salir: activa Local\MiniDeck.Salir si existe y espera hasta 15 s a poder tomar el mutex. Salida 0 si no había bandeja o ya salió; 1 si sigue viva.
- --firewall instalar | quitar | estado | plan instalar | plan quitar: exactamente las líneas de netsh del punto 4 del plan, con netsh.exe de System32, <node> = <carpeta del exe>\runtime\node.exe (comprueba que existe y que la carpeta del exe está bajo LocalApplicationData\Programs\MiniDeck; si no, salida 1 sin correr nada). "plan" solo imprime las líneas. "estado" (sin elevar) sale con 0 si las dos reglas existen, 2 si falta alguna, 1 si no pudo leer. instalar/quitar comprueban que el proceso está elevado; si no, salida 1 sin correr nada.
- --red: imprime privada | publica | dominio | desconocida (Network List Manager por COM: CLSID DCB00C01-570F-4A9B-8D69-199FDBA5723B, redes conectadas; si hay varias, la peor: publica > dominio > privada).
- --autoprueba <carpeta> <escenario>: para las pruebas. Sin NotifyIcon ni navegador: en vez de abrir URLs o el log, escribe líneas "abrir <url>" / "rechazada" / "log" / "estado <x>" en <carpeta>\autoprueba.txt. Usa <carpeta>\datos como carpeta de datos y nombres de mutex y eventos con sufijo ".autoprueba" (nunca choca con la bandeja real). Los escenarios los define installer/test/bandeja.test.mjs.

Pruebas (node --test installer/test/), primero, commit "I5: pruebas en rojo (…)". Arman en una carpeta temporal: MiniDeck.exe compilado con compilar.mjs, runtime\node.exe = copia de process.execPath, app\src\index.ts = installer/test/fixtures/node-falso.ts (script de prueba que, según una variable de entorno que pone el test, escribe panel-url.local.json válido o inválido, espera el cierre de stdin y sale con 0, sale con 1 o con 4, ignora stdin, o lanza un hijo suelto (detached) y uno atado y anota sus PID). Casos:
  - arranca y Salir: node sale con 0, la bandeja sale, no queda node vivo (PID anotado);
  - caída: 3 relanzamientos y se rinde; líneas en el log con BOM;
  - código 4: sin relanzar, estado "otro MiniDeck";
  - node que ignora stdin: muerto a los ~10 s por el Job;
  - segunda instancia: sale con 0 y la primera anota "abrir <url>";
  - URL inválida o con otro host: "rechazada";
  - Emparejar: "abrir <url>#emparejar";
  - --salir con bandeja corriendo: sale 0 y la bandeja terminó; sin bandeja: 0;
  - hijos de node: al Salir, el hijo atado murió y el suelto (detached) sigue vivo (el test lo mata por su PID al terminar);
  - --firewall plan instalar|quitar: líneas exactas del plan con la ruta de la carpeta temporal; --firewall instalar sin elevar: salida 1 y no corrió netsh;
  - argumentos desconocidos: 64;
  - C# 5: el .cs no tiene $", =>, ?. ni "nameof".
  - C9 (corregido por Luis tras V-I vuelta 1; prueba estática de los DOS .cs que lanzan procesos): en MiniDeck.cs el FileName de cada ProcessStartInfo/Process.Start sale solo de rutas fijas calculadas desde la carpeta del exe y ningún valor de args[] ni de variables de entorno llega a FileName ni a Arguments salvo los flags permitidos y documentados; en server/tools/arranque/MiniDeckOculto.cs (recibe sus rutas de la tarea programada por argumentos, y eso es correcto: la superficie es el XML de la tarea, ya verificado en V-S; su código no se cambia) con 3 o más argumentos no se ejecuta args[2] ni se agrega a Arguments, FileName = args[0] y Arguments = args[1] entre comillas, nada más, y UseShellExecute=false. Las pruebas deben fallar con una mutación que haga ejecutar args[2] o pasarle args[2..] a node: compruébalo con una mutación temporal (sin commitearla) y anótalo en el reporte.
  Los procesos que crea la prueba se cierran siempre (finally), por PID, nunca por nombre.

Qué se puede romper: procesos huérfanos en el PC de Luis si una prueba falla a mitad (todo en finally); que una prueba choque con la bandeja real (sufijo .autoprueba); que --firewall corra algo sin estar elevado; abrir una URL que no sea del panel.

Terminado cuando: node --test installer/test/ verde (dos corridas seguidas, para ver que no queda nada vivo entre ellas); el exe compila sin advertencias; ningún .exe versionado; CI verde. No ejecutes la bandeja sin --autoprueba ni ningún --firewall que no sea "plan" o "estado": eso es de U1/U2.

REGLAS FIJAS (no se negocian):
- Una sola tarea: esta sesión. No adelantes trabajo de otras sesiones.
- Lee solo lo que nombra este prompt (y lo que haga falta para entenderlo, sin abrir *.local.* ni .env).
- Pruebas primero: escribe las pruebas nuevas, córrelas y míralas FALLAR por una aserción (nunca ejecutando algo real) y haz el commit de pruebas en rojo. Después el código.
- Antes de correr una prueba que pueda lanzar procesos, teclas o red: conecta primero el falso (aquí: el node falso y --autoprueba) y comprueba que el código lo usa. Una opción que el código aún no lee se ignora en silencio y la prueba ejecuta lo real.
- No debilites pruebas: prohibido borrar, saltar (skip/only/todo), relajar aserciones o subir timeouts de pruebas existentes. Si una prueba existente choca con este plan, PARA y explica.
- PROHIBIDO interactuar con ventanas, apps o procesos que ya estén abiertos en el equipo (incluido el MiniDeck que esté corriendo, OBS y la tarea MiniDeck). Solo procesos que la prueba crea y cierra; nunca matar por nombre.
- Sin UAC ni admin. No toques el firewall, tareas programadas, la clave Run ni los datos reales de %APPDATA%\MiniDeck o de server/*.local.json.
- vitest (si tocas server/): corre con server como carpeta actual y la letra de unidad en MAYÚSCULA (Set-Location con "C:\", nunca "c:\").
- Al final, una vez: node --test installer/test/ (y npm test + npm run typecheck si tocaste server/). Todo verde.
- CI: después del push revisa los workflows de la rama (gh run list --branch instalador). Máximo 3 intentos de arreglo por fallo; al tercero, PARA.
- Revisión adversarial antes del commit final: ataca tu código (orden de eventos, cierres dobles, node que muere mientras lo detienes, eventos que llegan juntos, URL hostil) y deja una prueba por caso encontrado.
- SEGURIDAD: cero tokens, claves, IPs reales, rutas de usuario, nombres de equipo o datos personales en commits. Valores sensibles solo en archivos ignorados; ejemplos con valores ficticios. No leas ni copies archivos *.local.* ni .env. Antes de cada commit: git diff --cached + gitleaks sobre lo staged. Si encuentras algo, NO commitees y avísame.
- PARA y reporta sin seguir si: necesitas UAC, admin o una prueba manual; aparece una decisión que el plan y el ADR no cubren; algo es irreversible (reescribir historial, force push, borrar datos del usuario); tendrías que tocar procesos o ventanas abiertas del usuario.
- Al terminar: commit, git pull --rebase, push a instalador (nunca a main, nunca merge), reporte de 10 a 15 líneas (qué hiciste, pruebas nuevas, commits, CI, NO SÉ) y PARAS.
```

---

### I6: construcción

**Modelo:** agente `constructor` (Opus). Lista blanca y hash fijado: un error mete datos locales o un node no verificado en el instalador.

**PROMPT PARA CLAUDE CODE (I6)**
```
Sesión I6 de docs/plan-instalador.md: script de construcción de dist\MiniDeck y CI de Windows. Rama: instalador (git checkout instalador && git pull).

Lee: CLAUDE.md; docs/plan-instalador.md (punto 6 completo y esta sesión); la decisión 9 de la "Reconciliación 2026-12" del ADR-001; server/package.json; server/src/icons.ts (ICONS_DIR: icons\ queda junto a app\); server/src/buttons.ts (de dónde copia buttons.example.json); installer/README.md; installer/icono/ e installer/bandeja/ (I4 e I5); .github/workflows/binarios.yml.

Tarea:
1. installer/versiones.mjs: NODE_VERSION = "26.14.0" y NODE_ZIP_SHA256 de node-v26.14.0-win-x64.zip, copiado una vez de https://nodejs.org/dist/v26.14.0/SHASUMS256.txt (anota en el commit de dónde salió). INNO_MAJOR = 7.
2. installer/construir.mjs [--sin-iscc]:
   - Borra y crea dist\MiniDeck (solo esa carpeta, comprobando que está dentro del repo).
   - node: usa installer/.cache/node-v26.14.0-win-x64.zip o lo baja por https de nodejs.org; verifica SHA256 contra la constante (si no calza: borra la descarga y falla). Extrae SOLO node.exe y LICENSE (tar.exe de System32 con argumentos fijos, o un lector de zip propio) a runtime\ y LICENCIAS\node.txt.
   - app\: copia por lista blanca desde server\ (src\**, package.json, package-lock.json, buttons.example.json, obs.example.json) y corre npm ci --omit=dev --ignore-scripts dentro de app\ (con el npm de desarrollo).
   - icons\: index.json, *.svg y LICENSE desde icons\ del repo.
   - MiniDeck.ico con installer/icono/generar-ico.mjs; MiniDeck.exe con installer/bandeja/compilar.mjs.
   - LICENCIAS\: el LICENSE de cada paquete de app\node_modules de producción y el de icons, más LICENCIAS\LEEME.txt con la lista (paquete, versión, licencia).
   - Revisión de contenido: recorre dist\MiniDeck; falla si hay cualquier archivo fuera de la lista blanca del punto 6 o cualquiera de la lista "nunca entra" (*.local.*, *.bak.json, .env*, logs\, iconos\, test\, tools\, .stryker-tmp\, reports\, ios\, docs\, vitest, typescript, @stryker-mutator).
   - Humo: con runtime\node.exe, import('@jitsi/robotjs') desde app\; y app\src\index.ts --bandeja --solo-local --data-dir <temporal> con un config.local.json de prueba creado por el script (token aleatorio que se tira, port y panelPort libres por encima de 50000): espera panel-url.local.json (máx. 20 s), cierra stdin, exige salida 0, borra la carpeta temporal.
   - Sin --sin-iscc: busca ISCC (variable ISCC, %ProgramFiles%\Inno Setup 7\ISCC.exe, %ProgramFiles(x86)%\Inno Setup 7\ISCC.exe, %LOCALAPPDATA%\Programs\Inno Setup 7\ISCC.exe), exige "Inno Setup 7." en su salida y compila installer\MiniDeck.iss SI EXISTE (lo crea I7; si no existe, termina con "dist listo; falta MiniDeck.iss (I7)"). Imprime la ruta relativa y el SHA256 del instalador.
   - Mensajes sin rutas de usuario (rutas relativas al repo).
3. Pruebas (node --test installer/test/), primero: la revisión de contenido rechaza cada patrón de "nunca entra" y un archivo fuera de la lista (carpetas temporales armadas por la prueba); el verificador de SHA256 rechaza un zip alterado; la búsqueda de ISCC usa variables de entorno falsas. Las pruebas no bajan nada ni corren npm.
4. .github/workflows/instalador.yml: windows-latest; on push y pull_request con paths installer/**, server/**, icons/** y el propio workflow; actions/setup-node con node-version 26.14.0; npm ci en server; node --test installer/test/; node installer/construir.mjs --sin-iscc; un paso que diga si el runner trae ISCC (solo informa). permissions: contents: read. SIN actions/upload-artifact ni ningún paso que publique archivos.
5. installer/README.md: cómo construir y qué hace cada paso.

Qué se puede romper: que entre un archivo local al instalador (por eso lista blanca + revisión); que el humo abra el puerto 47800 o muestre el aviso de firewall (por eso --solo-local y puertos altos); que el CI suba binarios.

Terminado cuando: node installer/construir.mjs --sin-iscc termina bien en el PC dos veces seguidas (la segunda usando la caché, sin descargar); la revisión de contenido pasa; node --test installer/test/ verde; instalador.yml verde en CI; git ls-files sin binarios ni installer/.cache.

REGLAS FIJAS (no se negocian):
- Una sola tarea: esta sesión. No adelantes trabajo de otras sesiones.
- Lee solo lo que nombra este prompt (y lo que haga falta para entenderlo, sin abrir *.local.* ni .env).
- Pruebas primero: escribe las pruebas nuevas, córrelas y míralas FALLAR por una aserción (nunca ejecutando algo real) y haz el commit de pruebas en rojo. Después el código.
- Antes de correr una prueba que pueda lanzar procesos, teclas o red: conecta primero el falso y comprueba que el código lo usa. Una opción que el código aún no lee se ignora en silencio y la prueba ejecuta lo real.
- No debilites pruebas: prohibido borrar, saltar (skip/only/todo), relajar aserciones o subir timeouts de pruebas existentes. Si una prueba existente choca con este plan, PARA y explica.
- PROHIBIDO interactuar con ventanas, apps o procesos que ya estén abiertos en el equipo (incluido el MiniDeck que esté corriendo, OBS y la tarea MiniDeck). Solo procesos que la prueba o el build crean y cierran; nunca matar por nombre.
- Sin UAC ni admin. No toques el firewall, tareas programadas, la clave Run ni los datos reales de %APPDATA%\MiniDeck o de server/*.local.json. La única descarga permitida es el zip de node de nodejs.org, verificado por SHA256.
- vitest (si tocas server/): corre con server como carpeta actual y la letra de unidad en MAYÚSCULA (Set-Location con "C:\", nunca "c:\").
- Al final, una vez: node --test installer/test/ y el build completo con --sin-iscc (y npm test + npm run typecheck si tocaste server/). Todo verde.
- CI: después del push revisa los workflows de la rama (gh run list --branch instalador). Máximo 3 intentos de arreglo por fallo; al tercero, PARA.
- Revisión adversarial antes del commit final: ataca tu código (rutas con espacios y tildes, zip con entradas ../, caché corrupta, build interrumpido a mitad) y deja una prueba por caso encontrado.
- SEGURIDAD: cero tokens, claves, IPs reales, rutas de usuario, nombres de equipo o datos personales en commits. Valores sensibles solo en archivos ignorados; ejemplos con valores ficticios. No leas ni copies archivos *.local.* ni .env. Antes de cada commit: git diff --cached + gitleaks sobre lo staged. Si encuentras algo, NO commitees y avísame.
- PARA y reporta sin seguir si: necesitas UAC, admin o una prueba manual; aparece una decisión que el plan y el ADR no cubren; algo es irreversible (reescribir historial, force push, borrar datos del usuario); tendrías que tocar procesos o ventanas abiertas del usuario.
- Al terminar: commit, git pull --rebase, push a instalador (nunca a main, nunca merge), reporte de 10 a 15 líneas (qué hiciste, pruebas nuevas, commits, CI, NO SÉ) y PARAS.
```

---

### U0: Luis instala Inno Setup 7 (en el PC)

El piloto se detiene aquí y le pide a Luis (PowerShell normal):

```powershell
winget install --id JRSoftware.InnoSetup -e
$iscc = @("$env:ProgramFiles\Inno Setup 7\ISCC.exe", "${env:ProgramFiles(x86)}\Inno Setup 7\ISCC.exe", "$env:LOCALAPPDATA\Programs\Inno Setup 7\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
$iscc
& $iscc /?
```
Qué debe ver: `$iscc` muestra una de las tres rutas, y la salida de `/?` dice `Inno Setup 7` con una versión `7.x.y` (7.1.1 o posterior). Si `$iscc` sale vacío, winget no instaló la 7: no sigas y avísale al piloto. Si winget pidió UAC (instalación para todos, en `Program Files`), también sirve. Luis anota la versión en `docs/avance-instalador.md` y dice "sigue".

---

### I7: instalador Inno

**Modelo:** agente `constructor` (Opus). Firewall, elevación, migración y desinstalación: todo lo que puede desemparejar el iPad o borrar datos.

**PROMPT PARA CLAUDE CODE (I7)**
```
Sesión I7 de docs/plan-instalador.md: installer\MiniDeck.iss y el archivo de Windows Sandbox. Rama: instalador (git checkout instalador && git pull).

Lee: CLAUDE.md; docs/plan-instalador.md (puntos 3, 4, 6 y 7 completos y esta sesión); la "Reconciliación 2026-12" del ADR-001 (decisiones 2, 4, 7, 10 y 11); installer/README.md; installer/construir.mjs; installer/bandeja/MiniDeck.cs (solo los modos --salir, --firewall y --red); server/README.md sección "Modo bandeja (instalador)".

Si ISCC no está (ver cómo lo busca construir.mjs): PARA y pide U0.

Tarea: installer/MiniDeck.iss (Inno Setup 7; #error si la versión es menor que 7.1) que:
- Antes de escribirlo: revisa cada directiva de [Setup] de esta lista contra la ayuda de Inno Setup 7 (https://jrsoftware.org/ishelp/) y usa la forma vigente en la 7; si una no existe o cambió de sentido, PARA y repórtalo.
- [Setup]: AppId fijo (genera un GUID una vez y déjalo en el .iss), AppName MiniDeck, AppVersion leída de server/package.json por construir.mjs (/D), AppVerName explícito ("MiniDeck {#AppVersion}"), DefaultDirName={localappdata}\Programs\MiniDeck, PrivilegesRequired=lowest, sin PrivilegesRequiredOverridesAllowed, DisableDirPage=yes, DisableProgramGroupPage=yes, ArchitecturesAllowed=x64compatible, ArchitecturesInstallIn64BitMode=x64compatible, SetupIconFile y UninstallDisplayIcon con MiniDeck.ico, AppMutex=Local\MiniDeck.Bandeja, CloseApplications=no, OutputDir=Output, OutputBaseFilename=MiniDeck-Setup, Compression=lzma2, SolidCompression=yes.
- [Files]: dist\MiniDeck\* recursivo a {app}. Nada más.
- [Tasks]: desktopicon (marcada), inicio ("Abrir MiniDeck al iniciar sesión", marcada), firewall ("Abrir el puerto para el iPad en redes privadas", marcada).
- [Icons]: {autoprograms}\MiniDeck y, con desktopicon, {autodesktop}\MiniDeck, ambos a {app}\MiniDeck.exe.
- [Registry]: con inicio, HKCU\Software\Microsoft\Windows\CurrentVersion\Run, valor MiniDeck = """{app}\MiniDeck.exe""", uninsdeletevalue.
- [Run]: {app}\MiniDeck.exe, postinstall, nowait, skipifsilent, "Abrir MiniDeck", marcada (en /SILENT y /VERYSILENT no abre MiniDeck).
- [Code]:
  - PrepareToInstall: si {app}\MiniDeck.exe existe, corre "--salir" y espera; si sale con 1, devuelve un mensaje que pide cerrar MiniDeck desde la bandeja.
  - Página de migración (punto 3 del plan): casilla "Ya usaba MiniDeck desde el repo" + carpeta; valida que tenga config.local.json y src\index.ts (sin leerlos). En ssPostInstall, ANTES de cualquier primer arranque, corre {app}\runtime\node.exe "{app}\app\src\index.ts" --data-dir "{userappdata}\MiniDeck" --migrate-from "<carpeta>" oculto y espera. 0 o 3 = sigue; 5 = mensaje del punto 3 con Reintentar/Cancelar; otro = error que dice "No se migró; MiniDeck no se abrió para no crear un emparejamiento nuevo. Mira el log." y desmarca abrir MiniDeck. Con 0 o 3: corre "{app}\app\src\autostart.ts" remove --solo-la-de-minideck con el mismo node y muestra su resultado si no fue 0.
  - Firewall (tarea firewall): "--firewall estado"; si no sale 0, ShellExec('runas', '{app}\MiniDeck.exe', '--firewall instalar', …, ewWaitUntilTerminated). UAC rechazado o error: aviso con el comando para hacerlo después, sigue instalando. Después corre "--red"; si da publica, el aviso del punto 4.
  - Desinstalación: InitializeUninstall corre "--salir". Pregunta de borrar datos (punto 7: No por defecto; en /SILENT y /VERYSILENT, No). En CurUninstallStepChanged(usUninstall): si Sí, corre --borrar-datos con el node de {app} y muestra el resultado; si "--firewall estado" no da 2, ShellExec runas "--firewall quitar" (si lo rechaza: aviso con el comando manual). Nunca DelTree ni [UninstallDelete] sobre {userappdata}.
  - Todo Exec con rutas entre comillas y argumentos fijos; ninguna ruta del usuario se arma en un string de cmd.
- installer/sandbox/crear-wsb.mjs: escribe installer\Output\MiniDeck.wsb (ignorado) con installer\Output como carpeta compartida de solo lectura (ruta absoluta calculada al correrlo), red activada, sin LogonCommand.
- installer/README.md: cómo construir el instalador y cómo armar el Sandbox.
- construir.mjs: pasa /DAppVersion a ISCC.

Pruebas (node --test installer/test/), primero: el .iss no tiene [UninstallDelete] ni DelTree ni {userappdata} fuera de los Exec permitidos; tiene PrivilegesRequired=lowest, AppMutex, AppVerName, uninsdeletevalue y skipifsilent en la entrada "Abrir MiniDeck" de [Run]; ningún "runas" fuera de --firewall; crear-wsb produce XML válido con ReadOnly=true. Después: node installer/construir.mjs completo (con ISCC) y comprueba que installer\Output\MiniDeck-Setup.exe existe.

PROHIBIDO en esta sesión ejecutar el instalador, el desinstalador, MiniDeck.exe sin --autoprueba, o cualquier --firewall que no sea plan/estado: eso es U1 (Sandbox) y U2 (PC). El instalador se ejecuta solo en Windows Sandbox o por Luis.

Qué se puede romper: el emparejamiento (si node arranca antes de migrar, crea un token nuevo: el orden en ssPostInstall es crítico); datos del usuario (desinstalar); una regla de firewall abierta de más; dos MiniDeck al iniciar sesión (tarea del repo + clave Run).

Terminado cuando: node --test installer/test/ verde; MiniDeck-Setup.exe construido en el PC (no ejecutado); git ls-files sin binarios; CI verde. En el reporte: la versión de ISCC y el SHA256 del instalador.

REGLAS FIJAS (no se negocian):
- Una sola tarea: esta sesión. No adelantes trabajo de otras sesiones.
- Lee solo lo que nombra este prompt (y lo que haga falta para entenderlo, sin abrir *.local.* ni .env).
- Pruebas primero: escribe las pruebas nuevas, córrelas y míralas FALLAR por una aserción (nunca ejecutando algo real) y haz el commit de pruebas en rojo. Después el código.
- Antes de correr una prueba que pueda lanzar procesos, teclas o red: conecta primero el falso y comprueba que el código lo usa. Una opción que el código aún no lee se ignora en silencio y la prueba ejecuta lo real.
- No debilites pruebas: prohibido borrar, saltar (skip/only/todo), relajar aserciones o subir timeouts de pruebas existentes. Si una prueba existente choca con este plan, PARA y explica.
- PROHIBIDO interactuar con ventanas, apps o procesos que ya estén abiertos en el equipo (incluido el MiniDeck que esté corriendo, OBS y la tarea MiniDeck). Solo procesos que la prueba o el build crean y cierran; nunca matar por nombre.
- Sin UAC ni admin. No toques el firewall, tareas programadas, la clave Run ni los datos reales de %APPDATA%\MiniDeck o de server/*.local.json.
- vitest (si tocas server/): corre con server como carpeta actual y la letra de unidad en MAYÚSCULA (Set-Location con "C:\", nunca "c:\").
- Al final, una vez: node --test installer/test/ y el build completo (y npm test + npm run typecheck si tocaste server/). Todo verde.
- CI: después del push revisa los workflows de la rama (gh run list --branch instalador). Máximo 3 intentos de arreglo por fallo; al tercero, PARA.
- Revisión adversarial antes del commit final: ataca el .iss (orden de pasos en instalar, actualizar y desinstalar; UAC rechazado; migración que falla; carpeta con espacios, tildes o apóstrofo) y deja una prueba por caso encontrado.
- SEGURIDAD: cero tokens, claves, IPs reales, rutas de usuario, nombres de equipo o datos personales en commits. Valores sensibles solo en archivos ignorados; ejemplos con valores ficticios. No leas ni copies archivos *.local.* ni .env. Antes de cada commit: git diff --cached + gitleaks sobre lo staged. Si encuentras algo, NO commitees y avísame.
- PARA y reporta sin seguir si: necesitas UAC, admin o una prueba manual; aparece una decisión que el plan y el ADR no cubren; algo es irreversible (reescribir historial, force push, borrar datos del usuario); tendrías que tocar procesos o ventanas abiertas del usuario.
- Al terminar: commit, git pull --rebase, push a instalador (nunca a main, nunca merge), reporte de 10 a 15 líneas (qué hiciste, pruebas nuevas, commits, CI, NO SÉ) y PARAS.
```

---

### I7b: prueba de instalación en CI

**Modelo:** agente `constructor` (Opus). Instala, actualiza y desinstala de verdad (firewall, clave Run, datos): solo en el runner de CI; un error en el script o una guarda floja lo correría en el PC de Luis.

**PROMPT PARA CLAUDE CODE (I7b)**
```
Sesión I7b de docs/plan-instalador.md: prueba de instalación en CI (instalar, actualizar y desinstalar MiniDeck-Setup.exe en windows-latest). Rama: instalador (git checkout instalador && git pull).

Lee: CLAUDE.md; docs/plan-instalador.md (puntos 4, 6 y 7 completos, I7 y esta sesión); installer/README.md; installer/construir.mjs; installer/versiones.mjs; installer/MiniDeck.iss; .github/workflows/instalador.yml; server/src/data-files.ts y server/src/config.ts (solo para saber el formato de config.local.json y buttons.local.json); server/src/icon-store.ts (nombre de las imágenes de iconos\).

Tarea:
1. installer/versiones.mjs: INNO_VERSION con la versión exacta de Inno Setup 7 que instala el CI (7.1.1 o posterior) y, si se baja el instalador oficial, su SHA256 constante. Si no puedes fijar la versión exacta (winget/choco con --version exacta, o el instalador oficial de jrsoftware.org verificado por SHA256 constante): PARA y repórtalo; no instales "la última".
2. Job nuevo "instalar" en .github/workflows/instalador.yml: runs-on windows-latest; permissions: contents: read; SIN actions/upload-artifact ni ningún paso que publique archivos. Pasos: checkout; actions/setup-node con node-version 26.14.0; instala Inno Setup 7 con la versión fija del punto 1 y comprueba que ISCC /? dice esa versión exacta (si no, el job falla); node installer/construir.mjs (completo, con ISCC); pwsh -File installer/ci/prueba-instalacion.ps1.
3. installer/ci/prueba-instalacion.ps1:
   - Guarda al inicio: si $env:GITHUB_ACTIONS no es "true" o $env:RUNNER_OS no es "Windows", sale con 1 sin tocar nada ("solo corre en el runner de CI"). Nada que tenga que ver con el PC de Luis.
   - (a) Crea %APPDATA%\MiniDeck con datos FICTICIOS: config.local.json con un token aleatorio generado en el job (RandomNumberGenerator, nunca impreso; si lo pasas por el entorno, ::add-mask:: antes), buttons.local.json mínimo válido e iconos\<sha256>.png con un PNG válido cuyo nombre sea su sha256. Anota el SHA256 de los tres archivos. Crea la regla de firewall vieja: netsh advfirewall firewall add rule name="MiniDeck" dir=in action=allow protocol=TCP localport=47800.
   - (b) Instala: installer\Output\MiniDeck-Setup.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /TASKS="desktopicon,inicio,firewall" /LOG="<carpeta temporal>\instalar.log"; espera a que termine y exige salida 0.
   - (c) Comprueba: los archivos del programa en %LOCALAPPDATA%\Programs\MiniDeck (MiniDeck.exe, MiniDeck.ico, runtime\node.exe, app\src\index.ts, unins000.exe); el valor "MiniDeck" de HKCU\Software\Microsoft\Windows\CurrentVersion\Run = la ruta entre comillas de MiniDeck.exe; el acceso MiniDeck.lnk en el menú Inicio del usuario; las dos reglas exactas del punto 4 con netsh advfirewall firewall show rule name=<regla> verbose: "MiniDeck iPad" (perfil Private solo, TCP, LocalPort 47800, RemoteIP LocalSubnet, Program = el node.exe instalado, Action Allow, entrada) y "MiniDeck bloqueo red publica" (perfiles Domain y Public, Program = el node.exe instalado, Action Block, entrada); que la regla "MiniDeck" vieja ya no existe; que los SHA256 de los tres archivos de datos no cambiaron.
   - (d) Reinstala (actualizar) con los mismos argumentos y repite (c).
   - (e) Desinstala con "%LOCALAPPDATA%\Programs\MiniDeck\unins000.exe" /VERYSILENT /SUPPRESSMSGBOXES y espera a que termine (el desinstalador se relanza desde una copia temporal: espera hasta 60 s a que la carpeta desaparezca). Comprueba: carpeta del programa borrada; el valor "MiniDeck" ya no está en Run; las dos reglas ya no existen; los datos siguen intactos (mismos SHA256).
   - (f) Imprime una línea "PASA <chequeo>" o "FALLA <chequeo>: <motivo>" por cada chequeo; al final, si hubo alguna FALLA, sale con 1 (job rojo). Si falla a mitad, igual intenta desinstalar al final. El token ficticio nunca se imprime (ni en errores ni en el log de Inno que vuelques).
   - No arranca la bandeja ni node (eso es de U2); no abre el puerto ni hace pedidos de red.
4. installer/README.md: qué prueba el job "instalar" y que el script solo corre en CI.

Pruebas (node --test installer/test/), primero, commit "I7b: pruebas en rojo (…)": el workflow tiene el job "instalar" en windows-latest, permissions contents: read, ningún upload-artifact ni paso que publique, y la versión de Inno fijada igual a INNO_VERSION; prueba-instalacion.ps1 tiene la guarda de GITHUB_ACTIONS/RUNNER_OS al inicio (antes de cualquier netsh, New-Item o instalador) y los argumentos /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /TASKS="desktopicon,inicio,firewall" /LOG; la guarda es la primera instrucción ejecutable del script (lectura estática: nada de netsh, New-Item, Set-Content, Start-Process ni rutas de APPDATA antes de ella); el script nunca hace Write-Output/Write-Host de la variable del token. Estas pruebas son de lectura del texto: NUNCA ejecutan prueba-instalacion.ps1 en el PC (si la guarda tuviera un error, instalaría de verdad).

PROHIBIDO en esta sesión ejecutar en el PC el instalador, el desinstalador, prueba-instalacion.ps1 con GITHUB_ACTIONS=true, MiniDeck.exe sin --autoprueba o cualquier --firewall que no sea plan/estado. La instalación real corre solo en el runner de CI. Para ver el job, push y gh run list/view.

Qué se puede romper: que el script corra en el PC de Luis (por eso la guarda); que el token ficticio salga en el log del CI; que el CI suba el instalador; que "datos intactos" se compruebe mal (comparar hashes, no fechas); que el job pase en verde con un chequeo que no corrió (cada chequeo imprime PASA o FALLA).

Terminado cuando: node --test installer/test/ verde; el job "instalar" verde en CI con todas las líneas PASA (cópialas al reporte, sin el token); el resto de workflows verdes; git ls-files sin binarios.

REGLAS FIJAS (no se negocian):
- Una sola tarea: esta sesión. No adelantes trabajo de otras sesiones.
- Lee solo lo que nombra este prompt (y lo que haga falta para entenderlo, sin abrir *.local.* ni .env).
- Pruebas primero: escribe las pruebas nuevas, córrelas y míralas FALLAR por una aserción (nunca ejecutando algo real) y haz el commit de pruebas en rojo. Después el código.
- Antes de correr una prueba que pueda lanzar procesos, teclas o red: conecta primero el falso y comprueba que el código lo usa. Una opción que el código aún no lee se ignora en silencio y la prueba ejecuta lo real.
- No debilites pruebas: prohibido borrar, saltar (skip/only/todo), relajar aserciones o subir timeouts de pruebas existentes. Si una prueba existente choca con este plan, PARA y explica.
- PROHIBIDO interactuar con ventanas, apps o procesos que ya estén abiertos en el equipo (incluido el MiniDeck que esté corriendo, OBS y la tarea MiniDeck). Solo procesos que la prueba o el build crean y cierran; nunca matar por nombre.
- Sin UAC ni admin. No toques el firewall, tareas programadas, la clave Run ni los datos reales de %APPDATA%\MiniDeck o de server/*.local.json.
- vitest (si tocas server/): corre con server como carpeta actual y la letra de unidad en MAYÚSCULA (Set-Location con "C:\", nunca "c:\").
- Al final, una vez: node --test installer/test/ y el build completo (y npm test + npm run typecheck si tocaste server/). Todo verde.
- CI: después del push revisa los workflows de la rama (gh run list --branch instalador). Máximo 3 intentos de arreglo por fallo; al tercero, PARA.
- Revisión adversarial antes del commit final: ataca el script (guarda saltada, chequeo que no corre y no imprime FALLA, desinstalador que tarda, regla con nombre parecido, token en la salida) y deja una prueba por caso encontrado.
- SEGURIDAD: cero tokens, claves, IPs reales, rutas de usuario, nombres de equipo o datos personales en commits. Valores sensibles solo en archivos ignorados; ejemplos con valores ficticios. No leas ni copies archivos *.local.* ni .env. Antes de cada commit: git diff --cached + gitleaks sobre lo staged. Si encuentras algo, NO commitees y avísame.
- PARA y reporta sin seguir si: necesitas UAC, admin o una prueba manual; aparece una decisión que el plan y el ADR no cubren; algo es irreversible (reescribir historial, force push, borrar datos del usuario); tendrías que tocar procesos o ventanas abiertas del usuario.
- Al terminar: commit, git pull --rebase, push a instalador (nunca a main, nunca merge), reporte de 10 a 15 líneas (qué hiciste, pruebas nuevas, commits, CI, NO SÉ) y PARAS.
```

---

### U1: prueba en Windows Sandbox (Luis, en el PC) — OPCIONAL (no bloquea)

**Opcional desde 2026-12-08:** la instalación, actualización y desinstalación las prueba el CI (I7b), y los pasos 3 a 9 (bandeja, aviso de firewall, menú) se hacen en U2. El piloto **no se detiene** en U1: deja la fila en `OPCIONAL (no bloquea)` y sigue con I8. Si Luis la quiere correr, va después de V-I LISTO con esta lista.

**Una sola vez, si Sandbox no está activado** (PowerShell como administrador, pide UAC y reinicio):
```powershell
Enable-WindowsOptionalFeature -Online -FeatureName Containers-DisposableClientVM -All
```
**Preparar** (PowerShell normal, en la raíz del repo, rama `instalador`):
```powershell
node installer\construir.mjs
node installer\sandbox\crear-wsb.mjs
Start-Process installer\Output\MiniDeck.wsb
```
**Dentro del Sandbox:**

| Paso | Hacer | Debe ver |
|---|---|---|
| 1 | Doble clic en `C:\Users\WDAGUtilityAccount\Desktop\Output\MiniDeck-Setup.exe` (la carpeta compartida) | Asistente en español; SmartScreen puede avisar (el exe viene de una carpeta compartida): "Más información → Ejecutar de todas formas" |
| 2 | Sin migración; dejar las tres casillas marcadas; Instalar | Un UAC con el nombre MiniDeck (firewall); aceptarlo. Aviso "Tu red está como Pública" (el Sandbox suele estar en Pública) |
| 3 | Terminar con "Abrir MiniDeck" | Ícono de MiniDeck en la bandeja, **ninguna ventana de consola** |
| 4 | **¿Apareció el aviso de Windows "¿Permitir acceso?" para node?** | Anotar sí o no (es el NO SÉ del firewall) |
| 5 | Menú → Abrir panel | El navegador abre `http://127.0.0.1:47801/…/` con el panel |
| 6 | Menú → Emparejar iPad | El panel con el código de 6 dígitos |
| 7 | Volver a abrir MiniDeck desde Inicio | No aparece otra bandeja; se abre el panel |
| 8 | Menú → Ver log | Bloc de notas con el log, tildes bien, sin token ni URL completa (busca `[oculto]`) |
| 9 | Menú → Detener, luego Iniciar; Reiniciar | Tooltip cambia a detenido / funcionando |
| 10 | PowerShell: `netsh advfirewall firewall show rule name="MiniDeck iPad" verbose` | `Profiles: Private`, `LocalPort: 47800`, `RemoteIP: LocalSubnet`, `Program: …\Programs\MiniDeck\runtime\node.exe`, `Action: Allow` |
| 11 | `netsh advfirewall firewall show rule name="MiniDeck bloqueo red publica" verbose` | `Profiles: Domain,Public`, `Action: Block` |
| 12 | `(Get-FileHash "$env:APPDATA\MiniDeck\config.local.json").Hash` | Anotar el hash |
| 13 | Volver a correr el instalador (actualizar) | **Sin UAC**; la bandeja se cierra y vuelve a abrir |
| 14 | Inicio → MiniDeck → Desinstalar; a "¿Borrar también tu configuración…?" responder **No**; aceptar el UAC del firewall | Termina sin errores |
| 15 | `Test-Path "$env:LOCALAPPDATA\Programs\MiniDeck"`; `Get-ItemProperty HKCU:\Software\Microsoft\Windows\CurrentVersion\Run`; `netsh advfirewall firewall show rule name="MiniDeck iPad"` | `False`; sin valor MiniDeck; "No rules match" |
| 16 | Instalar de nuevo y repetir el paso 12 | **El mismo hash** que en el 12 |
| 17 | Desinstalar respondiendo **Sí** a borrar datos | `Test-Path "$env:APPDATA\MiniDeck"` da `False` |

Si la corrió, Luis pega en `docs/avance-instalador.md` (fila U1): qué pasos fallaron y la respuesta del paso 4. Cerrar el Sandbox lo borra todo.

---

### I8: documentación y cierre

**Modelo:** agente `constructor` (Opus; Sonnet alcanzaría para solo docs). En contra: más tokens de los necesarios.

**PROMPT PARA CLAUDE CODE (I8)**
```
Sesión I8 de docs/plan-instalador.md: documentación del instalador y cierre del ADR. Rama: instalador (git checkout instalador && git pull).

Lee: CLAUDE.md; docs/plan-instalador.md; docs/avance-instalador.md (solo la fila U1: resultado del Sandbox, si se corrió; U1 es opcional); docs/adr/001-empaquetado-windows.md; README.md; server/README.md; installer/README.md.

Tarea:
1. README.md raíz: sección "Instalar en Windows" corta (construir, instalar, migrar desde el repo, red Privada, desinstalar y qué se conserva) que enlaza a installer/README.md.
2. installer/README.md: instalación paso a paso; ffmpeg (no se incluye: winget install Gyan.FFmpeg o screen.ffmpegPath); red Pública (por qué el iPad no conecta y cómo marcarla Privada); SmartScreen (construido en el mismo PC no aparece; desde otra carpeta o descarga, "Más información → Ejecutar"); dónde están los logs; qué hace el firewall (las dos reglas, el comando para quitarlas a mano); licencias de terceros (carpeta LICENCIAS); desinstalar.
3. server/README.md: en "Arrancar con Windows, sin ventana" una línea: con el instalador no hace falta; el instalador retira esta tarea al migrar.
4. ADR-001: en "NO SÉ" de la reconciliación, escribe lo que respondió U1 (paso 4 y lo que haya fallado). Si U1 no se corrió, escribe que esos NO SÉ se responden en U2 y que instalar/actualizar/desinstalar quedó probado por el job "instalar" del CI (I7b). Si U1 dejó un fallo sin arreglar, NO lo arregles aquí: PARA y repórtalo.
5. Estado del ADR: "aceptado; I1–I7 construidas; falta U2".

Sin código y sin pruebas nuevas (es solo documentación). Revisa a mano que cada enlace relativo nuevo apunte a algo que existe.

Terminado cuando: los enlaces relativos nuevos apuntan a archivos que existen (compruébalo con Test-Path); ningún texto con rutas de usuario, IPs reales ni nombres de equipo; CI verde.

REGLAS FIJAS (no se negocian):
- Una sola tarea: esta sesión. No adelantes trabajo de otras sesiones.
- Lee solo lo que nombra este prompt (sin abrir *.local.* ni .env).
- PROHIBIDO interactuar con ventanas, apps o procesos que ya estén abiertos en el equipo.
- Sin UAC ni admin.
- CI: después del push revisa los workflows de la rama (gh run list --branch instalador). Máximo 3 intentos de arreglo por fallo; al tercero, PARA.
- SEGURIDAD: cero tokens, claves, IPs reales, rutas de usuario, nombres de equipo o datos personales en commits. Valores sensibles solo en archivos ignorados; ejemplos con valores ficticios. No leas ni copies archivos *.local.* ni .env. Antes de cada commit: git diff --cached + gitleaks sobre lo staged. Si encuentras algo, NO commitees y avísame.
- PARA y reporta sin seguir si: necesitas UAC, admin o una prueba manual; aparece una decisión que el plan y el ADR no cubren; algo es irreversible (reescribir historial, force push, borrar datos del usuario); tendrías que tocar procesos o ventanas abiertas del usuario.
- Al terminar: commit, git pull --rebase, push a instalador (nunca a main, nunca merge), reporte de 10 a 15 líneas y PARAS.
```

---

### U2: instalar en el PC real (Luis)

Último paso; el piloto termina aquí. Con el iPad a mano y OBS instalado.

| Paso | Comando o acción | Debe ver |
|---|---|---|
| 1 | En `server` del repo: `npm run autostart:stop` | `MiniDeck detenido.` (o "no está corriendo") |
| 2 | `(Get-FileHash .\config.local.json).Hash` | Anotar el hash (no abrir el archivo) |
| 3 | En la raíz del repo: `node installer\construir.mjs` | Termina con la ruta del instalador y su SHA256 |
| 3b | Antes de instalar (decisión de Luis tras I7b): instalar a mano con la casilla DESMARCADA en una prueba no aplica: tú la marcas; pero comprueba que Siguiente funciona en la página de la casilla | En el paso 4, "Siguiente" avanza desde la página de la casilla (marcada o no) y, con la casilla marcada, aparece la página de la carpeta |
| 4 | Ejecutar `installer\Output\MiniDeck-Setup.exe`; marcar "Ya usaba MiniDeck desde el repo" y elegir la carpeta `server` del repo; dejar las casillas marcadas | Sin SmartScreen (construido en el mismo PC). Un UAC del firewall: aceptarlo. Aviso "Tu red está como Pública" |
| 5 | `(Get-FileHash "$env:APPDATA\MiniDeck\config.local.json").Hash` | **El mismo hash** del paso 2 |
| 6 | `Get-ScheduledTask -TaskName MiniDeck` | Error "No MSFT_ScheduledTask objects found" (la tarea del repo se retiró) |
| 7 | Configuración → Red e Internet → la red de la casa → Tipo de perfil de red → **Privada**; después `Get-NetConnectionProfile \| Select Name, NetworkCategory` | `Private` |
| 8 | Mirar la bandeja (el instalador del paso 4 terminó con "Abrir MiniDeck" marcada) | Ícono de MiniDeck en la bandeja, **ninguna ventana de consola** |
| 9 | **¿Apareció el aviso de Windows "¿Permitir acceso?" para node desde el paso 4?** | Anotar **sí** o **no** (es el NO SÉ del firewall) |
| 10 | Menú → Abrir panel | El navegador abre `http://127.0.0.1:47801/…/` con el panel |
| 11 | Menú → Emparejar iPad (sin usar el código) | El panel con el código de 6 dígitos |
| 12 | Volver a abrir MiniDeck desde Inicio | No aparece otra bandeja; se abre el panel |
| 12b | Con la bandeja abierta, vuelve a ejecutar `installer\Output\MiniDeck-Setup.exe` (actualizar) | **NO debe pedir UAC**; la bandeja se cierra sola y vuelve a abrirse al terminar (era el paso 13 de U1) |
| 13 | Menú → Ver log | Bloc de notas con el log, tildes bien, sin token ni URL completa (busca `[oculto]`) |
| 14 | Menú → Detener, luego Iniciar; después Reiniciar | Tooltip cambia a detenido / funcionando |
| 15 | Abrir la app en el iPad | Conecta **sin emparejar**; botones con sus imágenes; botones de OBS funcionan |
| 16 | Menú de la bandeja → Reiniciar | El iPad se reconecta solo |
| 17 | Abrir OBS desde un botón del iPad; bandeja → Salir | **OBS sigue abierto** (NO SÉ del breakaway) |
| 18 | Abrir MiniDeck desde Inicio; en el iPad activar el espejo; en el Administrador de tareas, finalizar el `node.exe` que cuelga de MiniDeck | `ffmpeg.exe` desaparece en menos de 5 s; la bandeja relanza node; el iPad vuelve a conectar |
| 19 | Cerrar sesión de Windows y volver a entrar | Aparece la bandeja, **sin ventana de consola**; el iPad conecta |
| 20 | Borrar el `MiniDeck.bat` que usabas | — |

Los pasos 8 a 14 son los pasos 3 a 9 de U1 (que pasó a ser opcional). Luis anota en `docs/avance-instalador.md` (fila U2) qué pasos fallaron y la respuesta del paso 9. Con todo bien, Luis hace el merge de `instalador` a `main`.

---

## 9. Verificadores

Van en sesión NUEVA del agente `verificador` (Opus, solo lectura). No leen reportes del constructor, ni `docs/avance-instalador.md`, ni mensajes de commit como prueba de nada. Si sale NO LISTO, el piloto lanza una vuelta de arreglo (prompt de abajo) y otro verificador nuevo.

### V-S: verificador del servidor

Va después de I3. Rango: desde `8eb7bf6` (incluido) hasta el último commit de I3. Incluye S3 (cierre), B1 (íconos reales), B2 (métricas), S (arranque simple) e I1–I3. Los verificadores A y B del ADR original no dejaron rastro en el historial: este cubre ese hueco.

**PROMPT FIJO (V-S)** (el piloto reemplaza `<FIN>` por el hash del último commit de I3)
```
Eres verificador. NO leas reportes de otras sesiones ni confíes en ellos: ni docs/avance-instalador.md, ni mensajes de commit, ni comentarios que digan "probado". Solo lectura: no escribas en el repo, no hagas commits ni push, no toques sistemas externos, ni archivos *.local.*, .env o %APPDATA%\MiniDeck. Prohibido interactuar con ventanas, apps o procesos ya abiertos en el equipo; nunca matar por nombre.

Trabaja en un worktree aparte: git fetch && git worktree add ../minideck-verif-s <FIN> (al final: git worktree remove ../minideck-verif-s --force). Ahí sí puedes instalar dependencias (npm ci) y revertir archivos para el paso 3.

Rango: 8eb7bf6^..<FIN>, solo server/, icons/ y .github/. Spec: docs/plan-instalador.md (puntos 1 a 4 y 7, sesiones I1–I3), la "Reconciliación 2026-12" y la parte "Migración" de docs/adr/001-empaquetado-windows.md, server/README.md y CLAUDE.md.

1. Lee la spec y haz una lista numerada de lo que promete (cada regla e invariante). Como mínimo: el token del iPad nunca cambia al migrar y nunca sale por el panel, el log ni la consola en modo bandeja/autostart; la URL del panel nunca va al log; las guardias del panel (token, Host, Origin, Sec-Fetch-Site, 127.0.0.1) siguen en todas las rutas nuevas (B1, /api/apagar); la descarga de íconos web bloquea IPs privadas/loopback después del DNS y en cada redirección; net-guard bloquea las IPv4 mapeadas en IPv6 (::ffff:127.0.0.1, ::ffff:10.x, ::ffff:192.168.x) igual que las privadas; el favicon tiene tope de 1 MB en la página y en la imagen, 5 s y 3 redirecciones; un .url que apunta a una unidad mapeada o de red no cuelga la extracción; statfs en unidades de red no cuelga las métricas (tiene plazo); nvidia-smi y el PowerShell de red corren solo con suscriptores y mueren al irse el último; ningún proceso se mata por nombre; detener solo mata un PID confirmado como node.exe y usa taskkill solo sobre ese PID confirmado; el XML de la tarea programada y el lanzador C# no ejecutan nada fuera de su ruta fija; la migración copia iconos/ verificando el hash, config al último, código 5 con el origen corriendo; --borrar-datos nunca borra lo ajeno ni sigue enlaces; remove --solo-la-de-minideck no borra una tarea ajena; --bandeja: cierre por stdin una sola vez, salida 4 si ya corre, sin "npm run" ni token en sus mensajes; --solo-local escucha solo en 127.0.0.1.
2. Para cada promesa, busca en el código dónde se cumple y la prueba que la cubre. Marca las que no tengan código o prueba.
3. Pruebas: en el worktree, por cada sesión del rango que trajo código (B1, B2, S, I1, I2, I3), revierte SOLO el código de producción de esa sesión a su commit anterior (deja las pruebas) y corre sus pruebas nuevas. Deben FALLAR. Las que pasan sin el código no prueban nada: lístalas. ANTES de correr con código revertido, confirma que los guardias de test/setup (proceso-real, teclado-real, red-real, puerto-real) siguen cargados en vitest.config.ts: sin ellos no corras nada. vitest con la letra de unidad en MAYÚSCULA (Set-Location con "C:\").
4. Corre en el worktree, con todo restaurado: npm test, npm run typecheck y npm run test:ataque. Anota fallos.
5. Busca un caso que rompa una regla y que nadie haya probado (por ejemplo: stdin cerrado mientras se escribe panel-url; imagen con nombre en mayúsculas en Windows; junction en iconos/; tarea con Command en mayúsculas distintas; URL de panel con puerto 0). Escribe cuál es y cómo se reproduciría, sin arreglarlo.
6. Veredicto en 10 líneas: LISTO o NO LISTO, con lo que falla primero (promesa, archivo:línea, prueba que falta).
```

### V-I: verificador del instalador

Va después de I7b. Rango: desde el primer commit de I4 hasta el último de I7b.

**PROMPT FIJO (V-I)** (el piloto reemplaza `<INICIO>` y `<FIN>`)
```
Eres verificador. NO leas reportes de otras sesiones ni confíes en ellos: ni docs/avance-instalador.md, ni mensajes de commit, ni comentarios que digan "probado". Solo lectura: no escribas en el repo, no hagas commits ni push, no toques sistemas externos, ni archivos *.local.*, .env o %APPDATA%\MiniDeck. Prohibido interactuar con ventanas, apps o procesos ya abiertos en el equipo; nunca matar por nombre. PROHIBIDO ejecutar MiniDeck-Setup.exe, el desinstalador, MiniDeck.exe sin --autoprueba, o --firewall instalar/quitar: no pidas ni aceptes UAC.

Trabaja en un worktree aparte: git fetch && git worktree add ../minideck-verif-i <FIN> (al final: git worktree remove ../minideck-verif-i --force). Ahí sí puedes correr npm ci, el build y revertir archivos para el paso 3.

Rango: <INICIO>^..<FIN>: installer/, .github/workflows/instalador.yml, .github/workflows/binarios.yml, .gitignore (y, solo para C9, server/tools/arranque/MiniDeckOculto.cs). Spec: docs/plan-instalador.md (puntos 2 a 7, sesiones I4–I7b), la "Reconciliación 2026-12" de docs/adr/001-empaquetado-windows.md y CLAUDE.md.

1. Lee la spec y haz una lista numerada de lo que promete. Como mínimo: ninguna ruta de instalación pide admin salvo el firewall (1 UAC al instalar, 0 al actualizar, 1 al desinstalar); las reglas son exactamente las del punto 4 (privado + localsubnet + programa + 47800; bloqueo en público y dominio) y la vieja "MiniDeck" se borra; --firewall corre solo elevado, solo netsh de System32 y solo con el node de su propia carpeta; la migración corre antes de cualquier primer arranque y un error impide abrir MiniDeck; la tarea del repo solo se retira si es la de MiniDeck; desinstalar conserva %APPDATA%\MiniDeck salvo que se responda Sí, y nunca con DelTree; --salir antes de actualizar y desinstalar; la bandeja solo abre URLs del panel validadas; node vive en un Job con KILL_ON_JOB_CLOSE + SILENT_BREAKAWAY_OK; relanzar sigue la política 3 en 10 min; códigos 0/4; dist\ solo con la lista blanca; node fijado por SHA256 constante (el build no baja SHASUMS); npm ci --ignore-scripts; .ico reproducible y no versionado; el CI no sube artefactos; el job "instalar" (I7b) usa Inno Setup 7 de versión fija, comprueba instalar/actualizar/desinstalar (reglas, Run, regla vieja borrada, datos intactos por hash), imprime PASA/FALLA por chequeo y sale en rojo con cualquier FALLA; prueba-instalacion.ps1 no corre fuera del runner de CI y nunca imprime el token ficticio; C9 (corregido): en MiniDeck.cs el FileName de cada ProcessStartInfo/Process.Start sale solo de rutas fijas calculadas desde la carpeta del exe y ningún valor de args[] ni de variables de entorno llega a FileName ni a Arguments salvo los flags permitidos y documentados; en server/tools/arranque/MiniDeckOculto.cs (recibe sus rutas de la tarea programada por argumentos, y eso es correcto: la superficie es el XML de la tarea, ya verificado en V-S; su código no se cambia) con 3 o más argumentos no se ejecuta args[2] ni se agrega a Arguments, FileName = args[0] y Arguments = args[1] entre comillas, nada más, y UseShellExecute=false; pruebas estáticas lo fijan (fallan con una mutación que ejecute args[2] o le pase args[2..] a node); KILL_ON_JOB_CLOSE: matar la bandeja por su PID mata al node hijo en menos de 5 s (prueba que falla sin la bandera); C11: MiniDeck.iss no tiene AppMutex y el único cierre antes de actualizar o desinstalar es --salir (PrepareToInstall e InitializeUninstall), con mensaje y aborto limpio si sale con 1.
2. Para cada promesa, busca dónde se cumple (archivo:línea) y la prueba que la cubre. Marca las que no tengan código o prueba.
3. Pruebas: en el worktree, por cada sesión (I4, I5, I6, I7, I7b), revierte SOLO su código de producción al commit anterior (deja las pruebas) y corre node --test installer/test/. Las pruebas nuevas de esa sesión deben FALLAR; lista las que pasan sin el código.
4. Con todo restaurado: node --test installer/test/ dos veces seguidas (después de cada corrida, confirma con Get-Process -Id <pid> sobre los PID que la prueba anotó que no quedó nada vivo); node installer/construir.mjs --sin-iscc; recorre dist\MiniDeck tú mismo y compáralo con la lista blanca del punto 6; comprueba el SHA256 del zip de node en la caché contra la constante; git ls-files | findstr /i "\.exe \.ico \.zip \.dll \.node local .env" no debe listar nada.
5. Busca un caso que rompa una regla y que nadie haya probado (por ejemplo: carpeta de usuario con apóstrofo o tildes en el .iss; panel-url con un salto de línea; node que sale con 4 en bucle; UAC rechazado a mitad de la desinstalación; --salir mientras la bandeja está relanzando node). Escribe cuál es y cómo se reproduciría, sin arreglarlo.
6. Veredicto en 10 líneas: LISTO o NO LISTO, con lo que falla primero (promesa, archivo:línea, prueba que falta).
```

### Vuelta de arreglo (tras un NO LISTO)

**PROMPT PARA CLAUDE CODE (arreglo)** (el piloto pega el veredicto del verificador, no el reporte del constructor)
```
Vuelta de arreglo de <V-S | V-I> en docs/plan-instalador.md. Rama: instalador (git checkout instalador && git pull).

Veredicto del verificador (lo único que sabes de la revisión):
<VEREDICTO>

Lee: CLAUDE.md; docs/plan-instalador.md (las sesiones que nombra el veredicto); los archivos que nombra el veredicto.

Tarea: por cada falla del veredicto, primero una prueba que la reproduzca y falle por aserción (commit "<V>: pruebas en rojo (…)"), después el arreglo mínimo. Las pruebas que el veredicto dice que "pasan sin el código": hazlas fallar sin el código (que comprueben el comportamiento, no que algo exista). No toques lo que el veredicto no menciona. Si una falla pide una decisión que el plan y el ADR no cubren, PARA.

Terminado cuando: cada punto del veredicto tiene su prueba en rojo y luego en verde; suite completa verde (npm test + typecheck si tocaste server/, test:ataque si tocaste src/server.ts; node --test installer/test/ si tocaste installer/); CI verde.

REGLAS FIJAS (no se negocian):
- Una sola tarea: esta vuelta. No adelantes trabajo de otras sesiones.
- Pruebas primero, vistas fallar por aserción (nunca ejecutando algo real). Antes de correr una prueba que pueda lanzar procesos, teclas o red, conecta el falso y comprueba que el código lo usa.
- No debilites pruebas: prohibido borrar, saltar, relajar aserciones o subir timeouts de pruebas existentes.
- PROHIBIDO interactuar con ventanas, apps o procesos que ya estén abiertos en el equipo. Solo procesos que la prueba crea y cierra; nunca matar por nombre.
- Sin UAC ni admin. No toques el firewall, tareas programadas, la clave Run ni los datos reales de %APPDATA%\MiniDeck o de server/*.local.json.
- vitest: server como carpeta actual y la letra de unidad en MAYÚSCULA (Set-Location con "C:\").
- CI: máximo 3 intentos de arreglo por fallo; al tercero, PARA.
- SEGURIDAD: cero tokens, claves, IPs reales, rutas de usuario, nombres de equipo o datos personales en commits. Valores sensibles solo en archivos ignorados; ejemplos con valores ficticios. No leas ni copies archivos *.local.* ni .env. Antes de cada commit: git diff --cached + gitleaks sobre lo staged. Si encuentras algo, NO commitees y avísame.
- PARA y reporta sin seguir si: necesitas UAC, admin o una prueba manual; aparece una decisión que el plan y el ADR no cubren; algo es irreversible; tendrías que tocar procesos o ventanas abiertas del usuario.
- Al terminar: commit, git pull --rebase, push a instalador (nunca a main, nunca merge), reporte de 10 a 15 líneas y PARAS.
```

---

## 10. Piloto automático

Agentes: `.claude/agents/constructor.md` (Opus, construye una sesión) y `.claude/agents/verificador.md` (Opus, solo lectura). El estado vive en `docs/avance-instalador.md`: si la sesión se corta, el piloto retoma desde la primera fila que no esté `LISTO`.

### Cómo se arranca

Luis abre Claude Code en la raíz del repo (sesión principal, Opus) y pega:

**PROMPT PARA CLAUDE CODE (piloto)**
```
Piloto automático del instalador. Lee docs/plan-instalador.md (punto 10 completo) y docs/avance-instalador.md. No construyas ni verifiques tú: solo orquestas.

Bucle:
1. git checkout instalador && git pull (si no existe la rama, la crea el constructor de I1). Toma la primera fila de docs/avance-instalador.md que no esté LISTO.
2. Si es una sesión I1–I8 (incluida I7b): lanza el agente "constructor" con el PROMPT PARA CLAUDE CODE de esa sesión copiado tal cual del plan. Al volver: comprueba la CI tú mismo (paso 2b) y después marca la fila EN REVISIÓN (si la sigue un verificador) o LISTO, con el hash del último commit de esa sesión (git log -1 --format=%h).
2b. CI, antes de marcar EN REVISIÓN o LISTO (nunca confíes en que el reporte diga "CI verde"): git fetch y comprueba que el último commit de la sesión está en origin/instalador (git branch -r --contains <hash>); después gh run list --branch instalador --commit <hash> y exige que TODOS los workflows de ese commit terminen en success. Si aún corren, revisa cada 60 s hasta 20 min. Si alguno falla, el commit no está en origin o no aparece ningún workflow en 20 min: fila DETENIDO con motivo "CI".
3. Si es V-S o V-I: lanza el agente "verificador" (agente NUEVO, nunca uno reanudado) con su PROMPT FIJO, reemplazando <INICIO>/<FIN> por los hashes de la tabla. No le pases nada del constructor. Copia a la fila su veredicto (LISTO o NO LISTO y su primera línea). Con LISTO, marca LISTO las sesiones que cubre. Con NO LISTO: lanza "constructor" con el prompt de vuelta de arreglo y el veredicto completo, y después un verificador nuevo; suma 1 a "Vueltas NO LISTO".
4. Si es U0 o U2: DETENTE y muéstrale a Luis los comandos y lo que debe ver, copiados del plan. U1 es OPCIONAL (no bloquea): no te detengas; deja la fila en "OPCIONAL (no bloquea)" y sigue con I8.
5. Después de cada paso: actualiza docs/avance-instalador.md, commit "Avance instalador: <fila> <estado>", git pull --rebase, push a instalador. Revisa con gitleaks lo staged antes del commit.
6. Revisa las REGLAS DE DETENCIÓN antes de seguir con la fila siguiente.

Al detenerte: deja la fila con DETENIDO y el motivo en "Detenido por", y dime en 5 líneas qué pasó y qué necesitas de mí.
```

### Reglas de detención

El piloto (y cada agente) para, deja la fila en `DETENIDO` con el motivo y le avisa a Luis si:

1. Hace falta **UAC, admin o una prueba manual** (U0, U1, U2, o cualquier sesión que lo pida).
2. Aparece una **decisión que el plan y el ADR no cubren**.
3. **2 vueltas NO LISTO** del mismo verificador, o **3 CI fallidos** por la misma causa.
4. Algo **irreversible**: reescribir historial, `push --force`, borrar ramas, borrar datos del usuario (`%APPDATA%\MiniDeck`, `server/*.local.json`), cambiar el perfil de red o el firewall del PC.
5. Habría que **tocar procesos o ventanas abiertas del usuario** (el MiniDeck que corre, OBS, la tarea MiniDeck, el navegador).
6. gitleaks o `git diff --cached` muestran algo sensible.
7. Un agente vuelve sin commit, o con un reporte que dice que paró.
8. **CI** (lo comprueba el piloto, paso 2b): el último commit de la sesión no está en `origin/instalador`, o algún workflow de ese commit no termina en `success` (o no aparece) en 20 min.

Nunca: merge a `main`, crear PR, publicar releases ni subir el instalador a ningún lado.

---

## 11. Correcciones del arquitecto 2026-12-08

Aplicadas sobre `d2a91de` antes de arrancar el piloto. Mandan sobre cualquier texto anterior de este plan, del ADR o del avance que las contradiga.

- **C1. Inno Setup 7 en vez de 6** (la 7 es la recomendada por jrsoftware.org desde 2026; 7.1.1 es la última estable). `INNO_MAJOR = 7`; el build exige "Inno Setup 7." en la salida de ISCC y lo busca en la variable `ISCC`, `%ProgramFiles%\Inno Setup 7\`, `%ProgramFiles(x86)%\Inno Setup 7\` y `%LOCALAPPDATA%\Programs\Inno Setup 7\`; el `.iss` tiene `#error` si la versión es menor que 7.1. U0: `winget install --id JRSoftware.InnoSetup -e` y `ISCC.exe /?` desde la ruta encontrada debe decir Inno Setup 7. I7 revisa cada directiva de `[Setup]` contra la ayuda de Inno Setup 7, fija `AppVerName` explícito y agrega `skipifsilent` a "Abrir MiniDeck" en `[Run]`.
- **C2. U1 (Windows Sandbox) pasa a OPCIONAL y se agrega I7b** entre I7 y V-I: job "instalar" en `instalador.yml` (windows-latest, `contents: read`, sin artefactos) que instala Inno Setup 7 de versión fija, construye y corre `installer/ci/prueba-instalacion.ps1` (datos ficticios con hashes y regla vieja "MiniDeck"; instalar silencioso con las tres tareas; comprobar programa, Run, Inicio, las dos reglas del punto 4, regla vieja borrada y datos intactos; actualizar y repetir; desinstalar y comprobar; PASA/FALLA por chequeo; nunca imprime el token; no arranca la bandeja). V-I cubre desde el primer commit de I4 hasta el último de I7b. Los pasos 3 a 9 de U1 (bandeja sin consola, aviso "¿Permitir acceso?", Abrir panel, Emparejar, segunda apertura, Ver log, Detener/Iniciar/Reiniciar) pasan a U2 como pasos 8 a 14.
- **C3. El piloto comprueba la CI él mismo** antes de marcar EN REVISIÓN o LISTO: el último commit de la sesión en `origin/instalador` y todos sus workflows en `success` (`gh run list --branch instalador --commit <hash>`, hasta 20 min revisando cada 60 s). Si no: DETENIDO con motivo "CI". Nunca confía en que el reporte diga "CI verde".
- **C4. V-S verifica también**: net-guard bloquea IPv4 mapeadas en IPv6 (`::ffff:127.0.0.1`, `::ffff:10.x`, `::ffff:192.168.x`) igual que las privadas; favicon con tope de 1 MB en página e imagen, 5 s y 3 redirecciones; un `.url` a unidad mapeada o de red no cuelga la extracción; `statfs` en unidades de red no cuelga las métricas (plazo); `nvidia-smi` y el PowerShell de red corren solo con suscriptores y mueren al irse el último; detener usa `taskkill` solo sobre un PID confirmado; el XML de la tarea programada y el lanzador C# no ejecutan nada fuera de su ruta fija.
- **C5. El piloto corre la suite del servidor él mismo** (permanente, decidida por Luis tras la detención en I2). El CI de esta rama no corre `npm test` ni typecheck, así que "CI verde" no cuenta como prueba del servidor. Después de cada sesión o vuelta de arreglo que toque `server/`, ANTES de marcarla: `git worktree add ../minideck-piloto-<fila> <hash>`; en su carpeta `server`: `npm ci`, `npm test` y `npm run typecheck` (y `npm run test:ataque` si el diff toca `server/src/server.ts`), con `Set-Location` en `C:\` con mayúscula; anota en la fila "suite OK" o el primer fallo; `git worktree remove ../minideck-piloto-<fila> --force`. Si algo falla: DETENIDO con motivo "suite". No mata ni toca procesos por nombre; si una prueba deja procesos vivos, DETENIDO.
- **C6. Pruebas de regresión.** Una prueba que fija un comportamiento que YA existía antes de la sesión es válida aunque pase sin el código nuevo. Debe nombrarse "regresión: ..." (en `describe` o `it`). Solo es defecto una prueba que dice cubrir una promesa NUEVA y pasa sin el código. El verificador no marca NO LISTO por pruebas "regresión:" que pasan sin el código, pero revisa que lo que fijan existía antes.
- **C7. Disco de red** (ya hecho en `7772a72`): nada síncrono sobre rutas de usuario; `.url` con plazo; como mucho una operación de disco pendiente por unidad; las demás unidades siguen con datos.
- **C8. PID reutilizado.** Luis autoriza una vuelta 3 de V-S SOLO para esto; es la última: si el V-S siguiente da NO LISTO por cualquier cosa, PARA (regla 3) y no se pide vuelta 4. Diseño fijo:
  - El registro del PID guarda también la hora de inicio del propio proceso en ms. Formato nuevo, compatible al leer el viejo.
  - PID CONFIRMADO solo si: existe, es `node.exe` y su hora de inicio según Windows está dentro de ±2000 ms de la guardada. Cualquier otro caso (no existe, otro programa, otra hora, registro viejo sin hora, consulta fallida) = NO CONFIRMADO.
  - Detener: primero `/api/apagar` como hoy. `taskkill` (con o sin `/T /F`) SOLO sobre PID CONFIRMADO. Con PID no confirmado nunca se mata nada; si `/api/apagar` no respondió: "No pude confirmar que el proceso sea MiniDeck: no lo detuve. Ciérralo desde el panel." y salida distinta de 0.
  - Instancia única y `--migrate-from`: PID no confirmado = no cuenta como corriendo; decide solo el puerto (ocupado = 5, libre = sigue). El registro se borra solo si el puerto está libre.
  - Pruebas primero, en rojo por aserción, con consulta de procesos falsa (nunca procesos reales ni `taskkill` real): PID reutilizado por otro `node.exe` con hora posterior → no se mata; PID de otro programa → no se mata; registro viejo sin hora + `/api/apagar` responde → se detiene sin `taskkill`; registro viejo sin hora + `/api/apagar` no responde → no se mata, mensaje y salida ≠ 0; PID confirmado + `/api/apagar` no responde → `taskkill` solo de ese PID; `--migrate-from` con PID no confirmado y puerto libre → sigue; con puerto ocupado → 5; consulta que falla → no confirmado.
- **C9. Prueba estática de los lanzadores C#** (decisión de Luis tras V-S vuelta 3; **corregida tras V-I vuelta 1**: el texto anterior pedía rutas fijas también para el lanzador del modo repo, y eso estaba mal). Pruebas estáticas sobre los DOS `.cs` que lanzan procesos. `installer/bandeja/MiniDeck.cs` (bandeja): el `FileName` de cada `ProcessStartInfo`/`Process.Start` sale solo de rutas fijas calculadas desde la carpeta del exe, y ningún valor de `args[]` ni de variables de entorno llega a `FileName` ni a `Arguments` salvo los flags permitidos y documentados. `server/tools/arranque/MiniDeckOculto.cs` recibe sus rutas de la tarea programada por argumentos, y eso es correcto: la superficie es el XML de la tarea (ya verificado en V-S); su código NO se cambia, solo se agregan pruebas que deben fallar con una mutación que haga ejecutar `args[2]` o pasarle `args[2..]` a node: (a) con 3 o más argumentos no se ejecuta `args[2]` ni se agrega a `Arguments`; (b) `FileName = args[0]` y `Arguments = args[1]` entre comillas, nada más; (c) `UseShellExecute=false`. Está en el prompt de I5 y en la lista de promesas de V-I.
- **C10. Límite conocido (NO se arregla ahora).** Con varias unidades de red colgadas se pueden llenar los 4 hilos de libuv (`statfs` + lecturas de `.url`), y eso traba también otras lecturas de disco y DNS. Se arregla en Métricas M1 con un tope global: máximo 2 operaciones de disco de red pendientes en total; el resto responde `null` o "La unidad no responde". Anotado en el ADR (NO SÉ / límites conocidos) y en `server/README.md` (métricas).
- **C11. Sin `AppMutex` en el instalador** (decisión de Luis tras V-I vuelta 1: Inno comprueba `AppMutex` al arrancar, antes de `PrepareToInstall`, así que `--salir` no alcanzaba a correr con la bandeja abierta). Se quita `AppMutex` de `MiniDeck.iss` (manda sobre el `[Setup]` y las pruebas de I7). El único mecanismo para cerrar MiniDeck antes de actualizar o desinstalar es `--salir` (`PrepareToInstall` e `InitializeUninstall`); si sale con 1, el mensaje que pide cerrarlo desde la bandeja y aborto limpio. Prueba en `installer/test/`: el `.iss` no tiene `AppMutex` y `PrepareToInstall` llama a `--salir`. Punto 7 actualizado; U2 paso 12b.
