#!/usr/bin/env bash
# Falla si el Swift de la app o de las pruebas usa algo prohibido para iOS 12
# (CLAUDE.md, sección App iOS): APIs 13+, SwiftUI, Combine, async/await,
# URLSessionWebSocketTask, SceneDelegate, SF Symbols, UITabBarAppearance.
# Ignora los comentarios de línea (lo que va después de //, salvo el // de una URL).
#
# Uso: scripts/check-ios-apis.sh [carpeta]   (por defecto, ios/)
set -euo pipefail

ROOT="${1:-$(cd "$(dirname "$0")/.." && pwd)/ios}"

PATTERNS=(
  '#available'
  '#unavailable'
  '@available\(.*iOS[[:space:]]*,?[[:space:]]*(introduced:[[:space:]]*)?(1[3-9]|[2-9][0-9])'
  # import de SwiftUI/Combine con prefijo (@_implementationOnly, @testable...) o de un símbolo suelto
  '(^|[^A-Za-z0-9_])import[[:space:]]+((struct|class|enum|protocol|func|var|let|typealias)[[:space:]]+)?(SwiftUI|Combine)([^A-Za-z0-9_]|$)'
  '(^|[^A-Za-z0-9_])await([^A-Za-z0-9_]|$)'
  '(^|[^A-Za-z0-9_])async[[:space:]]+(let|throws|var)([^A-Za-z0-9_]|$)'
  '\)[[:space:]]+async([^A-Za-z0-9_]|$)'
  '@MainActor'
  'URLSessionWebSocketTask'
  'SceneDelegate'
  'UIWindowScene'
  'UIImage\(systemName'
  'UITabBarAppearance'
  'UINavigationBarAppearance'
  'overrideUserInterfaceStyle'
)

found=0
checked=0
while IFS= read -r -d '' file; do
  checked=$((checked + 1))
  # Quita los comentarios de línea antes de buscar; conserva la numeración.
  # Un "//" precedido de ":" es parte de una URL (http://...), no un comentario.
  stripped="$(sed -E 's#(^|[^:])//.*$#\1#' "$file")"
  for pattern in "${PATTERNS[@]}"; do
    hits="$(printf '%s\n' "$stripped" | grep -nE -- "$pattern" || true)"
    if [ -n "$hits" ]; then
      while IFS= read -r hit; do
        echo "PROHIBIDO ($pattern): ${file#"$ROOT"/}:$hit"
      done <<< "$hits"
      found=1
    fi
  done
done < <(find "$ROOT" -name '*.swift' -not -path '*/build/*' -not -path '*/.build/*' -print0)

if [ "$checked" -eq 0 ]; then
  echo "No se encontró ningún .swift en $ROOT" >&2
  exit 2
fi
if [ "$found" -ne 0 ]; then
  echo "Hay usos prohibidos para iOS 12 (ver arriba)." >&2
  exit 1
fi
echo "APIs de iOS 12: OK ($checked archivos)"
