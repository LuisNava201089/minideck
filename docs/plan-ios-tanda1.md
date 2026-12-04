# Plan iOS, tanda 1

Estado: aprobado. Cada sesión de construcción lee este documento antes de empezar.
Todas las sesiones terminan en UN solo IPA para probar en el iPad.

Reglas que mandan sobre este plan: `CLAUDE.md` (iOS 12.0, UIKit programático; prohibido SwiftUI, Combine, async/await, URLSessionWebSocketTask, SceneDelegate, SF Symbols, UITabBarAppearance y cualquier API 13+).

## 1. Qué tiene que hacer el build

1. Interfaz nueva de estilo oscuro, con tokens en un solo archivo.
   - Colores: fondo `#0D1015`, superficie `#161A21`, borde `#252B35`, texto `#F1F3F6`, secundario `#A9B6C8`, auxiliar `#8B95A5`.
   - Texto 24/17/15/13 (cifras grandes 64/32), tipografía del sistema, objetivos táctiles de 44 pt o más, radio de botón 18.
   - Botonera: grilla 5×3. Fondo del botón = su color al ~22 % sobre el fondo, borde al ~38 %, ícono de 52 pt en el color pleno arriba a la izquierda, etiqueta blanca abajo (máximo 2 líneas). Perfiles como píldoras. Arriba: equipo y estado de conexión en una píldora, y el botón de brillo.
   - Estados de botón: normal, presionado (se aclara), en curso (multi: "Paso N de M" con barra), listo (check 1 s), error con motivo corto, sin conexión (apagado), carpeta, interruptor activo (insignia MUTEADO), depende de OBS con OBS apagado (apagado + insignia), nombre largo (2 líneas).
   - Pantalla: video a toda la pantalla; controles en una cápsula flotante (selector de monitor, pausar, detener, pantalla completa, ⋯ con "Actualizar monitores"). Un toque los muestra u oculta; se ocultan solos a los 3 s. Datos técnicos (resolución, fps, retraso) en una píldora arriba a la derecha. Se elimina la línea de versión de abajo (pasa a Ajustes). Pantalla completa se queda.
   - Métricas: vista con estado vacío ("Las métricas llegan en la próxima versión").
   - Barra inferior: Botonera · Pantalla · Métricas, con punto verde en Pantalla si el video está en vivo.
2. Deslizar con un dedo entre las tres vistas, más tocar la barra. Ajuste "Deslizar en toda la pantalla" / "Solo en la barra" (por defecto: toda la pantalla). Un toque a un botón nunca se pierde por el gesto.
3. Video que no se corta: al cambiar de vista sigue llegando y al volver se ve al instante. Solo se detiene con Detener, al desconectarse o al pasar la app a segundo plano (y vuelve solo al regresar si estaba en vivo). El ciclo del video no depende del controlador de la vista.
4. Íconos: el welcome trae `icon` (nombre resuelto) por botón y carpeta; el set está en `icons/`. Un script los convierte a Swift (`UIBezierPath`), dibujado con `CAShapeLayer` en el color del botón. Nombre desconocido o ausente: ícono genérico, nunca un hueco.

## 2. Decisiones tomadas

- **Touch = mouse está descartado.** Se elimina la reserva "los toques de uno y dos dedos quedan para el control de mouse" (comentarios en `ios/MiniDeck/UI/ScreenViewController.swift:12` y `:226`). El toque y el deslizar con un dedo en Pantalla son definitivos. La sesión 4 borra esos comentarios.
- **Ajustes** vive en una hoja modal que se abre con un engranaje en la barra de arriba de la Botonera. Contiene: Deslizar, versión y Diagnóstico.
- **CI:** el IPA solo se publica si el job de pruebas pasa (sesión 1).
- **Swift de íconos generado y commiteado**, con un job que comprueba que está al día.
- **Palanca anotada, NO se construye en esta tanda:** si el Diagnóstico muestra CPU alta decodificando fuera de vista, la alternativa es dejar de decodificar cuando Pantalla no está a la vista y pedir un keyframe (`resync`) al volver. Cuesta perder el "al instante" (hay que esperar el keyframe).

