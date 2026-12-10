#!/usr/bin/env bash
# Build MAGI .dmg / .zip on macOS from the MAGI Mac build kit.
# Requirements: macOS 12+, Node.js 20+ (https://nodejs.org). Xcode is NOT required.
# Usage:  bash build-mac.sh            # builds for this Mac's CPU (arm64 or x64)
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js が見つかりません。https://nodejs.org から LTS をインストールしてください。" >&2
  exit 1
fi

# electron-builder lives in packaging/node_modules inside the kit.
if [ ! -d node_modules/electron-builder ]; then
  npm install --no-save --no-audit --no-fund electron-builder@26.16.1
fi

node build.mjs "$@"

echo
echo "完成: $(pwd)/dist"
ls -1 dist/*.dmg dist/*.zip 2>/dev/null || true
