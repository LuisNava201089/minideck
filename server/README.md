# server

Servidor de MiniDeck. Corre en el PC o Mac, autentica a la app del iPad por TCP en la red local y ejecuta los botones que ella presiona. También le manda un espejo de la pantalla (solo ver), ver [Espejo de pantalla](#espejo-de-pantalla), y ofrece un [panel de configuración](#panel-de-configuración-npm-run-panel) en el navegador del propio equipo.

Probado en Windows 11 con Node 26. El código contempla macOS, pero ahí aún no se ha probado.

## Arrancar

Necesitas Node 24 o superior (ejecuta TypeScript directo, no hay paso de build).

```
cd server
npm install
npm start
```

En el **primer arranque** el servidor:

- crea `config.local.json` con un token aleatorio de 32 bytes y lo **muestra una sola vez** en la consola. Cópialo en ese momento; después no se vuelve a mostrar ni se escribe en ningún log. Si lo pierdes, está en `config.local.json`; si quieres uno nuevo, borra ese archivo y arranca otra vez.
- crea `buttons.local.json` copiando `buttons.example.json`.

Los dos archivos están ignorados por git. No los subas ni pegues su contenido en ningún lado.

`config.local.json` se crea legible solo por tu usuario: en Windows con `icacls` (se quita la herencia de permisos y queda solo tu cuenta), en macOS con modo `0600`. Si `icacls` falla, el servidor avisa por consola y arranca igual; revisa entonces los permisos del archivo a mano.

### config.local.json

| Campo | Default | Qué hace |
|---|---|---|
| `port` | `47800` | Puerto TCP donde escucha. |
| `token` | (generado) | Secreto que debe mandar el cliente. |
| `allowShell` | `false` | Solo con `true` (booleano) se permiten botones de tipo `shell`. |
| `allowScreen` | `true` | Con `false` nadie puede pedir el espejo de pantalla. Debe ser `true` o `false`; otro valor es un error al arrancar. |
| `screen` | `{ "fps": 15, "quality": 80, "ffmpegPath": "ffmpeg" }` | Ajustes del espejo: `fps` (1 a 30) y `quality` (1 a 100) del JPEG, y el ejecutable de ffmpeg (un nombre del PATH o una ruta). Todos opcionales. |
| `panel` | `true` | Con `false` no se abre el [panel de configuración](#panel-de-configuración-npm-run-panel). Debe ser `true` o `false`. |
| `panelPort` | `47801` | Puerto del panel, siempre en `127.0.0.1`. Distinto de `port` (si `port` es 47801, el panel usa 47802). |
| `screen.h264` | `{ "width": 1440, "height": 1080, "fps": 30 }` | Espejo en H.264: caja de salida (lados pares, de 160 a 4096), `fps` (1 a 60) y, opcional, `bitrateKbps` (1000 a 30000). Sin `bitrateKbps` son 8000 hasta 30 fps y 12000 por encima. |

Si el puerto está ocupado, el servidor lo dice y termina; cambia `port` o cierra el otro programa.

## Firewall de Windows (solo red privada)

Windows bloquea las conexiones entrantes por defecto. Para que el iPad llegue al servidor hay que abrir el puerto **solo en redes privadas**. En una PowerShell **como administrador**:

```powershell
New-NetFirewallRule -DisplayName "MiniDeck" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 47800 -Profile Private
```

- Si cambiaste `port`, usa ese número.
- La regla solo aplica si tu red está marcada como privada. Compruébalo con `Get-NetConnectionProfile` (columna `NetworkCategory`). En una red pública (café, aeropuerto) el puerto sigue cerrado, que es lo que se quiere.
- Si Windows muestra el aviso "¿Permitir que Node.js se comunique en estas redes?", marca solo **Redes privadas**.
- Para quitar la regla: `Remove-NetFirewallRule -DisplayName "MiniDeck"`.

Además, el propio servidor corta cualquier conexión cuya IP de origen no sea privada (10.x, 172.16–31.x, 192.168.x o 127.x).

## Editar los botones

Lo más cómodo es el [panel de configuración](#panel-de-configuración-npm-run-panel): los cambios llegan al iPad al guardar, sin reiniciar. También puedes editar `buttons.local.json` a mano y reiniciar el servidor; si el archivo tiene un error, el servidor no arranca y dice qué botón está mal.

```json
{
  "version": 2,
  "profiles": [
    {
      "id": "general",
      "name": "General",
      "buttons": [
        { "id": "copiar", "label": "Copiar", "color": "#3B82F6", "action": { "type": "hotkey", "keys": ["ctrl", "c"] } },
        { "id": "juegos", "label": "Juegos", "color": "#7C3AED", "type": "folder", "buttons": [] }
      ]
    }
  ]
}
```

- De 1 a 16 perfiles, cada uno con `id`, `name` y `buttons`. En total, hasta 256 botones.
- **Carpetas:** un botón con `"type": "folder"` y su lista `buttons`, sin `action`. Hasta 3 niveles.
- **Migración:** un archivo de la versión 1 (`{ "buttons": [...] }`) se convierte solo al arrancar: su lista pasa al perfil "General" y el original queda en `buttons.local.v1.bak.json` (ignorado por git; nunca se pisa un respaldo anterior). Si el v1 tiene errores no se toca.

| Campo | Regla |
|---|---|
| `id` | Único en todo el archivo. Solo minúsculas, números, `_` y `-` (1 a 64 caracteres). |
| `label` | Texto del botón, 1 a 64 caracteres. |
| `color` | `#RRGGBB`. |
| `icon` | Opcional: un nombre de `icons/index.json` (set Lucide, ver `icons/README.md`). Sin él, el ícono por defecto de la acción. Al guardar (panel o `/api/test`) un nombre fuera del set da error; si el archivo ya lo trae, el servidor arranca igual, usa el por defecto y avisa en consola. El welcome manda `icon` ya resuelto en cada botón y carpeta. |
| `iconImage` | Opcional: el sha256 (64 hex minúsculas) de una imagen PNG guardada en `iconos/` de la carpeta de datos. Lo escribe el panel; ver [Imágenes de los botones](#imágenes-de-los-botones). Si existe, el iPad la muestra en lugar de `icon`. Al guardar tiene que existir; si el archivo trae una que falta, el servidor arranca igual, usa `icon` y avisa en consola. |
| `action` | Uno de los tipos de abajo (las carpetas no llevan). |

Tipos de `action`:

| `type` | Campos | Ejemplo |
|---|---|---|
| `hotkey` | `keys`: de 1 a 5 teclas. Todas menos la última deben ser modificadores. | `{ "type": "hotkey", "keys": ["ctrl", "shift", "s"] }` |
| `open` | `target`: app, archivo o carpeta. Opcional `admin: true`: pide elevación (solo Windows). | `{ "type": "open", "target": "notepad" }` |
| `url` | `url`: solo `http://`, `https://` o `steam://` (sin espacios ni comillas). | `{ "type": "url", "url": "https://example.com/" }` |
| `media` | `key`: `playpause`, `next`, `prev`, `volup`, `voldown` o `mute`. | `{ "type": "media", "key": "volup" }` |
| `shell` | `cmd`: comando a ejecutar. Requiere `allowShell: true`. | `{ "type": "shell", "cmd": "echo hola" }` |
| `multi` | `steps`: de 1 a 20 pasos; cada uno es una acción de arriba o `{ "wait": ms }` (1 a 10000). Sin `multi` dentro. | `{ "type": "multi", "steps": [{ "type": "open", "target": "notepad" }, { "wait": 1000 }] }` |
| `obs` | `op` (ver [OBS](#obs)). `scene` lleva `name`; `mute-toggle` lleva `input`. | `{ "type": "obs", "op": "stream-toggle" }` |

Teclas de `hotkey`:

- Modificadores: `ctrl`, `alt`, `shift`, `win` (en Mac: `cmd`; `option` equivale a `alt`).
- Teclas: letras `a`–`z`, números `0`–`9`, `f1`–`f24`, `enter`, `tab`, `esc`, `space`, `backspace`, `delete`, `insert`, `home`, `end`, `pageup`, `pagedown`, `up`, `down`, `left`, `right`, `printscreen`, `capslock`.

### Botones de administrador

> **Advertencia: si el UAC de Windows está desactivado, un botón con `admin: true` eleva sin preguntar.** Cualquiera que tenga el token podrá abrir ese programa como administrador. No lo uses con el UAC desactivado.

- Con el UAC activo, el aviso aparece en el PC y lo aceptas o rechazas allí. El servidor no intenta saltarlo.
- `ok` significa que se pidió la elevación, no que la aceptaste.
- Cada intento deja una línea en el log con el id del botón y la IP del cliente, sin rutas.

### Multi-acción

- Los pasos van en orden y se detiene en el primero que falla.
- Mientras corre, los demás botones siguen funcionando. Solo hay una multi a la vez en todo el servidor: otra responde `busy`.
- Si la conexión que la pidió se corta, los pasos que faltan se cancelan.

Cosas a tener en cuenta:

- **Las teclas van a la ventana que tenga el foco**, igual que si las pulsaras tú.
- **Los atajos dependen del idioma de cada programa.** En el Bloc de notas en español, `ctrl`+`a` es *Abrir* y seleccionar todo es `ctrl`+`e`. Prueba cada atajo a mano antes de ponerlo en un botón.
- **Apps que corren como administrador no reciben las teclas.** Windows las descarta en silencio (protección UIPI), así que el botón responde "ok" aunque no haya pasado nada. No corras el servidor como administrador para saltarte esto.
- Si `target` es una ruta con letra de unidad (o que empieza con `/` en macOS) y no existe, el botón responde `not_found`. Un `.exe` con ruta se abre desde su propia carpeta.
- `open` en Windows acepta lo mismo que el cuadro *Ejecutar* (Win+R): un nombre de app, una ruta a un archivo o una carpeta. En macOS, un texto sin `/` se trata como nombre de app.
- **`shell` es peligroso**: cualquiera que tenga el token puede disparar ese comando. Por eso viene deshabilitado; con `allowShell` en `false` el botón responde con error y no ejecuta nada.

## OBS

MiniDeck puede manejar OBS Studio por **obs-websocket v5** (viene con OBS 28 o superior). Es opcional: sin `obs.local.json` el módulo queda apagado y los botones de OBS responden `obs_off`.

1. En OBS: **Herramientas → Ajustes del servidor WebSocket**. Activa el servidor, deja el puerto 4455 y activa la autenticación.
2. Copia `obs.example.json` a `obs.local.json` (ignorado por git) y pon la contraseña de OBS:

```json
{ "host": "127.0.0.1", "port": 4455, "password": "la-de-obs" }
```

`host` y `port` son opcionales (por defecto `127.0.0.1` y `4455`). Sin `password` se conecta sin autenticación.

- **La contraseña nunca sale del servidor**: no va a la consola, ni a los errores, ni al iPad. Si el archivo está mal escrito, el aviso dice qué campo falla pero no muestra su contenido.
- OBS puede abrirse **después** que el servidor, o cerrarse y volver: el servidor reintenta solo con espera creciente (1 s, 2 s, 4 s… hasta 30 s). Avisa una vez por consola, no en cada intento.
- Con la contraseña equivocada avisa una vez ("OBS rechazó la contraseña…") y reintenta cada 30 s. Si la corriges en OBS, entra solo; si la corriges en `obs.local.json`, reinicia el servidor.

### Botones de OBS

| `op` | Qué hace |
|---|---|
| `stream-start`, `stream-stop`, `stream-toggle` | Transmisión. |
| `record-start`, `record-stop`, `record-toggle` | Grabación. |
| `record-pause`, `record-resume`, `record-pause-toggle` | Pausa de la grabación. |
| `scene` + `name` | Pone esa escena. |
| `mute-toggle` + `input` | Mutea o desmutea un input de audio. |

- `input` puede ser el nombre del input tal como aparece en OBS, o un alias del audio por defecto de OBS (**Ajustes → Audio**): `@mic1` (Mic/Aux), `@mic2`…`@mic4`, `@desktop1`, `@desktop2`. Con el alias el botón sigue funcionando aunque renombres el input.
- `name` e `input`: de 1 a 256 caracteres.
- **Carpeta de escenas**: un botón `{ "id": "escenas", "label": "Escenas", "color": "#7C3AED", "type": "obs-scenes" }` (sin `buttons`) se llena sola con las escenas de OBS, hasta 100.
- **Toggle doble**: mientras una salida está arrancando o deteniéndose, otro start/stop/toggle de esa salida responde `busy`. Así dos toques rápidos no la prenden y apagan.
- Iniciar algo que ya está iniciado, o detener algo detenido, responde ok sin hacer nada.
- Las acciones de OBS no hacen esperar a los demás botones: un OBS colgado no frena los atajos. Cada pedido tiene un plazo de 5 s (`obs_timeout`).
- Errores: `obs_off` (sin `obs.local.json`), `obs_disconnected` (OBS cerrado o se cayó durante la acción), `obs_timeout`, `busy`, `scene_not_found` (escena renombrada o borrada), `input_not_found`, `not_recording`, `obs_failed` (OBS rechazó el pedido).

## Micrófono del equipo

Acción `mic` con `op` `toggle`, `mute` o `unmute`, también como paso de una multi:

```json
{ "id": "mic-pc", "label": "Mic PC", "color": "#475569", "action": { "type": "mic", "op": "toggle" } }
```

- **Windows:** silencia el dispositivo de captura por defecto y, si es otro, también el de comunicaciones (Discord, Teams). El estado se lee del dispositivo por defecto, cada 2 s. Usa un `powershell.exe` auxiliar (`-EncodedCommand` y `Add-Type`) que vive mientras vive el servidor; solo se abre si hay botones `mic`. Si un antivirus o una política lo bloquea, el botón da error y el servidor sigue.
- **macOS y Linux:** no implementado (`mic_unsupported`).
- Una app que use otro micrófono elegido a mano no queda silenciada. Al cerrar el servidor el micrófono queda como esté.
- Errores del botón: `no_mic`, `mic_failed`, `mic_timeout`, `mic_unsupported`.

## Espejo de pantalla

La pestaña **Pantalla** del iPad muestra un monitor del PC. Es solo para ver: no manda toques ni teclas.

**Requisito: [ffmpeg](https://ffmpeg.org/) en el PATH** (o su ruta en `screen.ffmpegPath`), con el filtro `ddagrab` (ffmpeg 6 o superior). El servidor no lo instala. Sin ffmpeg el iPad muestra "Falta ffmpeg en el equipo" y todo lo demás sigue funcionando.

- **Solo Windows por ahora.** En macOS el servidor responde `screen_unsupported`.
- **H.264 (lo que pide la app actual):** la imagen se achica hasta caber en 1440x1080 sin deformarse (un monitor 4:3 de 2048x1536 llega entero a 1440x1080) y viaja como vídeo H.264 a 30 cuadros por segundo. Lo codifica la tarjeta gráfica con **NVENC** (`h264_nvenc`, tarjetas NVIDIA): perfil High, sin B-frames, un keyframe por segundo y bitrate variable con tope (8 Mbit/s a 30 fps; una pantalla quieta gasta bastante menos). Para 60 fps pon `"screen": { "h264": { "fps": 60 } }`.
- **JPEG (respaldo y apps anteriores):** la imagen se achica hasta caber en 1024x768 (un monitor 16:9 llega como 1024x576), a 15 cuadros por segundo salvo que cambies `screen.fps`.
- **Respaldo automático:** si NVENC no abre (no hay tarjeta NVIDIA, driver viejo, todas las sesiones ocupadas) o deja de entregar keyframes, el servidor pasa a esos clientes a JPEG y el iPad lo dice en pantalla. Al tocar **Iniciar** otra vez se vuelve a intentar H.264.
- **Un solo ffmpeg por monitor y formato**, aunque lo miren varios iPads (uno en JPEG y otro en H.264, o dos en H.264 con distinto tamaño, sí son dos procesos). Arranca con el primero que lo pide y se cierra cuando el último deja de mirar o se desconecta. Al cerrar el servidor (doble Ctrl+C, error fatal, cerrar la consola) se matan todas las capturas.
- **Monitores:** ffmpeg no sabe listarlos, así que el servidor prueba las salidas 0, 1, 2… hasta la primera que falla (unos 0,3 s por monitor) y recuerda el resultado. Se llaman "Pantalla 1", "Pantalla 2"… El botón **Actualizar monitores** del iPad vuelve a probar; úsalo después de conectar un monitor o instalar uno virtual.
- **Cliente lento:** el servidor nunca junta imágenes para un cliente. En JPEG, si la anterior todavía no salió, la nueva se descarta para ese cliente: ve menos cuadros por segundo, nunca imágenes atrasadas. En H.264 no se puede saltar un cuadro suelto: si a un cliente se le junta más de un cuarto de segundo de vídeo, se le corta y retoma en el keyframe siguiente (una pausa de hasta 1 s en vez de imagen rota).
- `fps` y `quality` del JPEG los fija quien arranca la captura de un monitor; el que se suma después recibe los mismos.

Límites conocidos:

- `ddagrab` solo ve los monitores de la **primera tarjeta gráfica**. En un equipo con dos, los conectados a la otra no aparecen.
- La captura **se corta sola** con el aviso de UAC, la pantalla de bloqueo, un cambio de resolución o un juego en pantalla completa exclusiva. El iPad avisa y hay que tocar **Iniciar** otra vez; el servidor no la relanza.
- El contenido protegido (DRM) sale en negro.
- El H.264 va en 4:2:0 y, si el monitor es más grande que la caja, escalado: el texto muy fino se ve algo más blando que en el monitor. Subir `screen.h264.width`/`height` da más nitidez solo si el iPad puede decodificar ese tamaño (si no puede, baja solo a 1280x960 y después a JPEG).
- El H.264 necesita una tarjeta NVIDIA; en otro equipo siempre se usa el respaldo JPEG.
- **La imagen viaja sin cifrar por la LAN**, igual que el token: cualquiera que tenga el token puede ver la pantalla. Si no lo quieres, pon `"allowScreen": false`.

Para medir en tu equipo cuántos cuadros entrega la captura (sin servidor ni iPad, y sin guardar ninguna imagen):

```
node tools/screen-fps.ts                          # monitor 0, 5 segundos
node tools/screen-fps.ts --monitor 1 --seconds 10
node tools/screen-fps.ts --codec h264             # H.264 a 1440x1080 y 30 fps: fps y kbit/s reales
node tools/screen-fps.ts --codec h264 --fps 60
```

## Panel de configuración (`npm run panel`)

```
cd server
npm run panel
```

Es el mismo servidor que `npm start`, y además abre el navegador en el panel. Con `npm start` el panel también se enciende: la consola muestra su URL (`http://127.0.0.1:47801/<token de sesión>/`). Si MiniDeck ya está corriendo (con `npm start` o con el [arranque con Windows](#arrancar-con-windows-sin-ventana)), `npm run panel` lo dice y sale: abre su panel con `npm run abrir-panel`.

Qué se puede hacer:

- **Perfiles:** crear, renombrar (doble clic), ordenar (arrastrar) y borrar (siempre queda al menos uno).
- **Botones:** crear, editar, duplicar, borrar, arrastrar para ordenar y "Mover a…" otro perfil o carpeta. La vista previa imita la grilla del iPad (horizontal o vertical). Campos: nombre, color, ícono (grilla con el set y "Por defecto"; la vista previa lo muestra) y el tipo de acción con su formulario: atajo (con **Grabar atajo**: aprietas la combinación), abrir (con **Examinar…**, el diálogo del sistema), web, multimedia, micrófono, OBS, multi-acción con pasos y esperas, carpeta y carpeta de escenas.
- **Peligrosos en rojo:** `shell` y `admin: true`, también dentro de multis y carpetas. Con `allowShell` en `false` no se puede agregar ni cambiar un shell; los que ya estaban se conservan (se pueden mover, renombrar o borrar).
- **Probar:** ejecuta el botón en el PC, validado antes con las mismas reglas del archivo. Si manda teclas (atajo o multimedia, solos o dentro de una multi) **el servidor** espera 3 s antes de ejecutar, para que cambies a la ventana de destino (si no, las teclas caerían en el panel); el navegador solo muestra la cuenta y su Cancelar la detiene en el servidor. Mientras una prueba espera o corre, otra responde 409. Una multi en prueba se puede detener y cuenta para "una multi a la vez", igual que las del iPad.
- **Emparejar iPad:** muestra un código de 6 dígitos grande con su cuenta regresiva, sin reiniciar. Mismas reglas que `npm run pair`. El código no se escribe en la consola.
- **Estado:** iPads conectados (solo la cantidad), OBS conectado y espejo activo.
- **Guardar** valida con el mismo validador del arranque y escribe de forma atómica (archivo temporal con fsync y después un rename). Lo anterior queda en `buttons.local.bak.json` (ignorado por git; se pisa en cada guardado). Si el archivo cambió fuera del panel (otra pestaña o a mano), no guarda y pide recargar. Los iPads conectados reciben un `welcome` nuevo **sin desconectarse** y conservan el perfil y la carpeta que estaban viendo si siguen existiendo. Lo que estaba en curso (una multi) termina con la acción vieja.
- Guardar reescribe el archivo con formato normalizado: campos que el validador no conoce se pierden.
- **Imagen** de cada botón o carpeta: vista previa y **Obtener ícono**, **Subir imagen** y **Quitar imagen**. Ver abajo.

### Imágenes de los botones

Prioridad en el iPad: imagen > ícono del set (`icon`) > ícono por defecto. Nada de esto corre al arrancar, cargar ni guardar: solo cuando se aprieta **Obtener ícono** o **Subir imagen** en el panel.

- **Obtener ícono** según la acción del botón:
  - `open` con un `.exe` o `.lnk` de un disco local (solo Windows): PowerShell saca el ícono con System.Drawing. Script fijo; la ruta viaja como variable de entorno, nunca como código. Se aceptan solo unidades con letra y de tipo `Fixed` o `Removable` (`[System.IO.DriveInfo]`); de red, CD, UNC o relativas se rechazan, también para el destino y el ícono de un `.lnk`. Máximo 15 s, después se mata el proceso.
  - `open` con un acceso `.url` de un disco local (solo Windows; Steam los crea así en el escritorio): node lo lee como texto INI (máximo 16 KB, sin PowerShell). Si `URL=` es `steam://rungameid/N`, se usa la caché de Steam de abajo; si no, el `IconFile=` (`.ico`, `.exe` o `.dll`) pasa por la misma extracción y las mismas reglas que un `.exe` (UNC, relativas y unidades que no sean `Fixed`/`Removable` se rechazan antes de abrir nada). La unidad del propio `.url` se revisa solo por su forma (letra de unidad, sin UNC): node no puede pedir el tipo de unidad sin lanzar un proceso. Por eso la lectura es asíncrona y con plazo de 3 s: un `.url` en una unidad mapeada o de red que no contesta da `timeout` sin colgar el servidor, y mientras esa lectura siga colgada el siguiente `.url` es `busy`.
  - `steam://rungameid/N` (en `open` o `url`): el ícono que Steam ya tiene en su caché local (`appcache\librarycache`). No usa la red.
  - Una web `http(s)://`: baja `/apple-touch-icon.png` y si no `/favicon.ico` del sitio. Solo http y https, máximo 3 redirecciones, 5 s y 1 MB. Se bloquean loopback, redes privadas, link-local y demás rangos reservados, comprobados **después** del DNS y en cada redirección (la conexión va a la IP comprobada). Si ninguno de los dos sirve, baja la página (mismos topes) y busca `<link rel="icon" | "shortcut icon" | "apple-touch-icon" href=…>` con un extractor simple (no ejecuta nada); el `href` se resuelve contra la URL final y se baja por el mismo camino protegido (`data:` y lo que no sea http/https se rechaza). Sin cookies ni credenciales.
- **Subir imagen**: un archivo de hasta 512 KB (viaja en base64 dentro del JSON).
- Al iPad solo llega PNG validado (firma, IHDR, CRC de cada chunk, IDAT e IEND), de hasta 256×256 y 256 KB. ICO, JPEG o un PNG más grande se convierte a PNG de 128×128 con System.Drawing (Windows). En macOS y Linux solo se acepta un PNG que ya pase la validación; lo demás es `convert_unsupported`. Lo que no se puede validar se descarta sin romper nada.
- Se guardan en `iconos/<sha256>.png` dentro de la carpeta de datos (en modo repo, `server/iconos/`, ignorada por git), hasta 512. Al arrancar se borran los temporales y las imágenes que ningún botón usa. `--migrate-from` las copia a la instalación (ver [Migrar desde el repo](#migrar-desde-el-repo---migrate-from)).

### Qué protege y qué no

**Quien tiene la URL del panel (su token de sesión) tiene el control total de tu usuario en este PC.** Puede crear botones que aprieten cualquier atajo (Win+R, por ejemplo) y escriban tecla por tecla, abrir cualquier programa o archivo, y probarlos al instante. `allowShell` solo bloquea el tipo de botón `shell`: **no es un sandbox** y no impide nada de lo anterior. Lo que protege al panel es:

- el token de sesión en la URL (32 bytes aleatorios, nuevo en cada arranque),
- las guardias de `Host`, `Origin` y `Sec-Fetch-Site` (contra páginas web y DNS rebinding),
- y que escucha **solo en `127.0.0.1`**.

Los botones `text` escriben su texto tal cual en la ventana que tenga el foco, sea cual sea: no son un shell y `allowShell` no los bloquea, pero nunca llevan Enter (se rechazan saltos de línea, tabuladores, caracteres de control y emojis), así que no envían nada por sí solos.

Si alguien más usa tu sesión de Windows, o la URL aparece en una captura, cierra MiniDeck: al volver a arrancar el token cambia.

Seguridad (cualquier página web que abras en ese navegador podría intentar hablarle al panel):

- Escucha **solo en `127.0.0.1`**, nunca en la red.
- La URL lleva un **token de sesión** aleatorio de 32 bytes que cambia en cada arranque. Sin él, todo responde 403. No compartas la URL (tampoco en una captura de pantalla).
- El header `Host` tiene que ser `127.0.0.1:<puerto>` o `localhost:<puerto>` (contra DNS rebinding); un `Origin` distinto al propio, o un `Sec-Fetch-Site` de otro sitio, es 403. No hay CORS.
- Los cambios van solo por `POST` con JSON y `Origin` propio. Todo pedido malo recibe el mismo 403, sin pistas.
- El token del iPad y la clave de OBS **nunca** salen hacia el navegador.
- CSP estricta (sin scripts de terceros ni inline), sin iframes, sin caché.

Si el puerto del panel está ocupado, la consola lo avisa y MiniDeck sigue funcionando sin panel; cambia `panelPort` en `config.local.json`.

## Emparejar el iPad (`npm run pair`)

```
cd server
npm run pair
```

Es el mismo servidor que `npm start`, con el emparejamiento habilitado. Al arrancar muestra un **código de 6 dígitos** (generado con `crypto`), válido **120 s** y de **un solo uso**. En el iPad: **+** → nombre, IP, puerto y código → **Emparejar**. La app recibe el token, lo guarda en el Keychain y conecta.

- **Enter** en la consola genera un código nuevo: anula el anterior y reinicia el contador de intentos. Solo funciona si la consola es interactiva (TTY); si no, se ignora.
- Cuando el código se usa, vence o se anula, la consola lo avisa y el servidor **sigue funcionando igual que con `npm start`**. No hace falta reiniciarlo.
- Tras **10 intentos fallidos en total** (sumando todas las IPs) el código se anula; con Enter sale otro.
- Cada código incorrecto cuenta como un login fallido para el bloqueo por IP (5 fallos = 60 s).
- Con `npm start` también se puede emparejar sin reiniciar: botón **Emparejar iPad** del [panel](#panel-de-configuración-npm-run-panel).
- El código y el token nunca se escriben en el log. El token viaja por la LAN sin cifrar, igual que en cada `hello`. Al usarse o vencer, el servidor suelta la referencia al código (en JS un string no se puede borrar de memoria; lo libera el recolector).

## Cerrar el servidor

Pulsa **Ctrl+C dos veces en menos de 2 segundos**. Con uno solo avisa y sigue: así un botón "Copiar" con la consola enfocada no lo mata.

Si con `npm start` o `npm run pair` el primer Ctrl+C lo captura npm o cmd (se cierra, o pregunta si deseas terminar el trabajo por lotes), arranca sin ese intermediario:

```
npm run serve:direct     # lo mismo que node src/index.ts --pair
node src/index.ts --pair # sin pasar por npm
```

`serve:direct` también pasa por npm; si el problema sigue, usa la segunda forma.

Si MiniDeck corre sin consola (arranque con Windows), se detiene con `npm run autostart:stop`: ver abajo.

## Arrancar con Windows, sin ventana

**Con el instalador no hace falta** (ver [Instalar MiniDeck en Windows](../installer/README.md#instalar-minideck-en-windows)): la bandeja arranca con la sesión y el instalador retira esta tarea al migrar desde el repo.

Solo Windows, sin instalador ni bandeja y sin admin. Usa el repo tal cual, con la misma carpeta de datos que `npm start` (`server/`): mismo `config.local.json`, mismo token, el iPad sigue emparejado.

| Comando (dentro de `server/`) | Qué hace |
|---|---|
| `npm run autostart:install` | Crea la tarea programada **MiniDeck** de tu usuario. Al iniciar sesión (con 20 s de espera) arranca el servidor con el panel, sin ventana. |
| `npm run autostart:remove` | Quita la tarea y el lanzador. Si MiniDeck está corriendo, sigue hasta que lo detengas o cierres la sesión. |
| `npm run autostart:stop` | Detiene el MiniDeck que esté corriendo (el de la tarea o el de una consola). La tarea queda: al volver a iniciar sesión, arranca otra vez. |
| `npm run abrir-panel` | Abre el panel en el navegador predeterminado, sin mostrar su URL. |

Para probar sin cerrar la sesión, tras instalar: `schtasks /Run /TN MiniDeck`.

**Cómo se evita la ventana.** `node.exe` es un programa de consola: lanzado directo por la tarea abriría una. `autostart:install` compila un lanzador chico (`tools/arranque/MiniDeckOculto.cs`) con el `csc.exe` del .NET Framework 4.x que trae Windows. Es un programa de ventana sin consola: arranca node con la consola oculta, espera a que termine y devuelve su código de salida. El `.exe` queda en `%LOCALAPPDATA%\MiniDeck\arranque\`, nunca en el repo. Si `csc.exe` no está o la compilación falla (por ejemplo, la bloquea un antivirus), el comando dice el motivo y no crea la tarea ni deja archivos a medias.

**La tarea** (XML que `schtasks /Create /XML` recibe con argumentos fijos):

- disparador: al iniciar sesión **tu** cuenta, con 20 s de espera; corre solo con la sesión iniciada (`InteractiveToken`) y sin admin (`LeastPrivilege`);
- sin límite de tiempo (el de Windows por defecto la mataría a las 72 h), también con batería, prioridad normal;
- si node cae (sale con un código distinto de 0), **el lanzador** lo relanza a los 5 s, hasta 3 veces en 10 minutos; si se cae una cuarta vez en esa ventana, se rinde y la tarea queda con ese código. Cada reinicio deja una línea en `logs/minideck.log`. Detenerlo con `autostart:stop` sale con 0 y no se relanza. La tarea no usa el reinicio de Windows (RestartOnFailure): no actúa cuando el programa ya arrancó y después falla;
- usa el `node.exe` y la ruta del repo de cuando corriste `autostart:install`: si cambias de versión de node o mueves el repo, vuelve a correrlo.

**Una sola instancia.** Si ya hay un MiniDeck corriendo (su archivo de PID está confirmado, es decir, el proceso es `node.exe` y arrancó a la hora anotada, o el puerto 47800 está ocupado; un PID sin confirmar no cuenta y decide el puerto), `npm start`, `npm run panel` y `npm run pair` lo dicen y salen sin arrancar otro. Para emparejar con el de la tarea, usa el botón **Emparejar iPad** de su panel.

**Detener** pide primero un cierre ordenado al panel (`POST /<token>/api/apagar`, con las mismas guardias que el resto del panel): MiniDeck cierra nvidia-smi, el PowerShell de red de las métricas, el micrófono y ffmpeg, y sale. Si en 10 s no terminó, mata su árbol (`taskkill /PID <pid> /T /F`) solo si ese PID está confirmado: es `node.exe` y Windows da como hora de inicio la que MiniDeck anotó al arrancar (±2 s). Windows reutiliza los PID: si no se puede confirmar (otro programa, otro node, un registro de una versión anterior sin la hora o una consulta que falla) no mata nada, dice "No pude confirmar que el proceso sea MiniDeck: no lo detuve. Ciérralo desde el panel." y sale con 1. Nunca mata procesos por nombre: un nvidia-smi tuyo no se toca.

**Archivos en la carpeta de datos** (en modo repo, `server/`; todos ignorados por git):

- `panel-url.local.json`: la URL del panel con su token, legible solo por tu usuario (`icacls`). Es lo que usa `abrir-panel`. Se borra al cerrar.
- `minideck.pid.local.json`: el PID del servidor en marcha. Un PID de antes de reiniciar el PC se ignora.
- `logs/minideck.log`: el log, con la fecha en cada línea. Rota a los 5 MB: `minideck.log`, `minideck.log.1` y `minideck.log.2`. Va en UTF-8 con BOM, así `Get-Content` de PowerShell 5.1 lo lee bien sin `-Encoding`. Con `npm start` la consola se ve igual que siempre y el log guarda una copia. **Nunca** lleva el token del iPad, el del panel, los códigos de emparejamiento ni la URL del panel: se quitan antes de escribir (los valores conocidos y todo lo que tenga su forma) y quedan como `[oculto]`. Por eso, en el primer arranque sin consola el token no se muestra en ningún lado: empareja el iPad con un código desde el panel.

## Modo bandeja (instalador)

Lo usa la bandeja del instalador de Windows (`MiniDeck.exe`); a mano no hace falta. La bandeja lanza:

```
runtime\node.exe app\src\index.ts --bandeja --data-dir "%APPDATA%\MiniDeck"
```

- **`--bandeja`**: como el arranque con Windows (sin consola, todo al log, nunca la URL del panel ni el token), pero los avisos apuntan al ícono de la bandeja en vez de a `npm run`. Exige `--data-dir`: sin él dice una línea y sale con 1 sin crear nada.
- **Detener:** la bandeja **cierra stdin** de node (o muere y el pipe se corta). Es el mismo cierre ordenado que `/api/apagar` (métricas, espejo, micrófono, servidor) y pasa una sola vez aunque lleguen los dos. Lo que llegue por stdin se descarta; por eso stdin tiene que quedar abierto mientras MiniDeck corre (si se lanza con stdin vacío o `NUL`, se detiene al tiro).
- **Emparejar:** la bandeja abre la URL del panel con `#emparejar` al final; el panel abre el diálogo **Emparejar iPad** y borra el fragmento (que nunca llega al servidor).
- Si `port` en la config no es 47800, el log lo avisa: la regla de firewall del instalador es solo para ese puerto.
- **`--solo-local`** (sirve en cualquier modo): el deck escucha solo en `127.0.0.1` en vez de en todas las interfaces. Es para la prueba de humo del build (así Windows no muestra el aviso de firewall); con él el iPad no puede conectar.

| Código de salida | Significa | La bandeja |
|---|---|---|
| 0 | Detenido en orden (stdin cerrado o `/api/apagar`) | No lo relanza |
| 4 | Ya hay otro MiniDeck corriendo (el instalado o el del repo) | No lo relanza; avisa |
| 1 (o cualquier otro) | Error al arrancar o caída | Lo relanza según su política |

Los demás modos (`npm start`, `pair`, `panel`, `--autostart`) siguen saliendo con 0 cuando ya hay otro MiniDeck.

### Migrar desde el repo (`--migrate-from`)

Lo corre el instalador si ya usabas MiniDeck desde el repo, para que el iPad no se vuelva a emparejar:

```
runtime\node.exe app\src\index.ts --data-dir "%APPDATA%\MiniDeck" --migrate-from "<carpeta server del repo>"
```

- Copia (nunca mueve) `config.local.json` byte a byte (el token no cambia), `buttons.local.json`, `obs.local.json`, los respaldos `*.bak.json` y las imágenes de `iconos/`. Nunca temporales ni `buttons.example.json`. El origen queda intacto.
- De `iconos/` solo copia archivos `<sha256>.png` cuyo contenido da ese mismo sha256, hasta 512. Un `.png` que no calza con su nombre no se copia (la consola lo avisa, sin rutas); los temporales `tmp-*.part`, los enlaces y las subcarpetas se ignoran.
- Todo pasa primero por `.migrando\` (con fsync y comparación byte a byte) y `config.local.json` se mueve al último. Mientras exista `.migrando\` el servidor no arranca: se resuelve volviendo a correr la misma migración.
- **El MiniDeck del repo tiene que estar detenido.** Antes de tocar nada mira el PID del origen y el puerto de su config; si está corriendo, sale con 5 sin crear nada. Detenlo con `npm run autostart:stop` en su carpeta `server` y vuelve a intentar.

| Código de salida | Significa | El instalador |
|---|---|---|
| 0 | Migrado (o se terminó de limpiar una migración que ya había terminado) | Sigue |
| 3 | Nada que migrar: la carpeta de datos ya tiene `config.local.json` (no se tocó nada) | Sigue |
| 5 | El MiniDeck del repo está corriendo (no se tocó nada) | Pide detenerlo y Reintentar |
| 1 (o cualquier otro) | Error; el mensaje nunca lleva rutas ni contenido de archivos | No sigue (sin primer arranque, así nunca se crea un token nuevo) |

### Retirar la tarea del repo (`remove --solo-la-de-minideck`)

Después de migrar con éxito, el instalador retira el arranque con la sesión del modo repo (la tarea **MiniDeck**), para que los dos MiniDeck no compitan por el puerto al iniciar sesión:

```
runtime\node.exe app\src\autostart.ts remove --solo-la-de-minideck
```

- Lee la tarea con `schtasks /Query /TN MiniDeck /XML` y solo la borra (`schtasks /Delete`, sin admin) si su única acción corre exactamente `%LOCALAPPDATA%\MiniDeck\arranque\MiniDeckOculto.exe` (sin distinguir mayúsculas; ni comillas, ni argumentos, ni otra carpeta). Después borra ese lanzador.
- Si la tarea corre otra cosa, o su XML no se puede leer con certeza: no toca nada (ni la tarea ni el lanzador) y dice "Hay una tarea MiniDeck que no creó MiniDeck: no se tocó."
- Si no hay tarea: borra el lanzador si quedó.
- Sale con 0 en esos tres casos; con 1 si no pudo consultar o quitar la tarea, o si falta `LOCALAPPDATA`.
- `npm run autostart:remove` (sin el flag) sigue igual: quita la tarea MiniDeck que haya. Cualquier otro argumento después de `remove` es un error (sale con 1 sin tocar nada).

### Borrar los datos (`--borrar-datos`)

Lo corre el desinstalador solo si se responde **Sí** a "¿Borrar también tu configuración y el emparejamiento del iPad?", antes de borrar el programa:

```
runtime\node.exe app\src\index.ts --data-dir "%APPDATA%\MiniDeck" --borrar-datos
```

- Exige `--data-dir` (validado igual que al arrancar: absoluta, local, fuera de la carpeta del programa) y nunca arranca el servidor, ni crea la carpeta, ni le cambia los permisos.
- Borra solo **archivos** cuyo nombre es de MiniDeck (la misma lista de `src/data-files.ts` que la guarda de carpeta ajena, incluidos los de ejecución y temporales), los de `logs\`, `iconos\` y `.migrando\`, y después esas subcarpetas y la carpeta de datos si quedan vacías. `config.local.json` (el emparejamiento) va al último.
- Un enlace o junction nunca se sigue ni se borra: queda, junto con todo lo ajeno, y la consola dice "Quedaron archivos que no son de MiniDeck; no se tocaron."
- Los mensajes nunca llevan rutas.

| Código de salida | Significa |
|---|---|
| 0 | Borrado; o no había datos ("No había datos"); o quedaron archivos ajenos sin tocar |
| 4 | Hay un MiniDeck corriendo con esa carpeta de datos (no se borró nada) |
| 1 | Error: falta `--data-dir` o está mal, la carpeta es un archivo, un enlace o la raíz de una unidad, o falló el disco a mitad |

## Cliente de prueba

Con el servidor arrancado, en otra terminal:

```
cd server
node tools/test-client.ts                  # lista los botones
node tools/test-client.ts press copiar     # presiona el botón "copiar"
```

Opciones: `--host <ip>` (default `127.0.0.1`) y `--port <n>` (default: el de `config.local.json`). El token se lee de `config.local.json` o de la variable de entorno `MINIDECK_TOKEN`; a propósito no se acepta como argumento, para que no quede en el historial de la terminal.

## Protocolo

TCP. Cada mensaje es un frame: `[1 byte tipo][4 bytes largo, big-endian][payload]`. Hay tres tipos: `0x01` (JSON en UTF-8), `0x02` (una imagen JPEG completa del espejo de pantalla) y `0x03` (un cuadro H.264 del espejo); los dos últimos solo van del servidor al cliente. Un frame de más de 1 MB, de tipo desconocido, o un `0x02`/`0x03` mandado por el cliente, corta la conexión.

| Cliente envía | Servidor responde |
|---|---|
| `{"type":"hello","token":"…","client":"…","version":"0.2.0"}` | `{"type":"welcome","host":"…","buttons":[…],"profiles":[{"id","name","buttons":[…]}]}`, o `{"type":"error","error":"auth_failed"}` y cierre |
| `{"type":"press","id":"copiar"}` | `{"type":"result","id":"copiar","ok":true}` o `{"type":"result","id":"…","ok":false,"error":"…"}` |
| `{"type":"press","id":"<multi>"}` | varios `{"type":"progress","id":"…","step":2,"total":3,"waitMs":0}` y al final el `result`; si falla, con `step` y `total` |
| `{"type":"press","id":"<carpeta obs-scenes>","scene":"Juego"}` | `{"type":"result","id":"…","scene":"Juego","ok":true}` (o con `error`) |
| `{"type":"ping"}` | `{"type":"pong","t":123456}` (`t`: reloj del servidor en ms, el mismo de los frames `0x03`) |
| `{"type":"screen","action":"list","refresh":false}` | `{"type":"screenList","monitors":[{"index":0,"name":"Pantalla 1","width":2560,"height":1440}]}`; si falla, `monitors` vacío y `error` |
| `{"type":"screen","action":"start","monitor":0,"fps":15,"quality":80}` | `{"type":"screenState","active":true,"monitor":0,"width":1024,"height":576,"fps":15,"quality":80}` y después frames `0x02`; si falla, `active:false` y `error` |
| `{"type":"screen","action":"start","monitor":0,"codec":"h264","width":1440,"height":1080}` | `{"type":"screenState","active":true,"monitor":0,"width":1440,"height":1080,"fps":30,"quality":80,"codec":"h264","bitrate":8000}` y después frames `0x03`; si no se puede codificar, un `screenState` con `"codec":"jpeg","fallback":"…"` y frames `0x02` |
| `{"type":"screen","action":"resync"}` | nada; el vídeo se corta para ese cliente y retoma en el keyframe siguiente |
| `{"type":"screen","action":"stop"}` | `{"type":"screenState","active":false,"monitor":null,"width":0,"height":0,"fps":0,"quality":0}` |
| `{"type":"iconImage","hash":"<64 hex>"}` | `{"type":"iconImage","hash":"…","png":"<base64>"}`, o `{"type":"iconImage","hash":"…","error":"not_found"\|"rate_limited"}`; con un hash mal formado, `{"type":"iconImage","hash":null,"error":"bad_request"}` |
| `{"type":"metrics_subscribe"}` | cada 2 s, solo a los suscritos: `{"type":"metrics","host":"MiPC","cpu":23.5,"ramUsed":8192,"ramTotal":16384,"gpu":40,"gpuTemp":61,"gpuName":"NVIDIA GeForce RTX 4070","gpuPower":120.5,"vramUsed":2048,"vramTotal":8192,"disks":[{"name":"C:","usedPct":70,"total":953869}],"netRx":1250000,"netTx":80000,"mirror":{"live":true,"fps":29.8,"encoder":"h264"},"cpuTemp":null,"ts":1700000000000}`; sin módulo de métricas, `{"type":"error","error":"metrics_disabled"}` |
| `{"type":"metrics_unsubscribe"}` | nada; dejan de llegar `metrics` a esa conexión |
| `{"type":"pair","code":"123456","client":"…","version":"0.3.0"}` (antes de autenticar) | `{"type":"paired","token":"…","host":"…"}`, o `{"type":"error","error":"auth_failed"}` y cierre; fuera del modo emparejamiento (o código vencido/usado/anulado), `{"type":"error","error":"auth_failed","detail":"pairing_off"}` y cierre |

- **`pair`**: solo antes de autenticar y uno por conexión (un segundo `pair` es `auth_failed`). Tras `paired` la conexión sigue **sin autenticar** (mismo tope de 4 KB, mismo plazo de 3 s desde que se abrió) y el cliente manda `hello` ahí mismo o en una conexión nueva. Todo `auth_failed` de `pair`, incluido `pairing_off`, cuenta como fallo para el bloqueo por IP. El código se evalúa de forma síncrona: con dos clientes y el mismo código gana uno solo, y no puede vencer entre la evaluación y la respuesta.

- El primer mensaje debe ser `hello`, con `type` igual a `"hello"`, `token` y `client` string (`client` de hasta 64 caracteres) y `version` **string** (por ejemplo `"0.2.0"`; un número no vale). Si no llega uno válido en 3 segundos, se corta.
- Antes de autenticar, cualquier otra cosa (JSON que no es un objeto, `null`, un array, un `hello` incompleto) cuenta como `hello` mal formado: `auth_failed` y cierre. Después de autenticar, un mensaje que no es un objeto o que no trae `type` string responde `{"type":"error","error":"bad_message"}` y la conexión sigue; un `type` desconocido responde `unknown_type`.
- Una conexión autenticada que no manda ningún frame completo en 30 segundos se cierra con `{"type":"error","error":"idle_timeout"}`. El cliente debe mandar `ping` cada 10 segundos. Además el servidor activa el keepalive de TCP a 10 segundos, para notar al cliente que desapareció sin cerrar (teléfono dormido, cambio de Wi-Fi).
- Antes de autenticar, un frame de más de 4 KB corta la conexión. El tope de 1 MB vale desde el frame siguiente al `hello` válido, aunque lleguen juntos.
- Cada IP puede tener como mucho 2 conexiones sin autenticar a la vez; la tercera se corta sin respuesta. Las ya autenticadas no cuentan.
- Topes globales: 16 conexiones, repartidas en 6 sin autenticar y 10 autenticadas, de modo que las que no autenticaron nunca le quitan lugar a un cliente legítimo. Cuando un cupo está lleno no se rechaza a la que llega, se desaloja a otra:
  - Sin autenticar: sale la más vieja (primero una que ya se estaba cerrando), sin respuesta y sin contar como fallo. Si se rechazara a la nueva, tres equipos con conexiones mudas dejarían afuera a todos sin costo.
  - Autenticadas: sale la que lleva más tiempo sin mandar un frame. Solo un login correcto puede provocarlo: sin el token no se puede echar a nadie.
  - Una conexión cuyo FIN ya leyó el servidor (o ya destruida) deja de ocupar cupo en ese momento, sin esperar su `close`; lo que tenga pendiente de mandar sale igual (hasta 1 segundo).
  - Limitación conocida: si el cliente cierra con `socket.end()` y reconecta en el mismo tick, su FIN sale después del SYN de la conexión nueva y el servidor todavía no puede saber que la vieja murió. Por eso esa reconexión puede rechazarse por el cupo de la IP, o desalojar a otra conexión viva.
  - El cliente lo absorbe reconectando con backoff. Las pruebas de `test/ataque/ataque-fin.test.ts` que lo reproducen están marcadas con `it.fails`.
- Tras 5 fallos de autenticación en 10 minutos desde una misma IP, esa IP queda bloqueada 60 segundos. Cuentan como fallo: token equivocado, `hello` mal formado (o que queda a medias hasta el timeout) y frame inválido antes de autenticar. Una conexión que no manda nada se corta a los 3 segundos pero no cuenta.
- Un `hello` que queda a medias porque **el cliente se desconectó** tampoco cuenta como fallo, a propósito. Con medio `hello` no se llegó a comparar ningún token, así que no hubo intento de adivinarlo; y es justo lo que le pasa a un teléfono legítimo que pierde el Wi-Fi mientras conecta: contarlo lo bloquearía 60 segundos por un problema de red. El abuso de abrir y cortar conexiones ya está acotado por los cupos (2 sin autenticar por IP, 6 en total).
- Mientras dura el bloqueo se corta todo lo que venga de esa IP sin responder, **también con el token correcto** y también en conexiones abiertas antes del bloqueo. Ojo: si otro equipo comparte la IP del iPad (por ejemplo detrás del mismo router NAT), sus fallos también lo bloquean.
- El cliente recibe `id`, `label`, `color` e `icon` de cada botón y carpeta. `icon` siempre es un nombre de `icons/index.json`, ya resuelto: el elegido o el por defecto de la acción (la app v0.6.0 lo ignora). Las carpetas suman `type: "folder"` y `buttons`, y las multi `type: "multi"` y `steps` (cuántas acciones). Nunca la acción.
- **`iconImage`** (para la app, B3): un botón o carpeta con imagen trae además `iconImage`, el sha256 de su PNG; sin imagen (o si el archivo falta) no trae el campo y vale `icon`. El cliente pide cada imagen con `{"type":"iconImage","hash":…}` y puede guardarla por hash (el contenido de un hash no cambia nunca).
  - Solo después de autenticar: antes, como cualquier mensaje que no sea `hello` o `pair`, es `auth_failed` y cierre.
  - Solo se sirven los hashes del `welcome` vigente de esa conexión; cualquier otro es `not_found`, aunque exista en disco.
  - La respuesta es JSON (`0x01`) con el PNG en base64 (hasta 256 KB, unos 342 KB en base64, bajo el tope de 1 MB por frame). Siempre es un PNG validado, de hasta 256×256.
  - Límite por conexión: 300 pedidos y 32 MB por minuto; pasado eso, `rate_limited` hasta la ventana siguiente. Un hash mal formado (`bad_request`) no cuenta.
- Botones de OBS: además llevan `obs` (`stream`, `record`, `pause`, `scene` o `mute`), y `scene` o `input` cuando corresponde, para que el cliente pinte su estado. Las carpetas `obs-scenes` llegan como `type: "folder"` con `source: "obs-scenes"` y `buttons` vacío.
- **`metrics`** (para la app, B3): solo después de autenticar; antes, `metrics_subscribe` es `auth_failed` y cierre como cualquier mensaje que no sea `hello` o `pair`. No hay respuesta al `metrics_subscribe`: el primer `metrics` llega a los 2 s. Suscribirse de nuevo es inofensivo (cuenta una vez) y `metrics_unsubscribe` sin estar suscrito también.
  - **Todo campo puede ser `null`** (menos `type` y `ts`): `null` = no disponible en este equipo o en este momento. **El iPad debe mostrar "—" o esconder la tarjeta; nunca un 0.** Hoy solo Windows mide GPU y red; macOS y Linux mandan `null` ahí y solo traen CPU, RAM y discos.
  - Campos: `host` (el nombre para mostrar del equipo, el mismo del `welcome`; nunca una IP), `cpu` (% total, 0–100, un decimal; `null` en el primer mensaje si no hubo tiempo medible), `ramUsed` y `ramTotal` (**MiB**), `cpuTemp` (siempre `null` en esta versión) y `ts` (ms de época del servidor).
  - GPU (`gpu` % 0–100, `gpuTemp` °C, `gpuName` texto de hasta 64 caracteres, `gpuPower` W, `vramUsed` y `vramTotal` en **MiB**): solo NVIDIA, con un único proceso `nvidia-smi` (sin shell, argumentos fijos). Con varias GPU vale la primera. Un valor fuera de rango o no numérico (`[N/A]`) es `null` solo en ese campo; si la VRAM usada supera a la total, los dos campos de VRAM son `null`.
  - `disks`: lista `[{"name":"C:","usedPct":70,"total":953869}]` (% usado con un decimal y total en **MiB**), un elemento por unidad que contestó a `fs.statfs`, sin PowerShell; en macOS y Linux solo `/`. Una unidad que falla o tarda más de 2 s se omite, y mientras su `statfs` siga sin volver (unidad de red colgada) no se le vuelve a pedir, así no se agotan los hilos de libuv; sin ninguna, `null`. Se relee cada 10 s. Limitación: Windows no distingue en `statfs` una unidad fija de una de red mapeada o extraíble con medio, así que esas también pueden aparecer.
  - Límite conocido: con varias unidades de red colgadas a la vez se pueden llenar los 4 hilos de libuv y trabarse también otras lecturas de disco y el DNS; se arregla en Métricas M1 con un tope global de 2 operaciones de disco de red pendientes.
  - `netRx` y `netTx`: bytes por segundo de bajada y subida (suma de los adaptadores físicos activos; un adaptador que aparece o desaparece no produce picos). Salen de UN `powershell.exe` de larga duración con un script fijo (`Get-NetAdapterStatistics`, no contadores por nombre, que están traducidos). El primer mensaje tras suscribirse puede traer `null` (falta una segunda lectura).
  - `mirror`: `{"live":bool,"fps":número|null,"encoder":"jpeg"|"h264"|null}`, leído del estado interno del espejo (sin procesos nuevos). `fps` son los cuadros reales que salieron, no los pedidos; `null` hasta tener ventana de medida. `null` entero si el espejo está desactivado (`allowScreen` en `false`).
  - Ciclo de vida: `nvidia-smi` y el `powershell.exe` de la red arrancan con el primer suscriptor del servidor y se matan cuando no queda ninguno, cuando se cierra el servidor y cuando se desconecta el iPad suscrito. Nunca hay dos de cada uno a la vez. Si no existen o mueren, sus campos van `null` y se reintenta como máximo cada 60 s.
  - Sin suscriptores el servidor no mide nada ni lanza ningún proceso. Un cliente lento (más de 64 KB sin escribir) se salta mensajes; el siguiente trae los datos al día.
- **`micState`** (solo si algún botón usa `mic`): `{"type":"micState","muted":true|false|null}`. Se manda tras el `welcome` y en cada cambio; `null` = no se sabe (todavía sin leer, sin micrófono o falló la lectura). Los botones de micrófono llevan `"mic": true`.
- **`obsState`** (solo si existe `obs.local.json`): `{"type":"obsState","connected":…,"streaming":…,"recording":…,"paused":…,"scene":"…"|null,"scenes":[…],"muted":{"@mic1":true}}`. Se manda justo después del `welcome` y en cada cambio. `scenes` va en el orden de OBS (la de arriba primero), con un máximo de 100. Las claves de `muted` son los `input` de los botones. Un cliente que reconecta recibe el estado al día tras su `welcome`. Los clientes deben ignorar tipos de mensaje y campos que no conocen.
- `press` con `scene`: el `id` debe ser una carpeta `obs-scenes` y `scene`, un string de 1 a 256 caracteres. Si no, responde `bad_request`. El nombre se compara con la lista vigente de OBS.
- `buttons` en el `welcome` es para builds antiguos: los del primer perfil, sin carpetas y sin `icon`.
- `progress` se manda antes de cada acción y de cada espera; `waitMs` dice cuánto va a durar la espera para que el cliente extienda su plazo.
- **`screen`** (solo autenticados; los JPEG van únicamente a la conexión que mandó `start`):
  - `start`: `monitor` (entero de 0 a 15, por defecto 0), `fps` y `quality` son opcionales. `fps` se acota a 1–30 y `quality` a 1–100; con otro tipo de dato responde `bad_request`. Pedir de nuevo el mismo monitor no relanza nada; pedir otro cambia en caliente (baja del anterior y sube al nuevo, sin `stop`).
  - El primer `screenState` puede traer `width` y `height` en 0; llega otro con el tamaño real junto al primer cuadro.
  - `list` con `refresh: true` vuelve a sondear los monitores; sin él responde la lista recordada. Nunca hay dos sondeos a la vez.
  - Si la captura muere, sus clientes reciben `screenState` con `active:false` y `error`. Errores: `screen_disabled` (`allowScreen` en `false`), `screen_unsupported`, `ffmpeg_missing`, `capture_failed`, `no_monitor`, `capture_stopped` (el servidor se está cerrando) y `bad_request`.
  - Control de flujo: como mucho un JPEG en espera por conexión. Un JPEG de más de 1 MB no se manda.
  - **H.264** (`codec: "h264"` en `start`; sin `codec` es JPEG, como siempre):
    - `width` y `height` son la caja máxima (se acotan a 160–4096 y a un número par; por defecto los de `screen.h264`) y `fps` va de 1 a 60. La imagen respeta el aspecto del monitor: su tamaño real viene en el SPS, y `width`/`height` del `screenState` son la caja.
    - Frame `0x03`: `[1 byte flags][4 bytes reloj del servidor en ms, big-endian][unidad de acceso en Annex-B]`. El bit 0 de `flags` marca un keyframe, que siempre trae SPS, PPS y un IDR. Perfil High, nivel 4.0 (4.2 a 60 fps), sin B-frames.
    - Un cliente nuevo, uno que mandó `resync` y uno atrasado no reciben nada hasta el próximo keyframe (hay uno por segundo): nunca llega un cuadro P suelto. Una unidad de más de 1 MB se pierde y todos esperan el keyframe siguiente.
    - Si hay alguien esperando y el codificador no entrega un keyframe en 2 s (5 s recién lanzado), se lo relanza una vez; si tampoco, esos clientes pasan a JPEG con `fallback: "h264_stalled"`. Si el codificador muere sin haber entregado nada, pasan a JPEG con `fallback: "h264_unavailable"`.
    - Latencia: el cliente puede estimar el desfase de relojes con un `ping` (`t` del `pong` menos el punto medio entre envío y llegada) y restarlo del reloj de cada frame. No incluye la captura ni la codificación (más un cuadro: una unidad se da por completa cuando empieza la siguiente).
  - El cliente sigue mandando `ping` cada 10 s aunque esté recibiendo imágenes.
- Errores de `press`: `unknown_button`, `bad_request`, `shell_disabled`, `bad_action`, `action_failed`, `not_found`, `admin_unsupported`, `busy`, `cancelled` y los de [OBS](#botones-de-obs).

## Pruebas

```
npm test            # vitest: framing, autenticación, acciones, plataforma, arranque, OBS (con un OBS falso), espejo (con un ffmpeg falso)
npm run test:ataque # ataques y carga con sockets reales (test/ataque/): tardan minutos
npm run typecheck   # tsc --noEmit
npm run mutants     # Stryker sobre src/framing.ts, src/auth.ts, src/server.ts, src/pairing.ts y el panel (src/panel/*.ts)
```

- `npm test` deja afuera `test/ataque/` y debe pasar entero en una corrida. Los ataques de `ataque-fin` y la carga mixta sobre los cupos van en `npm run test:ataque`: córrelo cuando toques `server.ts` o los cupos.
- Ninguna prueba usa el ffmpeg real ni captura la pantalla: `test/fixtures/fake-ffmpeg.ts` hace de ffmpeg (cuadros falsos, basura, un cuadro gigante, o se muere; en H.264 reproduce `test/fixtures/sample.h264`, un patrón de prueba de 64x48). `test/screen-salidas.test.ts` comprueba que ninguna salida (de un cliente o del servidor) deja una captura viva.
- Las pruebas del panel (`test/panel-*.test.ts`) no abren el navegador ni el diálogo de archivos y usan un puerto efímero. `panel-seguridad` cubre Host, Origin, Sec-Fetch-Site, token y métodos (403 en cada caso malo); `panel-integracion` revisa que ninguna respuesta lleve el token del iPad ni la clave de OBS.
- Las pruebas que ejecutan acciones (`test/ataque/ataque-shell.test.ts` con `allowShell` encendido, por ejemplo) usan un `spawn` falso inyectado en `start()`: ningún comando se ejecuta de verdad.
- Ninguna prueba toca el OBS real. Usan un OBS falso (`test/fake-obs.ts`) en un puerto efímero, y `test/setup/puerto-real.ts` hace fallar cualquier prueba que intente conectar al puerto 4455.

## Dependencias

- [`@jitsi/robotjs`](https://github.com/jitsi/robotjs) (MIT): teclado y teclas de media. Trae binarios precompilados para Windows y macOS, no hace falta compilar nada.
- [`obs-websocket-js`](https://github.com/obs-websocket-community-projects/obs-websocket-js) (MIT), versión fija 5.0.8: cliente de obs-websocket v5 (se usa su build JSON).
