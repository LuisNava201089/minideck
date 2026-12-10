# ADR-001: Empaquetado Windows de MiniDeck

Estado: aceptado; I1–I7 construidas; falta U2. S1–S3 están construidas; el resto se reordenó en la sección [Reconciliación 2026-12](#reconciliación-2026-12), que manda sobre lo de arriba donde lo contradiga.

## Contexto

Hoy el servidor corre desde el repo (`node src/index.ts` dentro de `server/`, a veces con un `MiniDeck.bat` que no está en el repo) y guarda token, botones y OBS en `server/*.local.json`. Se quiere instalarlo para el usuario, sin consola, con ícono en la bandeja y sin depender del repo.

Límites que no cambian:

- Proceso del usuario, nunca servicio ni daemon.
- El token del iPad no cambia al instalar ni al migrar (si cambia, el iPad queda desemparejado).
- El repo es público: ni binarios, ni instaladores, ni datos locales en commits.
- Protección del panel: token de sesión + Host/Origin/Sec-Fetch-Site + escuchar solo en 127.0.0.1.

### Hechos de partida (verificados leyendo el código, salvo donde dice NO SÉ)

- **Node.** `engines` pide `>=24`; el servidor ejecuta TypeScript directo (sin paso de build) y usa `import.meta.main` e `import.meta.dirname`. No hay versión exacta fijada en el repo. NO SÉ la versión mínima exacta que trae `import.meta.main`. Node no quita tipos a archivos dentro de `node_modules`: `src/` nunca puede quedar bajo una ruta así.
- **robotjs.** `@jitsi/robotjs` trae binarios precompilados N-API para `win32-x64` (no dependen del ABI de node); sin carpeta `build/` se usa el precompilado.
- **ffmpeg.** Sale de `screen.ffmpegPath` (por defecto `"ffmpeg"`, buscado en el PATH). El espejo H.264 necesita un build con el filtro `ddagrab` (ffmpeg 6 o superior) y el codificador `h264_nvenc`, más una tarjeta NVIDIA con driver al día. Los builds "full" habituales para Windows son GPL: incluirlos en el instalador obliga a ofrecer el código fuente correspondiente. NO SÉ si hay un build LGPL que traiga `ddagrab` y `nvenc` juntos.
- **Rutas atadas al repo.** Todos los datos cuelgan de `dir = resolve(import.meta.dirname, "..")` en `src/index.ts`: `config.local.json` (`src/config.ts`), `buttons.local.json` y respaldos (`src/buttons.ts`, `src/panel/store.ts`), `obs.local.json` (`src/obs.ts`). `buttons.example.json` se copia desde esa misma carpeta, así que hay que separar carpeta de programa y carpeta de datos. Los archivos del panel (`src/panel/public`) van con el programa. `test/fixtures` solo lo usan las pruebas.
- **Permisos.** Hoy icacls solo restringe `config.local.json`. `buttons.local.json`, `obs.local.json` (lleva la clave de OBS) y los `*.bak.json` heredan los permisos de la carpeta.
- **Firewall.** Ningún código crea reglas. Solo existe el comando manual del README: regla "MiniDeck" por puerto 47800, perfil privado, para cualquier programa.
- **libuv (VERIFICADO leyendo `src/win/process.c`).** `uv_spawn` nunca pasa `CREATE_BREAKAWAY_FROM_JOB` a `CreateProcessW`, ni con `detached` (el código lo dice en un comentario). Además, libuv crea su propio job global con `KILL_ON_JOB_CLOSE`, `BREAKAWAY_OK` y `SILENT_BREAKAWAY_OK`, y mete en él a cada hijo **no** detached (ffmpeg, helper del micrófono, selector de archivos, lanzadores `attached`). Los hijos detached (las apps que abre el deck) no entran.

## Decisión

- **Programa** en `%LOCALAPPDATA%\Programs\MiniDeck\`:
  - `MiniDeck.exe`: bandeja en C#, que además lanza a node.
  - `runtime\node.exe`: node oficial y firmado, versión exacta fijada. Versión y SHA256 son **constantes en el script de build**, versionadas en el repo; el build no baja SHASUMS256 en cada corrida y falla si el hash no coincide.
  - `app\…`: copia por **lista blanca** (`src/`, `package.json`, `package-lock.json`, ejemplos) más `npm ci --omit=dev`.
  - `icons\…`: el set de íconos de la raíz del repo (`icons/index.json`, los `*.svg` y su `LICENSE`), por la misma lista blanca. Va junto a `app\`, en la misma posición relativa que `icons/` tiene respecto de `server/` en el repo: el servidor lo busca en `../icons` desde su carpeta y no arranca si falta o si un SVG no pasa la validación.
- **Datos** en `%APPDATA%\MiniDeck\`: la carpeta entera queda restringida con icacls (primero el permiso propio, después quitar la herencia, el mismo orden que hoy), y `config.local.json` se sigue escribiendo con `writePrivateFile`.
- **Logs** en `%LOCALAPPDATA%\MiniDeck\logs\`, con rotación por tamaño y redacción de cualquier cosa con forma de token (hex de 64, base64url de 43, todo lo que siga a `127.0.0.1:<panelPort>/`). En modo bandeja no se imprime el token del primer arranque: se empareja por código desde el panel.
- **Bandeja ↔ node:** líneas JSON por stdin/stdout (abrir panel, emparejar, salir). La URL del panel solo viaja por ese pipe y vive en memoria. Si stdin se cierra, node cierra limpio.
- **Job Object de la bandeja:** `KILL_ON_JOB_CLOSE` + `JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK`. Solo node queda en el job; todo lo que node lanza queda fuera. Sin breakaway, cerrar o reiniciar MiniDeck mataría OBS y cualquier app abierta desde el iPad, porque libuv no pide breakaway (ver hechos).
- **ffmpeg y helper del micrófono mueren con node** por tres caminos: el cierre limpio de node (ya los mata hoy), el pipe cortado, y el job propio de libuv con `KILL_ON_JOB_CLOSE`, que actúa aunque node muera de golpe.
- **Una sola instancia:** mutex `Local\MiniDeck`. La segunda instancia pide "abrir panel" a la primera por un pipe con nombre restringido al usuario, y sale. Segunda barrera: el puerto del deck da EADDRINUSE.
- **Migración** desde la carpeta `server/` del repo con `--migrate-from <carpeta>`, la hace node (con pruebas) y el instalador la ofrece como página opcional:
  - copia, no mueve;
  - nunca pisa: si ya hay datos en `%APPDATA%\MiniDeck`, mandan esos;
  - copia `config.local.json` al final, como marca de que terminó;
  - el token no cambia.

  Implementado en S3 (`src/migrate.ts`): `node src/index.ts --data-dir <destino> --migrate-from <origen>` migra y sale, sin arrancar el servidor.

  | Código | Significa |
  |---|---|
  | 0 | Migrado, o se terminó de limpiar una migración que ya había terminado |
  | 3 | Nada que migrar: el destino ya tiene `config.local.json` (no se toca nada) |
  | 5 | El MiniDeck del repo (el origen) está corriendo: no se toca nada (I2) |
  | 1 | Error; los mensajes nunca llevan rutas ni contenido de archivos |

  **Para el instalador (I7):** 0 y 3 son éxito; 5 = pedir que se detenga el MiniDeck del repo y reintentar. Cualquier otro código (incluido un crash de node) es un error que impide el primer arranque.

  - **Origen en uso (I2):** antes de todo, también antes de E1 y E2, si el origen tiene un PID vivo y fresco o el puerto de **su** config está ocupado, sale con 5 y "El MiniDeck del repo está corriendo: detenlo (npm run autostart:stop en su carpeta server) y vuelve a intentar." No crea la carpeta de datos ni `.migrando`.
  - Solo se copian los archivos de la lista de `src/data-files.ts`: `config`, `buttons`, `obs` y los respaldos `*.bak.json` que genera el servidor. Nunca los temporales del panel ni `buttons.example.json`. Se leen bytes y se escriben dentro de la carpeta de datos ya protegida, sin `copyFile`. `config.local.json` pasa por `writePrivateFile`.
  - **Imágenes (I2):** de `iconos/` del origen, solo entradas tipo archivo cuyo nombre en minúsculas es `<sha256>.png` y cuyo contenido da ese sha256, hasta el tope de `icon-store` (512). Nunca `tmp-*.part`, enlaces ni subcarpetas. Un `.png` cuyo hash no calza no se copia (una línea de aviso, sin ruta). En E4, una imagen idéntica se salta y una distinta es error, como los demás archivos.
  - Todo se escribe primero en `<destino>\.migrando\` (las imágenes en `.migrando\iconos\`, con fsync) y se compara byte a byte contra lo leído del origen. Después se renombra cada archivo a su lugar: los de la lista, las imágenes y `config.local.json` al último; y se borra `.migrando`. La guarda de carpeta ajena acepta en `.migrando\` solo los nombres de la lista y `iconos\<sha256>.png` (64 hex en minúsculas, archivo).
  - Estados del destino, en este orden:
    - E1: config sin `.migrando` → 3.
    - E2: config con `.migrando` → la migración anterior terminó: se borra `.migrando` y devuelve 0.
    - E3: `.migrando` sin config → lo del intento anterior se reemplaza con la copia nueva. Lo que el origen ya no tiene se deja.
    - E4: ni config ni `.migrando` → lo idéntico se salta; lo distinto da error con el nombre del archivo ("muévelo fuera de esa carpeta").
  - **Migración a medias:** mientras exista `.migrando`, el servidor no arranca y nunca genera un token. Se resuelve volviendo a correr la misma migración.
  - **Guarda de carpeta ajena:** `preparePrivateDir` solo crea o protege la carpeta si no existe, está vacía o tiene solo nombres de esa lista. Si no, da error sin llamar a icacls.
  - **Dos configs:** en modo repo, si la carpeta de datos por defecto tiene `config.local.json`, se avisa al arrancar (solo se mira si existe).
- **Firewall:** casilla opcional en el instalador. Un solo UAC (`netsh` con `Verb: runas`) hace dos cosas:
  - borra la regla vieja "MiniDeck" del README, sin error si no existe;
  - crea la nueva: solo `runtime\node.exe`, TCP, puerto 47800, `profile=private`.

  La desinstalación quita la regla nueva con otro UAC.
- **Instalador:** Inno Setup con `PrivilegesRequired=lowest`, `AppMutex`, inicio con la sesión opcional (clave Run de HKCU) y **sin** `[UninstallDelete]` sobre `%APPDATA%\MiniDeck`.
- **ffmpeg no se incluye.** Se detecta; si falta, el panel explica cómo instalarlo (por ejemplo con winget) o cómo apuntar `screen.ffmpegPath`.
- **Pruebas del instalador y del firewall** en Windows Sandbox, antes de tocar el PC real.

### Pendiente (fuera de este plan)

- **URL del panel en el historial del navegador.** Al abrir el panel, el navegador guarda `/<token>/` en su historial y en la restauración de sesión. Se acepta por ahora porque el token muere al reiniciar MiniDeck. La solución es un código de un solo uso que el panel cambie por una cookie HttpOnly SameSite=Strict y luego redirija a `/`. **Condición: si el panel se abre a la red (deja de escuchar solo en 127.0.0.1), esto pasa a ser obligatorio antes de hacerlo.**

### NO SÉ, a probar en Windows Sandbox

- Si Windows igual muestra su aviso de firewall ("¿Permitir acceso?") la primera vez que node escucha, aunque ya exista la regla solo-privada.
- Qué regla crea ese aviso si alguien lo acepta estando en red pública, y si deja el puerto abierto en perfil público.
- Si `SILENT_BREAKAWAY_OK` en el job de la bandeja, sumado al job anidado que crea libuv, deja de verdad fuera a las apps detached (prueba manual: OBS sigue abierto al Salir).

## Opciones consideradas

| Instalador | A favor | En contra |
|---|---|---|
| **Inno Setup (elegido)** | Un `.iss` legible, instala por usuario sin admin, desinstalador, `AppMutex` | Hay que instalar el compilador ISCC en el PC que construye |
| WiX (MSI) | Estándar corporativo | Pide el SDK de .NET, XML pesado, MSI por usuario es incómodo, difícil de mantener |
| Zip + script PowerShell | Sin herramientas | Sin entrada en "Aplicaciones", desinstalación a mano, y un PowerShell oculto con `-ExecutionPolicy Bypass` parece malware |

| Bandeja | A favor | En contra |
|---|---|---|
| **C# WinForms compilado con el `csc.exe` del .NET Framework 4.x que trae Windows (elegido)** | Es tipo ventana (resuelve "sin consola"), fuente en el repo, cero descargas, mutex y Job Object nativos | Exe sin firma compilado en el PC: algo de riesgo de antivirus |
| PowerShell + NotifyIcon | Mismo patrón que el helper del micrófono | Hay que lanzarlo con `-WindowStyle Hidden`, que con Windows Terminal por defecto abre una ventana; "PowerShell oculto al iniciar sesión" es heurística típica de los antivirus |
| Paquete npm con binario (p. ej. `systray2`) | Poco código | Trae un exe precompilado y opaco: lo prohíben los criterios y los antivirus suelen marcarlo |
| VBScript `WshShell.Run …, 0` | Trivial | VBScript está en retirada en Windows 11 |

## Qué se puede romper

| Riesgo | Mitigación | Cómo se prueba |
|---|---|---|
| Token perdido o cambiado (iPad desemparejado) | Copia byte a byte; nunca regenerar si hay config en origen o destino; `config` al final; si falla, no queda config a medias | Hash antes y después, en memoria; casos de destino existente, fallo parcial y origen intacto |
| Dos configs vivas (repo y APPDATA) | En modo repo, si existe `%APPDATA%\MiniDeck\config.local.json`, avisar al arrancar que esa copia es vieja; retirar `MiniDeck.bat` | Carpetas temporales |
| `MiniDeck.bat` y el instalado a la vez (puerto ocupado) | EADDRINUSE con mensaje claro ("¿hay otro MiniDeck abierto, instalado o desde el repo?"); la bandeja lo muestra | Puerto ocupado simulado |
| App abierta desde el deck que muere al Salir | Job de la bandeja con `SILENT_BREAKAWAY_OK`; solo node en el job | Manual: abrir OBS desde el iPad, Salir de MiniDeck, OBS sigue abierto |
| ffmpeg huérfano si node muere de golpe | Job propio de libuv con `KILL_ON_JOB_CLOSE` + pipe cortado + cierre limpio | Pruebas con ffmpeg falso; manual: con el espejo activo, matar node en el Administrador de tareas y ver que ffmpeg desaparece |
| robotjs no carga | Misma versión exacta de node que el proyecto; el build hace `require` de robotjs con el node incluido; sin robotjs el resto sigue y queda en el log | Paso del build |
| ffmpeg no se encuentra | Al arrancar desde la bandeja el PATH puede ser otro: comprobar `ffmpegPath` y avisar en el panel; el iPad ya dice "Falta ffmpeg" | ffmpeg falso y PATH vacío |
| Regla de firewall abierta a red pública | Regla por programa, puerto y `profile=private`, nunca `any`; borrar la regla vieja por puerto. Si la red está como Pública, el iPad no conecta: se documenta, no se abre | `netsh advfirewall firewall show rule … verbose` en Sandbox; verificador C |
| Antivirus o SmartScreen bloqueando | Construir e instalar en el mismo PC (sin marca de descarga, SmartScreen no aparece); sin ofuscar, sin PowerShell oculto; node firmado. Si un antivirus marca el exe, reportar falso positivo | Manual |
| Logs con token | Logger único con redacción; el token del primer arranque no se imprime en modo bandeja; la URL del panel solo por el pipe | Arranque completo y búsqueda de ambos tokens en todos los logs |
| Desinstalación que borra datos | Sin `[UninstallDelete]` sobre APPDATA; los datos los crea la app, no el instalador | Instalar y desinstalar en Sandbox |
| Binarios o instaladores en el repo público | `.gitignore` (`dist/`, `*.exe`, `*.zip`, `*.msi`, `installer/Output/`, `.stryker-tmp/`); CI que falla si se versiona `.exe`, `.dll`, `.node`, `.zip`, `.msi` o `.msp`; el build copia por lista blanca | CI (`binarios.yml`) |
| Puerto del deck cambiado y regla de firewall en 47800 | El panel avisa si `port` no es 47800 | Prueba unitaria |

## Consecuencias

- Los datos quedan mejor protegidos que hoy (carpeta entera, no solo `config`).
- Usar MiniDeck no exige node instalado ni el repo; construir el instalador sí exige node, npm e Inno Setup.
- ffmpeg sigue siendo un requisito aparte.
- Hay un componente nuevo en C# (C# 5, el que compila el `csc.exe` de Windows) que hay que mantener.
- Actualizar node implica cambiar versión y SHA256 en el script de build y volver a construir.
- macOS no cambia: solo se agrega su `dataDir` en `src/platform/`.

## Sesiones

Una tarea por sesión, en este orden. El verificador independiente revisa solo en tres puntos: A, B y C.

| # | Qué toca | Prueba sin tocar el PC real | Prueba manual |
|---|---|---|---|
| S1 | Este ADR, `.gitignore` y CI contra binarios | `git ls-files` contra el `.gitignore` nuevo; CI en el push | — |
| S2 | `appDir`/`dataDir` (en `src/platform/`) y la carpeta de datos entera protegida con icacls | Carpetas temporales; `runSync` falso que registra los argumentos de icacls | — |
| S3 | `--migrate-from`, aviso de dos configs en modo repo y mensaje claro de EADDRINUSE | Temporales: destino existente, fallo a mitad, hash del token igual, origen sin cambios; puerto ocupado simulado | — |
| | **VERIFICADOR A** (S2 + S3): permisos, token, migración | | |
| S4 | Logger con rotación y redacción, y canal `--tray` por stdin/stdout | Streams falsos; ffmpeg falso; ningún token en los logs; sin capturas vivas al salir ni al cerrar stdin | — |
| | **VERIFICADOR B** (S4): token, logs, cierre | | |
| S5 | Bandeja C#: mutex, pipe, Job con breakaway, lanzar node | Compilar con `csc`; modo autoprueba sin ícono contra un node falso | Ícono y menús; Salir sin procesos sueltos; segunda instancia; abrir OBS desde el iPad y Salir: OBS sigue abierto; con el espejo activo, matar node: ffmpeg desaparece |
| S6 | Script de build con node fijado (versión y SHA256 constantes). La lista blanca incluye `server/` **e** `icons/` (índice, SVG y `LICENSE`) | Contenido de `dist/` sin `*.local.*`, `test/`, `.stryker-tmp/` ni dependencias de desarrollo; `icons/` completo junto a `app\` y el servidor arranca desde `dist/`; robotjs carga con el node incluido | Permitir la descarga de node |
| S7 | Instalador Inno + firewall | Instalar, usar y desinstalar en Windows Sandbox; `netsh … show rule verbose`; los NO SÉ del firewall | Instalar en el PC, migrar, el iPad conecta sin volver a emparejar; repetir las pruebas de S5 con lo instalado |
| | **VERIFICADOR C** (paquete completo): firewall, permisos, token, datos tras desinstalar | | |
| S8 | Documentación: instalación, ffmpeg, red pública, SmartScreen, logs, licencias de terceros | — | Leerla y retirar `MiniDeck.bat` |

## Reconciliación 2026-12

Estado: aceptado; I1–I7 construidas; falta U2 (plan I0, 2026-12-08). **Manda sobre lo de arriba donde lo contradiga.** Las sesiones S4–S8 de la tabla anterior quedan reemplazadas por las sesiones I1–I7 de `docs/plan-instalador.md`.

Entre el ADR y hoy se construyeron S1–S3 y la sesión **S** (arranque simple con Windows, commits `0928bbb` y `0556665`), que resolvió por su cuenta cosas que el ADR había decidido distinto. Esta sección dice, para cada diferencia, qué queda y por qué.

### Qué existe y se reutiliza (VERIFICADO leyendo el código en `0fd1ac6`)

| Pieza | Dónde | Queda | Cambia | Sobra |
|---|---|---|---|---|
| Carpeta de programa y de datos | `resolveDirs`, `dataDirArg` (`src/index.ts`), `src/platform/data-dir.ts` | `--data-dir` con ruta absoluta, fuera del programa, protegida con icacls | — | — |
| Guarda de carpeta ajena | `src/data-files.ts` | Lista única de nombres (config, botones, OBS, respaldos, `iconos/`, `logs/`, PID, URL del panel) | Suma lo que agregue I2 si crea archivos nuevos | — |
| Migración | `src/migrate.ts` | Estados E1–E4, `.migrando`, config al último, códigos 0/3/1 | **No copia `iconos/`** (solo avisa): I2 la agrega | — |
| Logger | `src/logger.ts` | Rotación 3×5 MB, BOM, redacción por valor y por forma | — | — |
| Una instancia | `src/instance.ts` | PID fresco + puerto ocupado | Modo `bandeja` con su mensaje y código propio (I1) | — |
| Archivos de ejecución | `src/runtime-files.ts` | `minideck.pid.local.json`, `panel-url.local.json` (icacls) | La bandeja también lee la URL (misma validación) | — |
| Cierre ordenado | `POST /<token>/api/apagar` (`src/panel/http.ts`), `shutdown` en `src/index.ts` | El camino de cierre (métricas, espejo, micrófono, salir con 0) | La bandeja lo dispara cerrando stdin, no por HTTP (I1) | — |
| Arranque con la sesión (modo repo) | `src/autostart.ts`, `src/platform/windows-autostart.ts`, tarea **MiniDeck** | Sigue para quien corre desde el repo | — | En la instalación: no se usa; el instalador la retira (ver Migración) |
| Lanzador sin ventana | `tools/arranque/MiniDeckOculto.cs` | Su política de reinicio (3 en 10 min, 5 s) y su forma de escribir el log | Se **copia** a la bandeja, no se comparte el archivo | — |

### Decisiones (cada una con su argumento en contra)

**1. Logs: en la carpeta de datos (`%APPDATA%\MiniDeck\logs\`), como hizo S.** Ya está construido y probado, hereda la protección icacls de la carpeta de datos y la guarda de carpeta ajena ya conoce `logs/`. Reemplaza `%LOCALAPPDATA%\MiniDeck\logs\` del ADR.
- En contra: `%APPDATA%` es "Roaming"; en un equipo de dominio los 15 MB de log viajarían con el perfil. En un PC personal no aplica. Si algún día importa, se mueve con un solo cambio en `createLogger`.

**2. Arranque con la sesión: clave Run de HKCU (lo del ADR), no tarea programada.** Es lo normal para una app de bandeja: Inno la crea y la borra sola (`uninsdeletevalue`), el usuario la ve y la apaga en "Aplicaciones de inicio" del Administrador de tareas, y no hace falta XML ni `schtasks`. El reinicio ante caídas lo hace la bandeja (copiando la política de `MiniDeckOculto.cs`), no Windows.
- En contra: si la propia bandeja se cae, nadie la relanza hasta el próximo inicio de sesión (la tarea tampoco lo hacía: el lanzador era el que relanzaba). Sin los 20 s de espera de la tarea: la bandeja aparece enseguida y node arranca al tiro; si eso compite con el inicio de Windows, se agrega una espera en la bandeja, no una tarea.

**3. Una sola instancia: las dos barreras, cada una para lo suyo.**
- **Mutex `Local\MiniDeck.Bandeja`** en la bandeja: impide dos bandejas. La segunda **no usa un pipe**: avisa a la primera con el evento con nombre `Local\MiniDeck.AbrirPanel` y sale. La primera abre el panel.
- **PID + puerto** en node (lo de S, sin cambios): es lo único que detecta un MiniDeck del repo corriendo a la vez que el instalado, porque cada uno tiene su carpeta de datos (y su archivo de PID).
- En contra: dos mecanismos que mantener. Un proceso del mismo usuario puede crear antes el mutex o el evento y "bloquear" MiniDeck; ese proceso ya tiene el control total del usuario, así que no se defiende.

**4. Detener: cerrar stdin de node (bandeja) y `/api/apagar` (modo repo).** La bandeja es dueña del stdin de node: cerrarlo dispara el mismo cierre ordenado que `/api/apagar`. Sin HTTP, sin token, sin cabeceras Host/Origin en C#. Y si la bandeja muere de golpe, el pipe se corta y node cierra igual. `/api/apagar` queda para `npm run autostart:stop` y no se toca. **Del canal JSON por stdin/stdout del ADR solo queda el cierre:** la URL del panel la lee la bandeja de `panel-url.local.json` (protegido con icacls desde S), que ya existe y está probado.
- En contra: la URL del panel (token de sesión) vive en disco, no solo en memoria como quería el ADR. Se acepta: el archivo es solo del usuario, el token del iPad ya está en disco al lado, y quien lee archivos del usuario ya tiene su control total.
- Para que el instalador y el desinstalador detengan MiniDeck: `MiniDeck.exe --salir` activa el evento `Local\MiniDeck.Salir`; la bandeja cierra stdin, espera a node (10 s, después lo termina vía su Job) y sale. `--salir` espera hasta 15 s a que se libere el mutex.

**5. Sí: el lanzador C# pasa a ser la bandeja, como programa nuevo.** `installer/bandeja/MiniDeck.cs` (C# 5, `csc` del .NET Framework 4.x, `/target:winexe`, `/win32icon`) hace: mutex, eventos, `NotifyIcon` con menú, Job Object con `KILL_ON_JOB_CLOSE` + `SILENT_BREAKAWAY_OK`, lanzar `runtime\node.exe app\src\index.ts --bandeja --data-dir %APPDATA%\MiniDeck` con stdin redirigido y consola oculta, relanzar ante caída y el modo `--autoprueba`. `MiniDeckOculto.cs` sigue igual para el modo repo.
- En contra: la política de reinicio y el log quedan duplicados en dos `.cs` (~40 líneas) que pueden divergir. Compartir el archivo obligaría a tocar el arranque del modo repo, que ya funciona y tiene pruebas; no vale el riesgo.

**6. Códigos de salida de node en modo `--bandeja`:** 0 = detenido en orden (no se relanza); 4 = ya hay otro MiniDeck (no se relanza; la bandeja muestra "Otro MiniDeck ya está corriendo"); cualquier otro = caída (política de reinicio). Hoy "ya corre" sale con 0 y la bandeja no podría distinguirlo de un cierre pedido.

**7. Firewall: una regla de permitir solo en perfil Privado y una de bloquear en Público y Dominio, las dos limitadas al node de MiniDeck.** La red de Luis está hoy en perfil **Público**: con esta decisión el iPad **no conecta hasta que esa red se marque como Privada** (Configuración → Red e Internet → la red → Tipo de perfil de red → Privada). El instalador lo detecta y lo explica; no lo cambia.
- Permitir: entrada, TCP, puerto local 47800, programa `{app}\runtime\node.exe`, `remoteip=localsubnet`, `profile=private`, nombre `MiniDeck iPad`.
- Bloquear: entrada, programa `{app}\runtime\node.exe`, todos los puertos, `profile=public,domain`, nombre `MiniDeck bloqueo red publica` (nombres sin tildes ni paréntesis: `netsh` los recibe por la línea de comandos). Sirve para que Windows no ofrezca su aviso "¿Permitir acceso?" en red pública (si alguien lo acepta, Windows crea un permiso para todo el programa en ese perfil). Una regla de bloqueo gana a una de permitir. **NO SÉ** si suprime el aviso: se prueba en Windows Sandbox (U1) antes del PC.
- Borra la regla vieja `MiniDeck` del README (cualquier programa, puerto 47800) en la misma elevación. **No** toca las reglas que Windows creó para el node del repo (`Program Files\nodejs\node.exe`): son del node de desarrollo de Luis.
- **UAC: 1 al instalar** (si la casilla está marcada; por defecto sí), **0 al actualizar** (la ruta del programa no cambia; el instalador solo comprueba que las reglas existen), **1 al desinstalar** (opcional: si se rechaza, las reglas quedan apuntando a un programa que ya no existe y el desinstalador dice cómo quitarlas).
- Quién eleva: `MiniDeck.exe --firewall instalar|quitar` con `ShellExec('runas')` desde Inno. Verbos fijos; nombres de regla constantes; la ruta del programa la calcula el propio exe desde su carpeta y comprueba que existe. Corre `netsh.exe` de System32 con argumentos fijos.
- En contra de "solo privado": un paso manual más (marcar la red como Privada) y, si Luis lo olvida, "el iPad no conecta" sin otro síntoma; el instalador y el panel lo avisan. La alternativa (permitir en Público con `localsubnet`) funciona al tiro, pero en un café "subred local" son todos los desconocidos de ese Wi-Fi: se descarta (regla de `seguridad-repos`: firewall solo para red privada).
- En contra de elevar `MiniDeck.exe`: es un binario en una carpeta del usuario; otro proceso del mismo usuario podría cambiarlo antes del UAC. Ese proceso igual podría pedir su propio UAC; el aviso muestra el nombre. Se acepta. La alternativa (`cmd /c netsh … & netsh …` elevado) obliga a citar una ruta con el nombre de usuario dentro de `cmd`, que es más frágil.

**8. Ícono propio** dibujado en `installer/icono/minideck.svg` (solo `rect` con `rx` y `circle`, sin marcas ni íconos ajenos). `installer/icono/generar-ico.mjs` (sin dependencias) lo rasteriza con supermuestreo 4×4 a 16, 20, 24, 32, 40, 48, 64 y 256 px y arma un `.ico` con entradas PNG. El `.ico` **no se versiona** (`*.ico` al `.gitignore` y a `binarios.yml`): se genera en cada build; dos corridas con el mismo node dan los mismos bytes.
- En contra: un rasterizador propio solo entiende ese subconjunto de SVG; si el diseño crece, hay que ampliarlo. Bajar una librería de SVG traería dependencias opacas al build.

**9. Construcción: en el PC, con Inno Setup 7 (7.1 o posterior; corrección C1 del 2026-12-08, antes decía 6); el CI de Windows la ensaya sin publicar.** `npm run instalador` (en `installer/`) baja node con versión y SHA256 constantes, arma `dist\MiniDeck\` por lista blanca, compila la bandeja, genera el `.ico` y llama a ISCC. Un workflow `instalador.yml` en `windows-latest` corre las pruebas de `installer/` y el build con `--sin-iscc` (todo menos ISCC) y **nunca sube artefactos**; su job "instalar" (I7b) instala Inno Setup 7 de versión fija, construye el instalador y lo instala, actualiza y desinstala en el runner con datos ficticios. Construir en el PC evita la marca de descarga (sin SmartScreen) y el repo público no distribuye ejecutables.
- En contra: el instalador que usa Luis no sale de un entorno limpio; un PC comprometido produciría un instalador comprometido. Se acepta para un instalador de uso propio; si algún día se distribuye, se construye en CI y se firma.

**10. Datos al desinstalar: se conservan por defecto.** El desinstalador pregunta "¿Borrar también tu configuración y el emparejamiento del iPad?" con **No** por defecto (y No en modo silencioso). Si dice Sí, corre `runtime\node.exe app\src\index.ts --data-dir %APPDATA%\MiniDeck --borrar-datos` **antes** de borrar el programa: solo borra nombres de la lista de `src/data-files.ts` y la carpeta si queda vacía; lo ajeno se queda.
- En contra: la opción "Sí" agrega código que borra datos del usuario. Por eso va en node, con la misma lista de la guarda y con pruebas, y nunca como `DelTree` de Inno.

**11. Migración desde el modo repo** (detalle en `docs/plan-instalador.md`, punto 3): página opcional del instalador; exige que el MiniDeck del repo esté detenido (puerto 47800 libre); corre `--migrate-from` (ahora con `iconos/`); después, si existe la tarea **MiniDeck** y su acción apunta a `%LOCALAPPDATA%\MiniDeck\arranque\MiniDeckOculto.exe`, la borra (`schtasks /Delete`, sin admin) junto con ese lanzador. Si la tarea apunta a otra cosa, no se toca y se avisa.

### Lo que sigue siendo NO SÉ

**Resultado de U1 (I8, 2026-12-10): U1 (Windows Sandbox) no se corrió;** es opcional (C2 del plan). Los NO SÉ que iba a responder (el aviso "¿Permitir acceso?" del paso 4 y los pasos 3 a 9: bandeja sin consola, Abrir panel, Emparejar, segunda apertura, Ver log, Detener/Iniciar/Reiniciar) se responden en **U2** (pasos 8 a 14), en el PC. Instalar, actualizar y desinstalar (archivos del programa, clave Run, accesos, las dos reglas de firewall con sus campos, regla vieja borrada y datos intactos por SHA256) quedaron probados por el job "instalar" del CI (I7b), en `windows-latest` con datos ficticios. Lo que ese job no cubre: la bandeja y node no arrancan ahí, el runner corre como administrador (no prueba el UAC ni "0 UAC al actualizar") y no hay iPad.

- Si la regla de bloqueo suprime el aviso de firewall de Windows en red pública (U2, paso 9; U1 en Sandbox pasó a opcional).
- Si `SILENT_BREAKAWAY_OK` en el Job de la bandeja, junto con el Job anidado de libuv, deja fuera de verdad a las apps que abre el deck (prueba manual en el PC, U2: OBS sigue abierto tras Salir).
- Si `windows-latest` trae Inno Setup instalado (el CI de I6 solo informa si lo trae; desde I7b el job "instalar" instala Inno Setup 7 de versión fija y no depende de eso).
- Si Windows Sandbox está activado en el PC de Luis (activarlo pide admin y reinicio: lo hace Luis, ver U1, que es opcional).
- Límite conocido (C10 del plan, no se arregla ahora): con varias unidades de red colgadas se pueden llenar los 4 hilos de libuv (`statfs` + lecturas de `.url`), y eso traba también otras lecturas de disco y DNS. Se arregla en Métricas M1 con un tope global: máximo 2 operaciones de disco de red pendientes en total; el resto responde `null` o "La unidad no responde".
- Si los verificadores A y B del plan original corrieron: no hay commits suyos en el historial. El verificador del servidor (V-S) cubre desde `8eb7bf6` para cerrar ese hueco.
