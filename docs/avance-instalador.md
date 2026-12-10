# Avance del instalador

Lo actualiza el piloto automático (ver `docs/plan-instalador.md`, punto 10) después de cada paso. Para retomar si se corta: la primera fila que no esté `LISTO` (ni `OPCIONAL (no bloquea)`) es la siguiente.

Estados: `PENDIENTE` · `EN CURSO` · `EN REVISIÓN` (construida, espera a su verificador) · `LISTO` · `NO LISTO` · `DETENIDO` (con motivo) · `ESPERA A LUIS` (pasos U) · `OPCIONAL (no bloquea)` (U1: el piloto la salta).

Solo estado, commit y veredicto: aquí no van reportes de los constructores (los verificadores no leen este archivo).

| Fila | Qué | Estado | Último commit | Veredicto | Vueltas NO LISTO | CI fallidos | Detenido por |
|---|---|---|---|---|---|---|---|
| I0 | Plan, reconciliación del ADR y agentes | LISTO | (este commit) | — | 0 | 0 | — |
| I1 | node: modo `--bandeja`, `--solo-local`, salida 4, `#emparejar` | EN REVISIÓN | `800f15b` | suite OK (C5: 1382 pruebas, typecheck) | 0 | 0 | — |
| I2 | Migración: `iconos/` y origen en uso (código 5) | EN REVISIÓN | `097e346` | suite OK (C5: 1423 pruebas, typecheck) | 0 | 0 | — |
| I3 | `--borrar-datos` y retiro seguro de la tarea del repo | EN REVISIÓN | `fb4b410` | suite OK (C5: 1468 pruebas, typecheck) | 0 | 0 | — |
| V-S | Verificador del servidor (`8eb7bf6`..fin de I3) | EN CURSO (verificador vuelta 3) | `2e487c1` | vuelta 3 arreglada (C8), suite OK (C5: 1505 pruebas, typecheck), CI OK; vuelta 2: NO LISTO — 1º: "detener solo mata un PID confirmado": `autostart.ts:160,198-205` + `instance.ts:63-68` matan con `/T /F` un node.exe ajeno que heredó el PID; mismo origen: `migrate.ts:88-90` da 5 con el repo detenido (bucle Reintentar). Vuelta 1: `.url` en unidad de red (arreglado en `7772a72`) | 2 | 0 | — (Luis autorizó vuelta 3 solo para C8; es la última) |
| I4 | Ícono propio y generador `.ico` | PENDIENTE | — | — | — | — | — |
| I5 | Bandeja C# | PENDIENTE | — | — | — | — | — |
| I6 | Construcción de `dist\` y CI de Windows | PENDIENTE | — | — | — | — | — |
| U0 | Luis instala Inno Setup 7 (anota la versión aquí) | LISTO | — | Inno Setup 7.1.1; ISCC en `C:Program FilesInno Setup 7ISCC.exe` (ruta de C1; `construir.mjs` aún no existe, lo confirma I6) | — | — | — |
| I7 | Instalador Inno y archivo de Sandbox | PENDIENTE | — | — | — | — | — |
| I7b | Prueba de instalación en CI (job "instalar") | PENDIENTE | — | — | — | — | — |
| V-I | Verificador del instalador (inicio de I4..fin de I7b) | PENDIENTE | — | — | 0 | — | — |
| U1 | Luis: prueba en Windows Sandbox (pasos que fallaron y respuesta del paso 4) | OPCIONAL (no bloquea) | — | — | — | — | — |
| I8 | Documentación y cierre del ADR | PENDIENTE | — | — | — | — | — |
| U2 | Luis: instalar en el PC real y probar (pasos que fallaron y respuesta del paso 9) | PENDIENTE | — | — | — | — | — |

## Rangos para los verificadores

El piloto los completa al llegar a cada verificador.

- V-S: `8eb7bf6` .. `2e487c1` (vuelta 1: `8eb7bf6` .. `fb4b410`; vuelta 2: .. `7772a72`)
- V-I: `<primer commit de I4>` .. `<último commit de I7b>`
