#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
test_root="$(mktemp -d)"
trap 'rm -rf -- "$test_root"' EXIT
mkdir "$test_root/functions"
cp "$root/firebase.json" "$root/firestore.rules" "$root/firestore.indexes.json" "$test_root/"
cp "$root/functions/"{access,domain,index,payments,yookassa}.js "$root/functions/package.json" "$test_root/functions/"
cp -R "$root/functions/test" "$test_root/functions/"
ln -s "$root/functions/node_modules" "$test_root/functions/node_modules"

# Dummy values stay in the temporary demo project. The preload forbids real gateway traffic.
printf '%s\n' YOOKASSA_SHOP_ID=emulator YOOKASSA_RETURN_URL=https://example.test/return > "$test_root/functions/.env.local"
printf '%s\n' YOOKASSA_SECRET_KEY=unused-emulator > "$test_root/functions/.secret.local"
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--require=$test_root/functions/test/gateway-preload.js"
cd "$test_root"
if [[ -n "${FIREBASE_CLI_JS:-}" ]]; then
  cli=(node "$FIREBASE_CLI_JS")
else
  cli=(npx --yes firebase-tools@14.22.0)
fi
"${cli[@]}" emulators:exec --project demo-hleb-kroshka --only auth,firestore,functions 'node functions/test/integration.js'
