# MiniDeck

App para iPad mini 2 (iOS 12.5.7) que funcionará como botonera y espejo de pantalla de un PC/Mac por red local.

Estado actual: la pestaña **Botonera** se conecta al servidor y muestra sus botones; la pestaña **Pantalla** muestra un espejo (solo ver) de un monitor del PC. El servidor autentica clientes, ejecuta botones y captura la pantalla con ffmpeg.

## Botonera (app iOS)

- **Equipos**: toca el nombre del equipo (arriba a la izquierda) para agregar, elegir (tocar), editar (ⓘ) o borrar (deslizar). La lista se guarda en el iPad **sin** el token; el token va al Keychain y nunca se vuelve a mostrar. Al editar, dejar el token vacío conserva el actual.
- **Agregar equipo con código**: en el PC corre `npm run pair` (en `server/`); muestra un código de 6 dígitos que vale 120 s y un solo uso. En el iPad toca **+** y escribe nombre, IP, puerto (default `47800`) y el código; **Emparejar** pide el token al PC, lo guarda en el Keychain, elige el equipo y conecta. Errores: "Código incorrecto o vencido" o "El PC no está en modo emparejamiento: corre npm run pair". Ojo: 5 intentos fallidos bloquean la IP del iPad 60 s. Para casos raros, **Avanzado: pegar token** abre el formulario con el token a mano.
- **Estado**: punto de color y texto (conectando, autenticando, conectado, desconectado con el motivo, en pausa, token rechazado).
- **Reconexión**: ante un corte, `idle_timeout` o falta de `pong` (5 s), reintenta a los 1, 2, 4, 8, 16 y 30 s. El contador vuelve a 1 s solo tras 10 s conectado. Al ir a background corta; al volver, reconecta.
- **Token rechazado** (`auth_failed`): no reintenta solo, porque 5 fallos bloquean la IP 60 s. Edita el equipo o toca **Reintentar** (un único intento).
- **Botones**: verde si el servidor respondió `ok`, rojo si no (el motivo aparece arriba). Sin conexión, el toque falla al instante y **no** se encola.
- **Pantalla y brillo**: con la app activa la pantalla no se apaga sola. El botón **Brillo** alterna normal → bajo → mínimo; al salir de la pestaña o de la app se restaura, salvo que lo hayas cambiado a mano mientras tanto.
- **Reinstalar**: borrar la app borra la lista de equipos; en el siguiente arranque se borran los tokens huérfanos del Keychain. Re-firmar con Sideloadly con el mismo Apple ID conserva ambos; con otro Apple ID o con otro bundle id se pierden y hay que volver a cargar los equipos.

## Pantalla (app iOS)

