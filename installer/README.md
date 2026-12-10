# installer/

Todo lo que hace falta para construir el instalador de Windows de MiniDeck
(ver `docs/adr/001-empaquetado-windows.md` y `docs/plan-instalador.md`).
Nada construido entra al repo: `installer/Output/`, `installer/.cache/` y los
`.ico` están en `.gitignore`, y el workflow `binarios.yml` lo vuelve a comprobar.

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
  nodejs.org) e `INNO_MAJOR` (Inno Setup 7).
- `construir.mjs`: el build (ver "Construir", abajo).
- `MiniDeck.iss`: el instalador (Inno Setup 7.1 o posterior). Ver "El instalador", abajo.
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

## El instalador (`MiniDeck.iss`)

Se construye con `node installer/construir.mjs` (hace falta Inno Setup 7.1 o
posterior: ver U0 en `docs/plan-instalador.md`). Sale
`installer\Output\MiniDeck-Setup.exe`, que nunca entra al repo ni se sube a
ningún lado. Qué hace al instalar (sin pedir admin, en
`%LOCALAPPDATA%\Programs\MiniDeck`):

1. Si ya hay un MiniDeck instalado, lo cierra con `MiniDeck.exe --salir`. Si no
   se cierra en 15 s, pide cerrarlo desde la bandeja. (Si la bandeja ya
   estaba abierta al abrir el instalador, Inno lo pide antes, por `AppMutex`.)
2. Copia `dist\MiniDeck`, crea los accesos de Inicio (y del escritorio, con su
   casilla) y, con la casilla "Abrir MiniDeck al iniciar sesión", el valor
   `MiniDeck` de `HKCU\...\CurrentVersion\Run`. Al actualizar sin esa casilla,
   quita el valor que hubiera.
3. **Migración** (página "¿Ya usabas MiniDeck desde el repo?", desmarcada por
   defecto): si se marca y se elige la carpeta `server` del repo (tiene que
   tener `config.local.json` y `src\index.ts`; no se leen), corre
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