## 3. PASO 1: cómo está hoy

Cada punto dice VERIFICADO (y con qué) o NO SÉ.

**a. Ciclo del video. VERIFICADO** (lectura de `ScreenViewController.swift`, `ScreenVideoPipeline.swift`, `H264Decoder.swift`).
- `ScreenViewController` crea y es dueño de `ScreenVideoPipeline` y de `ScreenDecoder` (init, líneas 86-107), y registra en la conexión quién recibe los cuadros.
- La sesión de VideoToolbox se crea en el primer keyframe con SPS y PPS (`ScreenVideoPipeline.swift:138-142`) y se suelta en `reset()` → `forget()` → `decoder.invalidate()`.
- Se corta al cambiar de pestaña porque `viewDidDisappear` llama `halt()` (`ScreenViewController.swift:145-153`): manda `stop` al servidor, resetea el pipeline, borra la imagen y sale de pantalla completa.

**b. Segundo plano. VERIFICADO** (`DeckViewController.swift:66-72`, `DeckConnection.swift:287-307` y `:353-366`, `ScreenViewController.swift:127-130`).
- Conexión: `enterBackground()` → `teardown()` cierra el socket y el estado queda `.paused`. Al volver, `enterForeground()` reconecta sola.
- Video: `halt()`. No vuelve al regresar, porque `screenWanted` queda en false en `teardown()` (`DeckConnection.swift:362`) y la vista queda en `.stopped`.
- Los observadores viven en el `viewDidLoad` de dos vistas distintas: el de la conexión depende de que la vista de la Botonera esté cargada.

**c. Barra inferior y 3 dedos. VERIFICADO** (`MainTabBarController.swift`, `ScreenViewController.swift:227-231`, `:369-376`, `:417-435`).
- `MainTabBarController` es un `UITabBarController` con 2 pestañas de solo texto (Botonera, Pantalla). Métricas no existe.
- Los 3 dedos son un `UITapGestureRecognizer` con `numberOfTouchesRequired = 3` sobre la vista de Pantalla. Solo actúa en pantalla completa: muestra u oculta los controles, que se ocultan solos a los 4 s.
- Pantalla completa oculta la `tabBar` y la barra de estado.
- No hay ningún otro gesto en la app.
- De las pestañas dependen hoy dos cosas: el brillo se restaura al salir de la Botonera (`DeckViewController.swift:82-86`) y el idle timer se reactiva en cada cambio de pestaña (`MainTabBarController.swift:51-53`).

**d. Emparejamiento. VERIFICADO en código; NO SÉ en la herramienta de instalación.**
- Token: Keychain, clase genérica, service `cl.cognito.minideck.token`, cuenta = UUID del equipo, `kSecAttrAccessibleAfterFirstUnlock`, sin access group (`TokenStore.swift:18-48`).
- Equipos (id, nombre, host, puerto), equipo seleccionado y último perfil: `UserDefaults.standard`, claves `devices.v1`, `selectedDevice.v1`, `profile.v1.<uuid>` (`DeviceStore.swift:13-54`).
- Si se BORRA la app, el emparejamiento se pierde a propósito: `KeychainLaunchCleanup` borra los tokens huérfanos en el primer arranque (`TokenStore.swift:94-104`).
- NO SÉ si instalar encima con la herramienta de sideload conserva el bundle id final y el equipo de firma: no se puede comprobar desde el repo (`project.yml` no tiene `DEVELOPMENT_TEAM` ni entitlements). En teoría, instalar encima sin borrar, con la misma cuenta, conserva Keychain y UserDefaults. Se comprueba en el paso 1 de la prueba en el iPad.