Espejo de un monitor del PC, solo para ver. Usa la misma conexión que la Botonera, así que primero tiene que estar conectada. El PC necesita ffmpeg (ver [server/README.md](server/README.md#espejo-de-pantalla)); por ahora solo Windows.

- **Iniciar** pide la imagen; **Pausar** deja de recibir y conserva la última; **Detener** además la borra.
- **Selector de monitor**: aparece si el PC tiene más de uno. Cambiarlo con el espejo andando cambia de monitor sin detener.
- **Actualizar monitores**: el PC vuelve a buscar sus monitores (después de conectar uno o instalar uno virtual).
- Arriba a la derecha, los **cuadros por segundo** que el iPad está mostrando de verdad.
- Al salir de la pestaña o de la app el espejo se detiene; al volver hay que tocar **Iniciar**. Tras una reconexión tampoco se reanuda solo.
- Abajo, en chico, la versión de la app y el diagnóstico de "pantalla siempre activa".

## Estructura

| Carpeta | Contenido |
|---|---|
| `ios/` | App iOS (Swift 5, UIKit programático, iOS 12.0+). El proyecto de Xcode se genera con [XcodeGen](https://github.com/yonaskolb/XcodeGen) desde `ios/project.yml`; el `.xcodeproj` no se commitea. |
| `server/` | Servidor Node + TypeScript: autentica a la app por TCP en la LAN y ejecuta los botones. Ver [server/README.md](server/README.md). |
| `installer/` | Instalador de Windows (bandeja, build e Inno Setup). Ver [installer/README.md](installer/README.md). |
| `.github/workflows/ios.yml` | Compila la app en GitHub Actions y publica un `.ipa` sin firmar. Solo corre si cambia `ios/` o el propio workflow. |
| `.github/workflows/gitleaks.yml` | Escanea el repo con gitleaks en todos los push y pull requests. |

## Compilación

La app se compila solo en GitHub Actions (runner macOS con Xcode 16.4 fijado), en cada push a `main` que toque `ios/` o el workflow, o a mano desde **Actions → iOS build → Run workflow**.

El workflow además verifica que el binario sea solo `arm64`, que el mínimo sea iOS 12.0, que el `Info.plist` no declare escenas (iOS 13+) y que no enlace SwiftUI ni Combine.

En paralelo corre las pruebas unitarias (`ios/MiniDeckTests`: framing, máquina de reconexión con reloj falso, casos adversariales, brillo, limpieza del Keychain y una prueba de humo contra un servidor en localhost) en el simulador de iOS más antiguo que traiga el runner. Xcode 16 no tiene simuladores de iOS 12, así que eso no prueba el arranque en el iPad. Si las pruebas fallan el run queda rojo, pero el `.ipa` se publica igual.

Aparte, el workflow **gitleaks** escanea todo el historial con [gitleaks](https://github.com/gitleaks/gitleaks) en cada push y pull request, y falla si detecta secretos.

Un run verde solo prueba que compila y pasa esas verificaciones. Que abra bien en iOS 12 se confirma instalándola en el iPad.

## Instalar en Windows

El servidor se puede instalar como app normal (ícono en la bandeja, arranque con la sesión, sin consola y con su propio node). Detalle en [installer/README.md](installer/README.md).

- **Construir** (en el mismo PC, así SmartScreen no aparece): node 26.14.0 e Inno Setup 7.1 o posterior; en la raíz del repo, `node installer/construir.mjs`. Sale `installer\Output\MiniDeck-Setup.exe` (nunca se versiona).
- **Instalar**: ejecutarlo. Va a `%LOCALAPPDATA%\Programs\MiniDeck` sin admin; solo la casilla del firewall pide un UAC.
- **Migrar desde el repo**: detén antes el MiniDeck del repo (`npm run autostart:stop` en `server/`), marca "Ya usaba MiniDeck desde el repo" y elige la carpeta `server`. El token se copia tal cual: el iPad no se vuelve a emparejar. El instalador retira la tarea programada del modo repo.
- **Red Privada**: el puerto solo se abre en redes privadas. Si Windows tiene tu red como Pública, el iPad no conecta: márcala como Privada en Configuración → Red e Internet → (tu red) → Tipo de perfil de red.
- **ffmpeg** no se incluye (`winget install Gyan.FFmpeg` o `screen.ffmpegPath`).
- **Desinstalar**: Configuración → Aplicaciones → MiniDeck. Por defecto **conserva** `%APPDATA%\MiniDeck` (token, botones, OBS, imágenes y logs), así que reinstalar no obliga a emparejar; solo si respondes Sí a "¿Borrar también tu configuración…?" se borran esos datos.

## Instalar en el iPad desde Windows

Necesitas un cable USB, [iTunes para Windows](https://www.apple.com/itunes/) (la versión de la web de Apple, no la de Microsoft Store), [Sideloadly](https://sideloadly.io/) y un Apple ID.

1. Entra a la pestaña **Actions** del repo y abre el último run verde de **iOS build**.
2. Al final de la página, en **Artifacts**, descarga `MiniDeck-ipa`. Hay que haber iniciado sesión en GitHub.
3. **GitHub entrega el artifact como `MiniDeck-ipa.zip`, no como `.ipa`.** Descomprímelo (clic derecho → *Extraer todo*) para obtener `MiniDeck.ipa`. Sideloadly no acepta el `.zip`.
4. Conecta el iPad por USB, desbloquéalo y toca **Confiar** si lo pide.
5. Abre Sideloadly, arrastra `MiniDeck.ipa` a la ventana, elige el iPad, escribe tu Apple ID y pulsa **Start**.
6. En el iPad: **Ajustes → General → Gestión de dispositivos**, toca tu Apple ID y luego **Confiar**.
7. Abre MiniDeck.

También se puede bajar por terminal con `gh run download --name MiniDeck-ipa`, que deja `MiniDeck.ipa` ya extraído.

Notas sobre la firma con un Apple ID gratuito:

- La firma dura 7 días. Después hay que repetir el paso 5.
- Sideloadly puede añadir un sufijo al bundle id (`cl.cognito.minideck`).
- La app no tiene ícono todavía: aparece con un ícono en blanco.

## Seguridad

El repo es público. No se commitean tokens, contraseñas, Apple ID, IPs, nombres de equipos ni rutas locales.

- Los valores sensibles van en archivos locales ignorados por git: `.env`, `*.local.json`, `config.local.*`, `secrets/`.
- Los ejemplos se publican como `.env.example` o `config.example.json`, con valores ficticios.
- El workflow no usa secrets (el build no se firma). Si alguno hiciera falta, va en GitHub Secrets, nunca en el YAML.
