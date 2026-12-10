# installer/

Todo lo que hace falta para construir el instalador de Windows de MiniDeck
(ver `docs/adr/001-empaquetado-windows.md` y `docs/plan-instalador.md`).
Nada construido entra al repo: `installer/Output/`, `installer/.cache/` y los
`.ico` están en `.gitignore`, y el workflow `binarios.yml` lo vuelve a comprobar.

## Instalar MiniDeck en Windows

MiniDeck queda como una app normal: ícono en Inicio (y en el escritorio),
ícono en la bandeja, arranque al iniciar sesión, sin consola y con su propio
node. Se instala solo para tu usuario y no pide admin, salvo un UAC opcional
para el firewall.

| Qué | Dónde |
|---|---|
| Programa | `%LOCALAPPDATA%\Programs\MiniDeck\` |
| Datos (token del iPad, botones, OBS, imágenes) | `%APPDATA%\MiniDeck\` |
| Log | `%APPDATA%\MiniDeck\logs\minideck.log` |

### Paso a paso

1. **Herramientas para construir** (una vez): node 26.14.0 con su npm e
   Inno Setup 7.1 o posterior (`winget install --id JRSoftware.InnoSetup -e`).
2. **Si ya usabas MiniDeck desde el repo**, detenlo: en la carpeta `server`
   del repo, `npm run autostart:stop`. El instalador nunca lo detiene por su
   cuenta.
3. **Construir**, en la raíz del repo: `node installer/construir.mjs`. Termina
   con la ruta `installer\Output\MiniDeck-Setup.exe` y su SHA256 (ver
   [Construir](#construir)).
4. **Ejecutar** `installer\Output\MiniDeck-Setup.exe`. El asistente está en
   español.
5. **Migrar** (página "¿Ya usabas MiniDeck desde el repo?"): marca la casilla
   y elige la carpeta `server` del repo. Copia el token, los botones, OBS y las
   imágenes sin tocar el original: el iPad **no** se vuelve a emparejar.
   Después retira la tarea programada **MiniDeck** del modo repo. Si es tu
   primera vez con MiniDeck, déjala sin marcar.
6. **Tareas** (las tres vienen marcadas): acceso en el escritorio, "Abrir
   MiniDeck al iniciar sesión" y "Abrir el puerto para el iPad en redes
   privadas". Esta última pide **un UAC** (ver [Firewall](#firewall)).
7. Si tu red está como **Pública**, el instalador lo avisa (ver
   [Red Pública](#red-pública-el-ipad-no-conecta)).
8. Al terminar, con "Abrir MiniDeck" marcada, aparece el ícono en la bandeja
   (sin ventana de consola). Clic derecho: **Abrir panel**, **Emparejar iPad**,
   **Reiniciar**, **Detener** (o **Iniciar**), **Ver log** y **Salir**. Doble
   clic abre el panel.
9. **Sin migración**: menú de la bandeja → **Emparejar iPad** muestra un código
   de 6 dígitos; en el iPad, **+** con la IP del PC, el puerto `47800` y el
   código.

**Actualizar**: construye otra vez y ejecuta el instalador nuevo encima. Cierra
la bandeja solo (`MiniDeck.exe --salir`), no pide UAC si las reglas del
firewall ya están, y los datos no se tocan.

### ffmpeg (no se incluye)

El espejo de pantalla necesita ffmpeg, que **no viene en el instalador** (los
builds habituales para Windows son GPL). Sin ffmpeg, todo lo demás funciona y
el iPad muestra "Falta ffmpeg en el equipo". Dos formas:

- Instalarlo en el PATH: `winget install Gyan.FFmpeg`. La bandeja hereda el
  PATH de cuando arrancó: después de instalarlo, cierra sesión y vuelve a
  entrar (o **Salir** y abrir MiniDeck desde Inicio).
- O apuntar a un `ffmpeg.exe` concreto en `%APPDATA%\MiniDeck\config.local.json`
  (por ejemplo `"screen": { "ffmpegPath": "D:\\herramientas\\ffmpeg\\bin\\ffmpeg.exe" }`)
  y luego bandeja → **Reiniciar**. No copies ni compartas ese archivo: lleva el
  token del iPad.

Requisitos del build de ffmpeg (filtro `ddagrab`, NVENC para H.264): ver
[Espejo de pantalla](../server/README.md#espejo-de-pantalla).

### Red Pública: el iPad no conecta

La regla de firewall que crea el instalador permite el puerto **solo en redes
privadas**, y otra regla bloquea a MiniDeck en redes públicas y de dominio. Si
Windows tiene tu red marcada como **Pública**, el iPad no conecta y no hay otro
síntoma. El instalador lo avisa, y la bandeja también (una vez por arranque).

Si es la red de tu casa, márcala como Privada: **Configuración → Red e
Internet → (tu red) → Tipo de perfil de red → Privada**. Compruébalo con
`Get-NetConnectionProfile` (columna `NetworkCategory`: `Private`) o con
`MiniDeck.exe --red` (dice `privada`, `publica`, `dominio` o `desconocida`).
Nadie cambia el perfil por ti. En un café o un aeropuerto, déjala Pública: ahí
"subred local" son todos los desconocidos de ese Wi-Fi.

### SmartScreen

- **Construido en el mismo PC** (lo normal): el instalador no tiene la marca de
  descarga y SmartScreen no aparece.
- **Copiado desde otra carpeta compartida, de un pendrive o descargado**: puede
  aparecer "Windows protegió su PC". Si lo construiste tú, **Más información →
  Ejecutar de todas formas**. El instalador y `MiniDeck.exe` no están firmados.
  Si un antivirus marca `MiniDeck.exe` (se compila en el PC con el `csc.exe` de
  Windows), es un falso positivo: repórtalo al antivirus; no lo desactives.

### Logs

- **MiniDeck**: `%APPDATA%\MiniDeck\logs\minideck.log` (bandeja → **Ver log**
  lo abre en el Bloc de notas). Rota a los 5 MB (`minideck.log.1` y `.2`), va
  en UTF-8 con BOM y **nunca** lleva el token del iPad, el del panel ni la URL
  del panel: aparecen como `[oculto]`. Ahí también quedan los relanzamientos de
  node que hace la bandeja.
- **Instalación**: `Setup Log <fecha> #<n>.txt` en `%TEMP%` (cada paso, también
  la migración).