**e. Pruebas iOS en CI. VERIFICADO** (`.github/workflows/ios.yml`).
- Job `build`: IPA Release sin firma; revisa arm64, minos 12.0, sin `UIApplicationSceneManifest`, sin SwiftUI ni Combine enlazados (`libswift_Concurrency` es solo aviso).
- Job `test`: 376 pruebas XCTest en 19 archivos, en el simulador iOS más antiguo que trae Xcode 16.4 (no es iOS 12).
- Hoy, si las pruebas fallan, el IPA se publica igual. Solo se dispara con cambios en `ios/**` o en el propio workflow.

**Íconos. VERIFICADO** (`icons/index.json`, `server/src/icons.ts`, `server/src/buttons.ts:596`).
- 47 SVG de Lucide, `viewBox 0 0 24 24`, solo trazo (`fill="none"`, `stroke-width="2"`, extremos y uniones redondos). Elementos usados: `path`, `circle`, `rect`, `line`. Sin `g`, `transform`, `polyline`, `polygon` ni `ellipse`. 34 archivos usan arcos.
- El servidor manda siempre un nombre resuelto y conocido (`resolveIcon`). Un nombre desconocido solo llega a la app si el servidor tiene un set más nuevo que el IPA.
- La app todavía no lee `icon` (`Messages.swift` no lo parsea).

## 4. Diseño

### 4.1 Vistas y gesto

- **Contenedor propio** (`RootContainerViewController`) que reemplaza a `MainTabBarController`: un `UIScrollView` horizontal con paginado y las 3 vistas hijas siempre cargadas, más una barra inferior propia (un `UIView`, no `UITabBar`).
- Se descarta `UIPageViewController`: su scroll interno es privado, descarga las vistas vecinas y dispara los callbacks de aparición de forma poco predecible.
- En contra de lo elegido: lo que hoy hacen las pestañas solas (brillo, idle timer, barra de estado) hay que reenviarlo a mano. Por eso lleva prueba propia.
- Scroll del contenedor: `isPagingEnabled`, sin rebote, `isDirectionalLockEnabled`, `panGestureRecognizer.maximumNumberOfTouches = 1`.
- **Toques a botones:** un toque sin arrastre siempre llega al botón (`didSelectItemAt`). El paginado solo gana si el dedo se mueve en horizontal más allá del umbral del sistema (unos 10 pt); en ese caso el toque se cancela y el botón no se dispara. La grilla usa `delaysContentTouches = false` para que el estado presionado se vea al instante.
- **Barra inferior:** tocar cambia de vista; además tiene deslizar izquierda/derecha. Punto verde en Pantalla si el video está en vivo.
- **Ajuste "Solo en la barra":** `isScrollEnabled = false` en el contenedor; queda el deslizar sobre la barra y el toque. Se guarda en una clave nueva de UserDefaults; por defecto, toda la pantalla.
- **3 dedos:** se conserva tal cual (muestra u oculta los controles en pantalla completa). El paginado está limitado a 1 dedo, así que no compite. El toque simple de Pantalla usa `require(toFail:)` sobre el de 3 dedos.
- **Pantalla completa:** el deslizar sigue activo. La barra inferior se ve salvo cuando la vista actual es Pantalla y está en completa; al volver a Pantalla sigue en completa. En modo "Solo en la barra" hay que salir de completa para cambiar de vista.
- **Brillo e idle timer:** el contenedor avisa cada cambio de vista. Al salir de la Botonera se restaura el brillo (como hoy) y en cada cambio se reactiva el idle timer (como hoy).

### 4.2 Dueño del video

