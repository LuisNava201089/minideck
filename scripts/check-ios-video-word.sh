#!/usr/bin/env bash
# Falla si el Swift de la app o de las pruebas escribe "vídeo" con tilde: en la
# app se escribe "video" (B3a, punto 3d).
#
# Excepción temporal: ScreenSession.swift, ScreenVideoPipeline.swift y
# H264Decoder.swift son de B3b. Quitar la excepción en B3b.
#
# Uso: scripts/check-ios-video-word.sh [carpeta]   (por defecto, ios/)
set -euo pipefail

ROOT="${1:-$(cd "$(dirname "$0")/.." && pwd)/ios}"

# Quitar la excepción en B3b.
EXCLUDED=(ScreenSession.swift ScreenVideoPipeline.swift H264Decoder.swift)

found=0
checked=0
while IFS= read -r -d '' file; do
  name="$(basename "$file")"
  skip=0
  for excluded in "${EXCLUDED[@]}"; do
    [ "$name" = "$excluded" ] && skip=1
  done
  [ "$skip" -eq 1 ] && continue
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