### Firewall

Con la casilla "Abrir el puerto para el iPad en redes privadas", el instalador
pide un UAC y corre `MiniDeck.exe --firewall instalar`, que:

| Regla | Qué hace |
|---|---|
| `MiniDeck` (la vieja, del README del servidor) | Se **borra** |
| `MiniDeck iPad` | Permite entrada TCP al puerto 47800, solo para `runtime\node.exe` de MiniDeck, solo desde la subred local y solo en perfil **Privado** |
| `MiniDeck bloqueo red publica` | Bloquea toda entrada a ese mismo `node.exe` en perfiles **Público** y **Dominio** |

No toca las reglas que Windows haya creado para otro node (el de desarrollo).
Al actualizar no pide UAC si las dos reglas ya están. Si rechazaste el UAC, el
instalador sigue y te da el comando para hacerlo después (Símbolo del sistema
**como administrador**):

```
"%LOCALAPPDATA%\Programs\MiniDeck\MiniDeck.exe" --firewall instalar
```

Ver las reglas: `netsh advfirewall firewall show rule name="MiniDeck iPad" verbose`.
**Quitarlas a mano** (Símbolo del sistema como administrador):

```
netsh advfirewall firewall delete rule name="MiniDeck iPad"
netsh advfirewall firewall delete rule name="MiniDeck bloqueo red publica"
```

Las reglas son solo para el puerto 47800: si cambias `port` en la config, el
log lo avisa y el iPad no conectará.

### Licencias de terceros

