#!/usr/bin/env bash
# Build the extension and zip it for the Chrome Web Store.
# Usage: tools/package-store.sh   (writes release/chess-board-vision-<version>.zip)
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p "require('./manifest.json').version")
rm -rf dist
npm run build
mkdir -p release
out="release/chess-board-vision-${version}.zip"
rm -f "$out"
(cd dist && zip -qr -X "../$out" . -x '.*' -x '__MACOSX/*')
grep -qE 'localhost|127\.0\.0\.1' dist/manifest.json && { echo "manifest mentions localhost" >&2; exit 1; }
echo "$out $(du -h "$out" | cut -f1)"