- **`ScreenSession`**, creado en `AppDelegate` junto con la conexión. Es el `DeckScreenDelegate` y registra los receptores de cuadros una sola vez. Es dueño de: modo, escalera, pipeline, decodificador JPEG, monitores y monitor elegido, respuestas de stop pendientes, reloj del servidor, latencia, medidor de fps y aviso.
- Todo su estado vive en el hilo principal, igual que hoy el de la vista. El modelo de hilos no cambia: cola de conexión → cola del pipeline → hilo principal.
- La vista de Pantalla solo se engancha como observador (referencia débil) y recibe estado y cuadros. Al engancharse recibe el último cuadro en el mismo momento.
- **Fuera de vista:** se decodifica siempre (H.264 necesita todos los cuadros en orden), se guarda un solo cuadro y no se manda a la capa mientras la página está totalmente fuera de pantalla. Durante el deslizamiento, con la página a medias, el video se ve en vivo.
- **Estados:** `stopped`, `running`, `paused`, `suspended`.
  - `running` + segundo plano → `suspended`: se resetea el pipeline (suelta la sesión de VideoToolbox) y se suelta el cuadro guardado. No se manda `stop`: la conexión se cierra igual.
  - `suspended` + primer `.connected` dentro de 60 s desde que la app volvió → `running`, con un solo `start` (mismo monitor y escalón).
  - `suspended` se cancela (→ `stopped`) con: Detener, cambio de equipo, token rechazado, falta de token o los 60 s.
  - `running` + desconexión con la app al frente → `stopped` con mensaje. No se reanuda al reconectar (como hoy).
  - `paused` o `stopped` + segundo plano: no se reanuda.
  - En `suspended` se ignoran las respuestas de pantalla rezagadas.
- **Un solo observador de ciclo de vida**, en `AppDelegate`: avisa primero a `ScreenSession` y después a la conexión. Se quitan los observadores de las vistas.
- La sesión nunca actúa directo al volver al frente: solo reacciona a la transición a `.connected`.

### 4.3 Consumo esperado en el iPad mini 2 (A7, 1 GB)

- **Estimación, no medido:** +20 a 40 MB sobre el reposo a 1440×1080 (buffers NV12 de ~2,3 MB cada uno, más cuadros de referencia). Es lo mismo que con el video a la vista, porque es el mismo pipeline; lo único que se ahorra fuera de vista es la composición.
- **CPU: NO SÉ.** La decodificación es por hardware; el costo de CPU lo mide el Diagnóstico. Si sale alta, aplica la palanca de la sección 2.
- En segundo plano real no se decodifica.

### 4.4 Íconos

- `scripts/gen-icons.mjs` (Node) lee `icons/index.json` y los SVG, convierte `circle`, `rect` y `line` a trazados, pasa todo a coordenadas absolutas y los arcos a curvas cúbicas, y escribe `ios/MiniDeck/UI/Icons.generated.swift`.
- El archivo generado tiene una función por ícono que arma un `UIBezierPath` en el espacio 24×24, más un ícono genérico propio del script (no depende del set).
- `Icons.path(named:)` devuelve siempre un trazado: nombre desconocido o ausente → genérico.
- Se dibuja con `CAShapeLayer`: sin relleno, trazo en el color del botón, extremos y uniones redondos, grosor 2 escalado al tamaño (52 pt en la Botonera).
- `Messages.swift` pasa a leer `icon` en botones y carpetas.
- **Generado y commiteado.** Un job en Ubuntu ejecuta el script en modo `--check` y falla si el archivo no está al día. Se agregan `icons/**` y `scripts/**` a los `paths` del workflow. `.gitattributes` fija LF en el archivo generado.
- En contra: un archivo generado en el repo puede quedar viejo; lo cubre el job.

## 5. Revisión adversarial del ciclo del video

Obligatoria en la sesión 1: una prueba por caso. Las pruebas deben verse fallar por una aserción antes de escribir el código.

