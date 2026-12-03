# MiniDeck: reglas para Claude Code

## Forma de trabajo
- Una tarea por sesión. Primero el plan y "qué se puede romper"; PARA hasta el "dale" de Luis.
- Lee solo los archivos que nombra el prompt.
- Al terminar: commit, git pull --rebase, push, reporte de 10 a 15 líneas y PARAS.

## Seguridad (repo público)
- Cero tokens, claves, IPs reales, rutas de usuario o nombres de equipo en commits.
- Valores sensibles solo en archivos ignorados (*.local.json, .env, secrets/). Ejemplos con valores ficticios.
- Antes de cada commit: git diff --cached + gitleaks.
- No leas ni copies server/config.local.json. Stryker no copia *.local.json.

## Equipo de Luis
- PROHIBIDO interactuar con ventanas, apps o procesos ya abiertos. Pruebas reales de teclado o mouse solo en algo que la prueba abre y cierra, y con permiso.

## Servidor (/server)
- Funciona en Windows y macOS. Todo lo del SO va en src/platform/; nada de process.platform fuera de ahí.
- Corre como proceso del usuario, nunca como servicio ni daemon.
- El token del panel da control total del usuario (atajos como Win+R incluidos); allowShell solo bloquea el tipo shell, no es un sandbox. La protección es token + Host/Origin/Sec-Fetch-Site + escuchar solo en 127.0.0.1.

## App iOS (/ios)
- Target iOS 12.0, Swift 5, UIKit programático.
- PROHIBIDO: SwiftUI, Combine, async/await, URLSessionWebSocketTask, SceneDelegate, SF Symbols, UITabBarAppearance, cualquier API 13+.
- Red con Network.framework (NWConnection).

## Calidad
- Revisión adversarial obligatoria si toca concurrencia, red, login o timers: una prueba por caso encontrado.
- Modo ahorro: suite entera una vez al final; mutantes solo sobre código nuevo, una pasada; en CI máximo 3 intentos.
