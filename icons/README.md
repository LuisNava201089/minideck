# Íconos de MiniDeck

Set de íconos de los botones. Lo usan el servidor (valida el campo `icon` y manda el nombre resuelto en el welcome), el panel (selector y vista previa) y la app del iPad (trazados generados con `scripts/gen-icons.mjs`).

- **Origen:** [Lucide](https://lucide.dev), paquete npm `lucide-static` **1.87.0** (anotado también en `index.json`, campo `source`).
- **Licencia:** ISC, con la parte de Feather bajo MIT. El texto completo está en [`LICENSE`](LICENSE) y tiene que viajar con los íconos (repo, instalador y app).
- **`index.json`:** nombre → archivo. Es la **única** lista de nombres válidos. Cada nombre tiene su archivo y cada `.svg` de esta carpeta tiene su nombre; si no, el servidor no arranca.
- **Formato:** SVG de trazo, 24×24, `stroke-width` 2, sin relleno. Solo `path`, `circle`, `ellipse`, `line`, `rect` y `polyline`, sin comentarios, estilos, enlaces ni scripts. El servidor valida cada archivo al cargarlo (`server/src/icons.ts`) con una lista blanca de elementos y atributos.
- **Ícono por defecto** de cada tipo de acción: tabla `DEFAULT_ICONS` en `server/src/icons.ts`. Todos esos nombres tienen que estar aquí.

## Agregar un ícono

1. Copiar el `.svg` de `lucide-static` de la **misma versión**, quitando el comentario de licencia y el atributo `class` (el `<svg>` debe quedar con los atributos de los demás).
2. Agregarlo a `index.json`.
3. Desde la raíz del repo, `node scripts/gen-icons.mjs` y commitear el Swift que usa la app del iPad (`ios/MiniDeck/UI/Icons.generated.swift`); el CI falla si queda viejo. El script convierte `path`, `circle`, `rect` y `line`.
4. `npm test` en `server/`: comprueba que índice y archivos coinciden y que el SVG pasa la validación.

Para cambiar de versión de Lucide, actualizar todos los archivos juntos, el campo `source` y `LICENSE`.
