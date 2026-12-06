#!/usr/bin/env bash
# Prueba de scripts/check-ios-apis.sh: cada archivo de scripts/test-cases/ios-apis/bad
# debe hacerlo fallar (salida 1) y la carpeta good debe pasar (salida 0).
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
CASES="$HERE/test-cases/ios-apis"
fail=0

for f in "$CASES"/bad/*.swift; do
  tmp="$(mktemp -d)"
  cp "$f" "$tmp/"
  if bash "$HERE/check-ios-apis.sh" "$tmp" >/dev/null 2>&1; then
    echo "FALLA: $(basename "$f") debía ser rechazado"
    fail=1
  else
    echo "ok (rechazado): $(basename "$f")"
  fi
  rm -rf "$tmp"
done

if bash "$HERE/check-ios-apis.sh" "$CASES/good" >/dev/null 2>&1; then
  echo "ok (aceptados): good/"
else
  echo "FALLA: good/ debía pasar"
  bash "$HERE/check-ios-apis.sh" "$CASES/good" || true
  fail=1
fi
exit "$fail"