1. Cambiar de vista con el video en vivo no manda `stop` ni resetea el pipeline.
2. Destruir la vista de Pantalla no corta los cuadros ni rompe nada (los receptores son de la sesión).
3. Al engancharse, la vista recibe el último cuadro antes de que llegue el siguiente.
4. Tras cambiar de monitor o resetear, el cuadro guardado se borra: nunca se muestra uno del monitor anterior.
5. Segundo plano en `running`: el pipeline se resetea antes de suspender; cuadros y fallos de la generación vieja se ignoran.
6. Ida y vuelta rápida de segundo plano, con el `.paused` todavía sin llegar al hilo principal: no se manda `start` a un socket cerrado.
7. Una respuesta `offline` rezagada no cancela la reanudación.
8. Un solo `start` al reanudar, aunque llegue un segundo welcome.
9. La conexión se cae justo antes de ir a segundo plano: queda `stopped` y no reanuda.
10. Segundo plano en `paused` o `stopped`: no reanuda.
11. Detener, cambio de equipo, token rechazado o los 60 s durante `suspended`: cancela, y un `.connected` posterior no arranca el video.
12. Desconexión con la app al frente: `stopped` con mensaje; reconectar no reanuda.
13. Aviso de segundo plano repetido, o volver al frente sin haber salido: sin efecto.
14. Fallo del decodificador sin vista enganchada: la escalera igual pide resync o baja de escalón, y el aviso queda guardado para cuando se vuelva.
15. Aviso de memoria: se suelta el cuadro guardado y el video sigue.
16. Respuestas de stop pendientes: se reinician con cada conexión nueva; una vieja no apaga un video recién reanudado.

## 6. Sesiones

Una tarea por sesión, en este orden. La app queda compilando y con pruebas en verde al final de cada una.

| # | Modelo | Tarea |
|---|---|---|
| 1 | Opus | Núcleo de video: `ScreenSession`, estados, observador único en `AppDelegate`, los 16 casos de la sección 5. Migrar las pruebas de Pantalla a la sesión sin debilitar aserciones. CI: el IPA solo se publica si el job de pruebas pasa. |
| 2 | Sonnet | Íconos: script, archivo generado, `Icons.path(named:)`, lectura de `icon` en `Messages.swift`, pruebas y job `--check`. |
| 3 | Opus | Contenedor paginado, gesto, barra inferior, Ajustes y Diagnóstico. Prueba propia de brillo e idle timer al cambiar de vista. Grep en CI contra `#available` y símbolos prohibidos. |
| 4 | Sonnet | Archivo de tokens y rediseño de Botonera (celda con todos sus estados, píldoras), Pantalla (cápsula, píldora técnica) y Métricas. Borra los comentarios de la reserva del mouse. |
| 5 | Opus, sesión nueva | Verificador independiente (no lee reportes) y subida de versión. Si sale NO LISTO, no se entrega el IPA. |

- Por qué Opus en 1 y 3: concurrencia y gesto, y una vuelta fallida cuesta una instalación en el iPad. En contra: son cinco contextos distintos; si la sesión 1 sale NO LISTO o da vueltas, se pasa a Fable sin reintentar.
- Por qué Sonnet en 2 y 4: trabajo acotado, con este plan y con pruebas que lo cubren.

## 7. Diagnóstico en pantalla

En Ajustes > Diagnóstico, con un botón "Copiar". Nunca muestra el token ni el host.

- **Sistema:** versión y build, versión de iOS, modelo, tiempo encendida, memoria actual y máxima, avisos de memoria, CPU de la app, estado térmico.
- **Video:** estado de la sesión, formato y tamaño, fps decodificados y fps mostrados, cuadros decodificados fuera de vista, cola máxima, desbordes, último fallo del decodificador, escalón, resyncs, latencia.
- **Segundo plano:** ciclos, y resultado de la última reanudación (milisegundos hasta el primer cuadro, o motivo de cancelación).
- **Gesto:** toques entregados a botones, toques cancelados por el paginado, cambios de vista por deslizar y por barra.
- **Conexión:** estado, reconexiones, último motivo.
- **Emparejamiento:** cantidad de equipos y si el seleccionado tiene token (sí/no).
- **Pantalla encendida:** estado del idle timer y reversiones (lo que hoy muestra la línea de abajo de Pantalla).

## 8. Prueba en el iPad