MiniDeck incluye node y las dependencias de producción del servidor. Sus
licencias están en `%LOCALAPPDATA%\Programs\MiniDeck\LICENCIAS\`: `LEEME.txt`
con la lista (paquete, versión, licencia y archivo), `node.txt`, `icons.txt`
(el set de íconos) y un archivo por paquete. ffmpeg no se incluye.

### Desinstalar

**Configuración → Aplicaciones → MiniDeck → Desinstalar** (o Inicio →
MiniDeck, clic derecho → Desinstalar).

1. Cierra MiniDeck (`--salir`). Si no se cierra solo, pide cerrarlo desde la
   bandeja (clic derecho, **Salir**) y no sigue.
2. Pregunta "¿Borrar también tu configuración y el emparejamiento del iPad?".
   **No** es lo recomendado y lo que pasa por defecto.
3. Si las reglas del firewall siguen, pide un UAC para quitarlas (opcional; si
   lo rechazas, te da los dos comandos de arriba).
4. Borra el programa, los accesos de Inicio y escritorio, el valor `MiniDeck`
   del arranque con la sesión y la entrada de Aplicaciones.

**Qué se conserva**: con **No**, toda la carpeta `%APPDATA%\MiniDeck\` (token,
botones, OBS, imágenes y logs); al reinstalar, el iPad sigue emparejado. Con
**Sí**, se borran solo los archivos de MiniDeck de esa carpeta (lo ajeno queda)
y la carpeta, si queda vacía. El repo y su `server/config.local.json` nunca se
tocan.

## Contenido

- `icono/minideck.svg`: ícono propio de MiniDeck (un cuadrado con cuatro teclas,
  una de acento). Solo usa `<rect>` y `<circle>` con rellenos planos.
- `icono/generar-ico.mjs`: genera el `.ico` desde el SVG, sin dependencias.
- `bandeja/MiniDeck.cs`: la bandeja `MiniDeck.exe` (C# 5): ícono con menú,
  lanza y relanza node, `--salir`, `--firewall`, `--red` y `--autoprueba`
  (solo para las pruebas). Los modos están en el comentario del principio.
- `bandeja/compilar.mjs`: la compila con el `csc.exe` del .NET Framework 4.x
  (`node installer/bandeja/compilar.mjs <MiniDeck.ico> <salida\MiniDeck.exe>`).
- `versiones.mjs`: herramientas fijadas: node `NODE_VERSION` con el SHA256 de
  su zip oficial (`NODE_ZIP_SHA256`, copiado una vez de `SHASUMS256.txt` de
  nodejs.org), `INNO_MAJOR` (Inno Setup 7) y el Inno Setup que instala el CI
  (`INNO_VERSION`, `INNO_SETUP_URL`, `INNO_SETUP_SHA256`).
- `construir.mjs`: el build (ver "Construir", abajo).
- `MiniDeck.iss`: el instalador (Inno Setup 7.1 o posterior). Ver "El instalador", abajo.
- `ci/prueba-instalacion.ps1`: la prueba de instalación del job "instalar"
  (solo corre en el runner de CI; ver abajo).
- `sandbox/crear-wsb.mjs`: arma el archivo de Windows Sandbox para probar el
  instalador (ver "Probar en Windows Sandbox", abajo).
- `test/`: pruebas de esta carpeta, con el runner de node. Las de la bandeja
  arman una instalación de prueba en una carpeta temporal con un node falso
  y solo corren `MiniDeck.exe` con `--autoprueba`, `--firewall plan|estado`
  (fuera de `Programs\MiniDeck`, así nunca corre netsh) y `--red`. Las del
  build (`construir.test.mjs`) no bajan nada ni corren npm, node ni ISCC: usan
  descargas, búsquedas y consultas falsas, y zip y carpetas armados por la prueba.
  Las del instalador (`instalador.test.mjs`) leen `MiniDeck.iss` como texto:
  nunca lo compilan ni lo ejecutan.

## Construir

Desde la raíz del repo, con el node de desarrollo (26.14.0) y su npm. No hace
falta `npm ci` en `server/`: el build instala sus propias dependencias en `app\`.

```
node installer/construir.mjs              # dist\MiniDeck y, si existe MiniDeck.iss, el instalador
node installer/construir.mjs --sin-iscc   # solo dist\MiniDeck (lo que corre el CI)
```

Qué hace, en orden (cualquier fallo corta el build con un mensaje sin rutas
del usuario; si se corta a medias, `dist\MiniDeck` no sirve: se vuelve a correr):

1. **ISCC** (sin `--sin-iscc`): busca `ISCC.exe` en la variable `ISCC`,
   `%ProgramFiles%\Inno Setup 7\`, `%ProgramFiles(x86)%\Inno Setup 7\` y
   `%LOCALAPPDATA%\Programs\Inno Setup 7\`. Corre `ISCC --version` (ISCC 7 no
   imprime "Inno Setup 7.x" en `/?`, solo en `--version` dice `7.x.y`), exige 7.x
   y anota la versión ("Inno Setup 7.1.1"). Se hace primero para fallar rápido.
2. **`dist\MiniDeck`**: borra y crea solo esa carpeta. Se niega si `dist\` o
   `dist\MiniDeck` son un enlace o quedan fuera del repo; un enlace de adentro
   se quita sin seguirlo.
3. **node**: usa `installer\.cache\node-v26.14.0-win-x64.zip` si su SHA256 calza
   con `versiones.mjs`; si no está (o está corrupto: se borra), lo baja de
   `https://nodejs.org` (solo de ahí) a un `.part`, lo verifica y recién
   entonces lo deja con su nombre. Si el SHA256 no calza, borra la descarga y
   falla. Del zip saca solo `node.exe` (a `runtime\`) y `LICENSE` (a
   `LICENCIAS\node.txt`) con un lector de zip propio que busca esos dos nombres
   exactos (ninguna otra entrada, con `../` o lo que sea, se escribe) y
   comprueba tamaño y CRC32.
4. **`app\`**: copia `server\src\**`, `package.json`, `package-lock.json`,
   `buttons.example.json` y `obs.example.json` (un enlace es un error) y corre
   `npm ci --omit=dev --ignore-scripts` dentro de `app\` con el npm del node de
   desarrollo.
5. **`icons\`**: `index.json`, `*.svg` y `LICENSE` de `icons\` del repo
   (`server/src/icons.ts` los busca en `app\..\icons`).
6. **`MiniDeck.ico`** con `icono/generar-ico.mjs` y **`MiniDeck.exe`** con
   `bandeja/compilar.mjs`.
7. **`LICENCIAS\`**: la licencia de cada paquete de `app\node_modules`
   (`<paquete>-<versión>.txt`, con `@scope/x` como `@scope__x`), la del set de
   íconos (`icons.txt`) y `LEEME.txt` con la lista (paquete, versión, licencia,
   archivo). Un paquete sin archivo de licencia queda en la lista con su campo
   `license` y la nota "(el paquete no trae archivo de licencia)".
8. **Revisión de contenido**: recorre `dist\MiniDeck` y falla si hay algo fuera
   de la lista blanca del punto 6 del plan o de la lista "nunca entra":
   archivos o carpetas `*.local.*`, `*.bak.json`, `.env*`; carpetas `logs\`,
   `iconos\`, `.stryker-tmp\` (en cualquier lado); `test\`, `tools\`,
   `reports\`, `ios\`, `docs\` (fuera de `app\node_modules`: dentro son parte
   de paquetes de producción, p. ej. `@jitsi/robotjs` trae `test\`);
   `vitest`, `@vitest`, `typescript`, `@stryker-mutator`; y cualquier enlace.
9. **Humo**, con `runtime\node.exe`: `import('@jitsi/robotjs')` desde `app\`; y
   `app\src\index.ts --bandeja --solo-local --data-dir <temporal>` con un
   `config.local.json` de prueba (token aleatorio que se tira, `port` y
   `panelPort` libres por encima de 50000, solo en 127.0.0.1: no abre el 47800
   ni muestra el aviso del firewall). Espera `panel-url.local.json` (máx. 20 s),
   cierra stdin, exige salida 0 y borra la carpeta temporal. Solo cierra el
   proceso que creó. Después repite la revisión de contenido.
10. **Instalador** (sin `--sin-iscc`): compila `installer\MiniDeck.iss` con
    `ISCC /DAppVersion=<x.y.z> installer\MiniDeck.iss` (la versión sale de
    `server\package.json` y tiene que ser `x.y.z`; sin `/DAppVersion` el `.iss`
    no compila) e imprime la ruta relativa y el SHA256 de
    `installer\Output\MiniDeck-Setup.exe`. El build **no** ejecuta el instalador.

El workflow `instalador.yml` (windows-latest) corre las pruebas y el build con
`--sin-iscc`, e informa si el runner trae Inno Setup. Nunca sube artefactos.

## Prueba de instalación en CI (job "instalar")

El job "instalar" de `instalador.yml` (windows-latest, `contents: read`, sin
artefactos ni caché: el instalador nunca sale del runner) instala, actualiza y
desinstala `MiniDeck-Setup.exe` de verdad en el runner:

1. Instala Inno Setup con versión fija: el instalador oficial que enlaza
   jrsoftware.org (`INNO_VERSION`, `INNO_SETUP_URL` e `INNO_SETUP_SHA256` de
   `versiones.mjs`, repetidas en el `env:` del job; una prueba exige que sean
   iguales). Falla si el SHA256 o la firma no calzan, si `ISCC /?` no dice
   "Inno Setup 7" o si `ISCC --version` no dice exactamente `INNO_VERSION`.
2. `node installer/construir.mjs` completo (con ese ISCC, por la variable `ISCC`).
3. `pwsh -File installer/ci/prueba-instalacion.ps1`, que:
   - crea datos **ficticios** en `%APPDATA%\MiniDeck` (`config.local.json` con
     un token aleatorio que nunca se imprime, `buttons.local.json` mínimo e
     `iconos\<sha256>.png`), anota sus SHA256 y crea la regla vieja `MiniDeck`;
   - instala con `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART
     /TASKS="desktopicon,inicio,firewall"` y comprueba: archivos del programa,
     valor `MiniDeck` de `Run`, accesos de Inicio y escritorio, entrada de
     Aplicaciones, las reglas `MiniDeck iPad` y `MiniDeck bloqueo red publica`
     con sus campos exactos (punto 4 del plan), que la regla vieja ya no está y
     que los datos tienen los mismos SHA256;
   - reinstala encima (actualizar) y repite los chequeos;
   - desinstala con `unins000.exe /VERYSILENT /SUPPRESSMSGBOXES` (espera hasta
     60 s a que se vaya la carpeta) y comprueba que no quedan programa, `Run`,
     accesos, entrada de Aplicaciones ni reglas, y que los datos siguen iguales;
   - imprime `PASA <chequeo>` o `FALLA <chequeo>: <motivo>` por cada uno; un
     chequeo esperado que no corrió es FALLA; con alguna FALLA sale con 1 (job
     rojo). Si se corta a mitad, igual desinstala. Comprueba también que los
     logs de Inno no contienen el token (y solo entonces los vuelca, si falló).
   - No arranca la bandeja ni node, no abre el puerto y no hace pedidos de red.

**El script solo corre en el runner de CI.** Su primera instrucción sale con 1
sin tocar nada si `GITHUB_ACTIONS` no es `true` o `RUNNER_OS` no es `Windows`,
y la segunda se niega si ya hay datos de MiniDeck, un MiniDeck instalado o el
valor `Run` (un runner nuevo no tiene nada de eso). No se corre en un PC: para
ver el resultado, push a la rama y `gh run list` / `gh run view`. Las pruebas
de `test/prueba-instalacion.test.mjs` lo leen como texto y nunca lo ejecutan.

## El instalador (`MiniDeck.iss`)

Se construye con `node installer/construir.mjs` (hace falta Inno Setup 7.1 o
posterior: ver U0 en `docs/plan-instalador.md`). Sale
`installer\Output\MiniDeck-Setup.exe`, que nunca entra al repo ni se sube a
ningún lado. Qué hace al instalar (sin pedir admin, en
`%LOCALAPPDATA%\Programs\MiniDeck`):

1. Si ya hay un MiniDeck instalado, lo cierra con `MiniDeck.exe --salir`. Si no
   se cierra en 15 s, pide cerrarlo desde la bandeja y no sigue. Es el único
   mecanismo: el `.iss` no usa `AppMutex` (corrección C11 del plan).
2. Copia `dist\MiniDeck`, crea los accesos de Inicio (y del escritorio, con su
   casilla) y, con la casilla "Abrir MiniDeck al iniciar sesión", el valor
   `MiniDeck` de `HKCU\...\CurrentVersion\Run`. Al actualizar sin esa casilla,
   quita el valor que hubiera.
3. **Migración** (dos páginas: "¿Ya usabas MiniDeck desde el repo?", con la
   casilla desmarcada por defecto, y después la de la carpeta, que solo
   aparece con la casilla marcada; en `/SILENT` y `/VERYSILENT` la casilla
   vale desmarcada y no se migra): si se marca y se elige la carpeta `server`
   del repo (tiene que tener `config.local.json` y `src\index.ts`; no se
   leen), corre
   `--migrate-from` con el node instalado **antes** de cualquier primer
   arranque. 0 o 3: sigue y retira la tarea **MiniDeck** del modo repo
   (`autostart.ts remove --solo-la-de-minideck`; avisa si no pudo o si la
   tarea no era de MiniDeck). 5: "Detén el MiniDeck del repo…" con Reintentar
   o Cancelar. Cualquier otro resultado (o Cancelar): no se migra, MiniDeck no
   se abre al terminar y se quita el valor `Run`, para que nunca arranque sin
   migrar y cree un emparejamiento nuevo. Para migrar después, se vuelve a
   correr el instalador.
4. **Firewall** (casilla "Abrir el puerto para el iPad en redes privadas"):
   `MiniDeck.exe --firewall estado`; si las dos reglas no están, pide un UAC
   y corre `MiniDeck.exe --firewall instalar`. Si se rechaza o falla, avisa con
   el comando para hacerlo después y sigue. Después, si `MiniDeck.exe --red`
   dice `publica`, avisa que el iPad no podrá conectar hasta marcar la red como
   Privada.
5. "Abrir MiniDeck" al terminar (marcada; no en `/SILENT` ni `/VERYSILENT`).

Al desinstalar: `MiniDeck.exe --salir`; después pregunta "¿Borrar también tu
configuración y el emparejamiento del iPad?" (**No** por defecto; en
silencioso, No). Con Sí corre `--borrar-datos` con el node instalado (solo
archivos de MiniDeck; lo ajeno queda) y muestra el resultado. Si las reglas de
firewall siguen, pide un UAC para `--firewall quitar` (si se rechaza, avisa
con los dos comandos de `netsh` para quitarlas a mano). Inno borra el programa,
los accesos y el valor `Run`. La carpeta de datos (`%APPDATA%\MiniDeck`) nunca
se borra desde el `.iss`.

El log de cada instalación (`Setup Log <fecha> #<n>.txt` en `%TEMP%`) guarda lo
que dijo cada paso, incluida la migración.

## Probar en Windows Sandbox

Hace falta Windows Sandbox activado (lo activa Luis: pide admin y reinicio;
ver U1 en `docs/plan-instalador.md`, que es opcional).

```
node installer/construir.mjs
node installer/sandbox/crear-wsb.mjs
```

`crear-wsb.mjs` escribe `installer\Output\MiniDeck.wsb` (ignorado por git:
lleva la ruta del PC). Comparte `installer\Output` con el Sandbox en **solo
lectura**, con red y sin `LogonCommand` (dentro no se ejecuta nada solo).
Doble clic en el `.wsb` abre el Sandbox; ahí, `MiniDeck-Setup.exe` está en la
carpeta compartida del escritorio y se instala a mano. Al cerrar el Sandbox
se pierde todo lo que pasó adentro.

## Pruebas

Desde la raíz del repo, sin instalar nada:

```
node --test installer/test/
```

## Generar el ícono

```
node installer/icono/generar-ico.mjs <salida.ico>
```

Escribe un `.ico` con imágenes PNG de 16, 20, 24, 32, 40, 48, 64 y 256 px.
Dos corridas con el mismo node dan los mismos bytes. El `.ico` no se versiona:
lo genera el build cada vez.

El generador solo entiende un subconjunto de SVG: un `<svg>` con
`viewBox="0 0 256 256"` y, dentro, `<rect>` (`x`, `y`, `width`, `height`, `rx`)
y `<circle>` (`cx`, `cy`, `r`) autocerrados, con `fill` obligatorio y `stroke`
y `stroke-width` opcionales; los colores van como `#RRGGBB`. Se permiten
comentarios. Cualquier otro elemento o atributo da un error con su nombre, así
que si el diseño crece hay que ampliar el generador (y sus pruebas).
