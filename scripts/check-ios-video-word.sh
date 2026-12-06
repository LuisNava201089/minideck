#!/usr/bin/env bash
# Falla si el Swift de la app o de las pruebas escribe "vídeo" con tilde: en la
# app se escribe "video" (B3a, punto 3d; sin excepciones desde B3b).
#
# Uso: scripts/check-ios-video-word.sh [carpeta]   (por defecto, ios/)
set -euo pipefail

ROOT="${1:-$(cd "$(dirname "$0")/.." && pwd)/ios}"

found=0
checked=0
while IFS= read -r -d '' file; do
  checked=$((checked + 1))
  hits="$(grep -n -i 'vídeo' "$file" || true)"
  if [ -n "$hits" ]; then
    while IFS= read -r hit; do
      echo "\"vídeo\" (se escribe \"video\"): ${file#"$ROOT"/}:$hit"
    done <<< "$hits"
    found=1
  fi
done < <(find "$ROOT" -name '*.swift' -not -path '*/build/*' -not -path '*/.build/*' -print0)

if [ "$checked" -eq 0 ]; then
  echo "No se encontró ningún .swift en $ROOT" >&2
  exit 2
fi
if [ "$found" -ne 0 ]; then
  echo "Hay \"vídeo\" con tilde (ver arriba)." >&2
  exit 1
fi
echo "\"video\" sin tilde: OK ($checked archivos)"
