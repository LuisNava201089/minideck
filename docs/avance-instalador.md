# Avance del instalador

Lo actualiza el piloto automático (ver `docs/plan-instalador.md`, punto 10) después de cada paso. Para retomar si se corta: la primera fila que no esté `LISTO` (ni `OPCIONAL (no bloquea)`) es la siguiente.

Estados: `PENDIENTE` · `EN CURSO` · `LISTO` (construida, espera a su verificador) · `LISTO` · `NO LISTO` · `DETENIDO` (con motivo) · `ESPERA A LUIS` (pasos U) · `OPCIONAL (no bloquea)` (U1: el piloto la salta).

Solo estado, commit y veredicto: aquí no van reportes de los constructores (los verificadores no leen este archivo).

| Fila | Qué | Estado | Último commit | Veredicto | Vueltas NO LISTO | CI fallidos | Detenido por |
|---|---|---|---|---|---|---|---|
| I0 | Plan, reconciliación del ADR y agentes | LISTO | (este commit) | — | 0 | 0 | — |
| I1 | node: modo `--bandeja`, `--solo-local`, salida 4, `#emparejar` | LISTO | `800f15b` | suite OK (C5: 1382 pruebas, typecheck) | 0 | 0 | — |
| I2 | Migración: `iconos/` y origen en uso (código 5) | LISTO | `097e346` | suite OK (C5: 1423 pruebas, typecheck) | 0 | 0 | — |
| I3 | `--borrar-datos` y retiro seguro de la tarea del repo | LISTO | `fb4b410` | suite OK (C5: 1468 pruebas, typecheck) | 0 | 0 | — |
| V-S | Verificador del servidor (`8eb7bf6`..fin de I3) | LISTO | `2e487c1` | LISTO por decisión de Luis: hueco C4 lanzador movido a I5 (C9); C10 límite conocido. Vuelta 3: NO LISTO — 1º: promesa C4 "el lanzador C# no ejecuta nada fuera de su ruta fija" sin prueba: `server/tools/arranque/MiniDeckOculto.cs:41-55` (el código cumple, pero una mutación que ejecuta `args[2]` pasa las 34 pruebas de `arranque-tarea.test.ts`). C8 cumple. Caso sin probar (C7): 4 unidades de red colgadas llenan los 4 hilos de libuv y C: queda sin datos (`platform/metrics.ts:57-93`). Suite 1505/1505, typecheck, test:ataque OK. Vuelta 2: PID reutilizado (arreglado en `2e487c1`). Vuelta 1: `.url` en red (arreglado en `7772a72`) | 3 | 0 | — |
| I4 | Ícono propio y generador `.ico` | LISTO | `ce821a5` | CI OK; node --test installer/test/ 30/30 (no toca server/) | 0 | 0 | — |
| I5 | Bandeja C# | LISTO | `63f0cd1` | CI OK; installer/test 83/83 según constructor (no toca server/) | 0 | 0 | — |
| I6 | Construcción de `dist\` y CI de Windows | LISTO | `df844e3` | CI OK (instalador, binarios, gitleaks); 1 fallo de CI en `0b17dcc` (TEMP corto 8.3 en el runner), arreglado en `df844e3` (no toca server/) | 0 | 1 | — |
| U0 | Luis instala Inno Setup 7 (anota la versión aquí) | LISTO | — | Inno Setup 7.1.1; ISCC en `C:\Program Files\Inno Setup 7\ISCC.exe` (ruta de C1; en I6 `construir.mjs` encontró Inno Setup 7.1.1) | — | — | — |
| I7 | Instalador Inno y archivo de Sandbox | LISTO | `e46acd7` | vuelta 1 (decisión de Luis): migración en dos páginas, la carpeta se salta sin la casilla; CI OK con job "instalar" 41 PASA, 0 FALLA. Antes: CI OK (instalador, binarios, gitleaks); MiniDeck-Setup.exe 0.1.0 construido en el PC sin ejecutar, ISCC 7.1.1 (no toca server/) | 0 | 0 | — |
| I7b | Prueba de instalación en CI (job "instalar") | LISTO | `d85ee7c` | job "instalar" verde en `e46acd7` (41 PASA, 0 FALLA; script sin cambios). Antes: job "instalar" rojo: 14 PASA, 27 FALLA; `MiniDeck-Setup.exe /VERYSILENT` sale con 1 sin instalar: la página de migración de `MiniDeck.iss` (I7, `TInputDirWizardPage`) valida su campo vacío aunque la casilla esté desmarcada ("Debe introducir una ruta completa…"). Guarda, PASA/FALLA y token oculto funcionaron. gitleaks y binarios OK | 0 | 1 | — |
| V-I | Verificador del instalador (inicio de I4..fin de I7b) | LISTO | `5d37e16` | vuelta 2: LISTO — falta prueba (no pedida) de `npm ci --omit=dev --ignore-scripts` (`construir.mjs:505`) y de `*.ico` en .gitignore; caso sin probar: `--firewall estado` solo mira el nombre de las reglas (`MiniDeck.cs:1153`, `MiniDeck.iss:404`), reglas preexistentes con esos nombres y la vieja quedan; pendientes de U2: 0 UAC al actualizar, bandeja abierta (12b). 264/264 x2, dist por lista blanca, CI 41 PASA. Antes: vuelta 1 arreglada (C9 corregido con pruebas, KILL_ON_JOB_CLOSE con prueba, C11 sin AppMutex); CI OK, job "instalar" 41 PASA, 0 FALLA; vuelta 1: NO LISTO — 1º: C9 no se cumple en `server/tools/arranque/MiniDeckOculto.cs:42,54-55` (FileName sale de `args[0]`, `args[1]` llega a Arguments) y `installer/test/lanzadores-cs.test.mjs:37` lo permite; choca con "MiniDeckOculto.cs no se toca" (punto 2). 2º: `KILL_ON_JOB_CLOSE` (`MiniDeck.cs:940`) sin prueba (sin el flag, bandeja.test 32/32). Sin probar: 0 UAC al actualizar; AppMutex antes de PrepareToInstall al actualizar con la bandeja abierta (`MiniDeck.iss:189`). Paso 3 OK (solo "regresión:" pasan sin código), 253/253 x2, dist por lista blanca, SHA256 de node OK, CI OK | 1 | — | — (Luis decidió: C9 corregido, prueba KILL_ON_JOB_CLOSE, C11 sin AppMutex) |
| U1 | Luis: prueba en Windows Sandbox (pasos que fallaron y respuesta del paso 4) | OPCIONAL (no bloquea) | — | — | — | — | — |
| I8 | Documentación y cierre del ADR | LISTO | `3989454` | CI OK (instalador con job "instalar", binarios, gitleaks); suite OK (C5: 1505 pruebas, typecheck; solo cambió server/README.md) | 0 | 0 | — |
| U2 | Luis: instalar en el PC real y probar (pasos que fallaron y respuesta del paso 9) | ESPERA A LUIS | — | — | — | — | Regla 1: prueba manual en el PC |

## Rangos para los verificadores

El piloto los completa al llegar a cada verificador.

- V-S: `8eb7bf6` .. `2e487c1` (vuelta 1: `8eb7bf6` .. `fb4b410`; vuelta 2: .. `7772a72`)
- V-I: `621ee89` .. `5d37e16` (vuelta 1: .. `e46acd7`; último de I7b: `d85ee7c`)
