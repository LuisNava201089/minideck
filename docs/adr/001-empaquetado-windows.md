# ADR-001: Empaquetado Windows de MiniDeck

Estado: aceptado (plan). Nada de esto está implementado todavía; las sesiones del final dicen en qué orden se hace.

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
  | 1 | Error; los mensajes nunca llevan rutas ni contenido de archivos |

  **Para S7:** el instalador trata 0 y 3 como éxito. Cualquier otro código (incluido un crash de node) es un error que impide el primer arranque.

  - Solo se copian los archivos de la lista de `src/data-files.ts`: `config`, `buttons`, `obs` y los respaldos `*.bak.json` que genera el servidor. Nunca los temporales del panel ni `buttons.example.json`. Se leen bytes y se escriben dentro de la carpeta de datos ya protegida, sin `copyFile`. `config.local.json` pasa por `writePrivateFile`.
  - Todo se escribe primero en `<destino>\.migrando\` (con fsync) y se compara byte a byte contra lo leído del origen. Después se renombra cada archivo a su lugar, `config.local.json` al último, y se borra `.migrando`.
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