1. Antes de instalar, anotar equipo y perfil elegidos. Instalar encima, sin borrar la app. Abrir: debe seguir emparejado y en el mismo perfil.
2. Tocar 20 botones seguidos y rápido. En Diagnóstico, "toques entregados" debe decir 20 y "cancelados" 0.
3. Probar una carpeta (entrar y volver), cambiar de perfil, una multi (ver "Paso N de M"), el micrófono (insignia MUTEADO) y un botón de OBS con OBS apagado (apagado con insignia).
4. Bajar el brillo con el botón de la Botonera. Deslizar a Pantalla: el brillo vuelve al normal. Volver a la Botonera.
5. Dejar el iPad sin tocar más tiempo que el bloqueo automático, primero en la Botonera y después en Métricas: la pantalla no se apaga.
6. Iniciar el video. Deslizar a la Botonera, esperar 2 minutos tocando botones y volver: el video se ve al instante, sin tocar Iniciar. El punto verde de la barra estuvo encendido todo el rato.
7. En pantalla completa: un toque muestra y oculta los controles (se ocultan solos a los 3 s), tres dedos hacen lo mismo, deslizar cambia de vista y al volver sigue en completa.
8. Con el video en vivo, botón de inicio, esperar 10 s y volver: el video regresa solo. Repetir bloqueando el iPad 2 minutos.
9. Detener, ir a segundo plano y volver: el video NO regresa.
10. Con el video en vivo, cerrar el servidor: se detiene con mensaje. Abrirlo de nuevo: reconecta y el video no arranca solo.
11. En Ajustes, cambiar a "Solo en la barra": deslizar sobre la grilla ya no cambia de vista; sobre la barra, sí.
12. Dejar 15 minutos el video en vivo estando en la Botonera. Abrir Diagnóstico, tocar "Copiar" y pegarlo en el reporte.

## 9. QUÉ SE PUEDE ROMPER

- **Memoria al decodificar fuera de vista.** Un solo cuadro retenido; se suelta con el aviso de memoria. Medidor en Diagnóstico. En segundo plano real no se decodifica.
- **CPU o calor al decodificar fuera de vista.** No hay dato. Lo mide el Diagnóstico; la palanca está en la sección 2.
- **Video que no vuelve al regresar de segundo plano.** La Wi-Fi tarda en despertar, por eso la ventana de 60 s y no un solo intento. Diagnóstico dice el motivo.
- **Gesto que se traga toques.** Un toque con arrastre horizontal se toma como deslizar. Contador de entregados y cancelados.
- **Choque con los 3 dedos.** Paginado limitado a 1 dedo, `require(toFail:)` y prueba del reconocedor.
- **Brillo e idle timer.** Dependían de las pestañas; ahora del contenedor. Prueba propia y pasos 4 y 5 de la prueba en el iPad.
- **Carpetas, perfiles, OBS, micrófono y multi.** La lógica (`DeckNavigator`, `ObsLook`, `DeckConnection`) no se toca; solo cambia la celda. Las pruebas actuales deben pasar sin cambiarles aserciones.
- **Pruebas debilitadas al migrar.** Las 76 pruebas de Pantalla (`ScreenViewControllerTests`, `ScreenFullScreenTests`) pasan a apuntar a `ScreenSession`. El verificador las compara una por una.
- **Perder el emparejamiento al reinstalar.** No se tocan las claves de UserDefaults, el service del Keychain ni el bundle id. Borrar la app sí lo pierde (a propósito). Lo que haga la herramienta de sideload no está verificado: paso 1 de la prueba.
- **APIs de iOS 13+.** El compilador las frena con target 12.0; el grep de CI cubre `#available`. No cubre diferencias de comportamiento en iOS 12 real: el simulador de CI no es iOS 12.
- **CI.** Job nuevo de íconos, paths nuevos y el IPA condicionado a las pruebas: una prueba inestable ahora bloquea el IPA. Máximo 3 intentos.
- **Servidor con íconos más nuevos que el IPA.** Cae al genérico; nunca un hueco.
