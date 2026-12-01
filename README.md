# MiniDeck

App para iPad mini 2 (iOS 12.5.7) que funcionará como botonera y espejo de pantalla de un PC/Mac por red local.

Estado actual: app "hello world" con dos pestañas (Botonera y Pantalla) y servidor que autentica clientes y ejecuta botones. La app todavía no se conecta al servidor.

## Estructura

| Carpeta | Contenido |
|---|---|
| `ios/` | App iOS (Swift 5, UIKit programático, iOS 12.0+). El proyecto de Xcode se genera con [XcodeGen](https://github.com/yonaskolb/XcodeGen) desde `ios/project.yml`; el `.xcodeproj` no se commitea. |
| `server/` | Servidor Node + TypeScript: autentica a la app por TCP en la LAN y ejecuta los botones. Ver [server/README.md](server/README.md). |
| `.github/workflows/ios.yml` | Compila la app en GitHub Actions y publica un `.ipa` sin firmar. Solo corre si cambia `ios/` o el propio workflow. |
| `.github/workflows/gitleaks.yml` | Escanea el repo con gitleaks en todos los push y pull requests. |

## Compilación

La app se compila solo en GitHub Actions (runner macOS con Xcode 16.4 fijado), en cada push a `main` que toque `ios/` o el workflow, o a mano desde **Actions → iOS build → Run workflow**.

El workflow además verifica que el binario sea solo `arm64`, que el mínimo sea iOS 12.0 y que el `Info.plist` no declare escenas (iOS 13+).

Aparte, el workflow **gitleaks** escanea todo el historial con [gitleaks](https://github.com/gitleaks/gitleaks) en cada push y pull request, y falla si detecta secretos.

Un run verde solo prueba que compila y pasa esas verificaciones. Que abra bien en iOS 12 se confirma instalándola en el iPad.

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
