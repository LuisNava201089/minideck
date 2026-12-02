# server

Servidor de MiniDeck. Corre en el PC o Mac, autentica a la app del iPad por TCP en la red local y ejecuta los botones que ella presiona. Todavía no captura pantalla.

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

Edita `buttons.local.json` y reinicia el servidor. Si el archivo tiene un error, el servidor no arranca y dice qué botón está mal.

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
- El modo solo se activa al arrancar. Si `npm start` ya está corriendo, ciérralo (Ctrl+C) y corre `npm run pair`.
- El código y el token nunca se escriben en el log. El token viaja por la LAN sin cifrar, igual que en cada `hello`. Al usarse o vencer, el servidor suelta la referencia al código (en JS un string no se puede borrar de memoria; lo libera el recolector).

## Cerrar el servidor

Pulsa **Ctrl+C dos veces en menos de 2 segundos**. Con uno solo avisa y sigue: así un botón "Copiar" con la consola enfocada no lo mata.

Si con `npm start` o `npm run pair` el primer Ctrl+C lo captura npm o cmd (se cierra, o pregunta si deseas terminar el trabajo por lotes), arranca sin ese intermediario:

```
npm run serve:direct     # lo mismo que node src/index.ts --pair
node src/index.ts --pair # sin pasar por npm
```

`serve:direct` también pasa por npm; si el problema sigue, usa la segunda forma.

## Cliente de prueba

Con el servidor arrancado, en otra terminal:

```
cd server
node tools/test-client.ts                  # lista los botones
node tools/test-client.ts press copiar     # presiona el botón "copiar"
```

Opciones: `--host <ip>` (default `127.0.0.1`) y `--port <n>` (default: el de `config.local.json`). El token se lee de `config.local.json` o de la variable de entorno `MINIDECK_TOKEN`; a propósito no se acepta como argumento, para que no quede en el historial de la terminal.

## Protocolo

TCP. Cada mensaje es un frame: `[1 byte tipo][4 bytes largo, big-endian][payload]`. El único tipo es `0x01` (JSON en UTF-8). Un frame de más de 1 MB, o de tipo desconocido, corta la conexión.

| Cliente envía | Servidor responde |
|---|---|
| `{"type":"hello","token":"…","client":"…","version":"0.2.0"}` | `{"type":"welcome","host":"…","buttons":[…],"profiles":[{"id","name","buttons":[…]}]}`, o `{"type":"error","error":"auth_failed"}` y cierre |
| `{"type":"press","id":"copiar"}` | `{"type":"result","id":"copiar","ok":true}` o `{"type":"result","id":"…","ok":false,"error":"…"}` |
| `{"type":"press","id":"<multi>"}` | varios `{"type":"progress","id":"…","step":2,"total":3,"waitMs":0}` y al final el `result`; si falla, con `step` y `total` |
| `{"type":"press","id":"<carpeta obs-scenes>","scene":"Juego"}` | `{"type":"result","id":"…","scene":"Juego","ok":true}` (o con `error`) |
| `{"type":"ping"}` | `{"type":"pong"}` |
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
- El cliente recibe `id`, `label` y `color` de cada botón; las carpetas suman `type: "folder"` y `buttons`, y las multi `type: "multi"` y `steps` (cuántas acciones). Nunca la acción.
- Botones de OBS: además llevan `obs` (`stream`, `record`, `pause`, `scene` o `mute`), y `scene` o `input` cuando corresponde, para que el cliente pinte su estado. Las carpetas `obs-scenes` llegan como `type: "folder"` con `source: "obs-scenes"` y `buttons` vacío.
- **`micState`** (solo si algún botón usa `mic`): `{"type":"micState","muted":true|false|null}`. Se manda tras el `welcome` y en cada cambio; `null` = no se sabe (todavía sin leer, sin micrófono o falló la lectura). Los botones de micrófono llevan `"mic": true`.
- **`obsState`** (solo si existe `obs.local.json`): `{"type":"obsState","connected":…,"streaming":…,"recording":…,"paused":…,"scene":"…"|null,"scenes":[…],"muted":{"@mic1":true}}`. Se manda justo después del `welcome` y en cada cambio. `scenes` va en el orden de OBS (la de arriba primero), con un máximo de 100. Las claves de `muted` son los `input` de los botones. Un cliente que reconecta recibe el estado al día tras su `welcome`. Los clientes deben ignorar tipos de mensaje y campos que no conocen.
- `press` con `scene`: el `id` debe ser una carpeta `obs-scenes` y `scene`, un string de 1 a 256 caracteres. Si no, responde `bad_request`. El nombre se compara con la lista vigente de OBS.
- `buttons` en el `welcome` es para builds antiguos: los del primer perfil, sin carpetas.
- `progress` se manda antes de cada acción y de cada espera; `waitMs` dice cuánto va a durar la espera para que el cliente extienda su plazo.
- Errores de `press`: `unknown_button`, `bad_request`, `shell_disabled`, `bad_action`, `action_failed`, `not_found`, `admin_unsupported`, `busy`, `cancelled` y los de [OBS](#botones-de-obs).

## Pruebas

```
npm test            # vitest: framing, autenticación, acciones, plataforma, arranque, OBS (con un OBS falso)
npm run test:ataque # ataques y carga con sockets reales (test/ataque/): tardan minutos
npm run typecheck   # tsc --noEmit
npm run mutants     # Stryker sobre src/framing.ts, src/auth.ts, src/server.ts y src/pairing.ts
```

- `npm test` deja afuera `test/ataque/` y debe pasar entero en una corrida. Los ataques de `ataque-fin` y la carga mixta sobre los cupos van en `npm run test:ataque`: córrelo cuando toques `server.ts` o los cupos.
- Ninguna prueba toca el OBS real. Usan un OBS falso (`test/fake-obs.ts`) en un puerto efímero, y `test/setup/puerto-real.ts` hace fallar cualquier prueba que intente conectar al puerto 4455.

## Dependencias

- [`@jitsi/robotjs`](https://github.com/jitsi/robotjs) (MIT): teclado y teclas de media. Trae binarios precompilados para Windows y macOS, no hace falta compilar nada.
- [`obs-websocket-js`](https://github.com/obs-websocket-community-projects/obs-websocket-js) (MIT), versión fija 5.0.8: cliente de obs-websocket v5 (se usa su build JSON).
