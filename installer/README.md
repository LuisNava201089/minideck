# installer/

Todo lo que hace falta para construir el instalador de Windows de MiniDeck
(ver `docs/adr/001-empaquetado-windows.md` y `docs/plan-instalador.md`).
Nada construido entra al repo: `installer/Output/`, `installer/.cache/` y los
`.ico` están en `.gitignore`, y el workflow `binarios.yml` lo vuelve a comprobar.

## Contenido

- `icono/minideck.svg`: ícono propio de MiniDeck (un cuadrado con cuatro teclas,
  una de acento). Solo usa `<rect>` y `<circle>` con rellenos planos.
- `icono/generar-ico.mjs`: genera el `.ico` desde el SVG, sin dependencias.
- `test/`: pruebas de esta carpeta, con el runner de node.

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
