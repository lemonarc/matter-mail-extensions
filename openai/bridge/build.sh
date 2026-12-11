#!/bin/sh
# Builds the plugin's bridge (main.swift) as a universal macOS binary at matter-mail/server/matter-mail-bridge, signs it
# with a Developer ID (hardened runtime) and, when App Store Connect API key details are set, notarizes it.
#
#   SIGN_IDENTITY="Developer ID Application: …" \
#   NOTARY_KEY_PATH=~/.appstoreconnect/private_keys/AuthKey_XXXX.p8 NOTARY_KEY_ID=XXXX NOTARY_ISSUER=… \
#   ./openai/bridge/build.sh
#
# Without SIGN_IDENTITY it signs ad hoc (fine for the tests, not for publishing). A bare binary can't be stapled:
# Gatekeeper finds its notarization ticket online the first time it runs.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out="$here/../matter-mail/server/matter-mail-bridge"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"

for arch in arm64 x86_64; do
  xcrun swiftc -O -swift-version 5 -target "$arch-apple-macos12" "$here/main.swift" -o "$work/bridge-$arch"
done
lipo -create "$work/bridge-arm64" "$work/bridge-x86_64" -output "$work/matter-mail-bridge"
strip -x "$work/matter-mail-bridge" 2>/dev/null || true

if [ -n "${SIGN_IDENTITY:-}" ]; then
  codesign --force --options runtime --timestamp --identifier app.mattermail.plugin-bridge \
    --sign "$SIGN_IDENTITY" "$work/matter-mail-bridge"
else
  codesign --force --sign - --identifier app.mattermail.plugin-bridge "$work/matter-mail-bridge"
fi
codesign --verify --strict --verbose=1 "$work/matter-mail-bridge"

if [ -n "${SIGN_IDENTITY:-}" ] && [ -n "${NOTARY_KEY_ID:-}" ]; then
  ditto -c -k "$work/matter-mail-bridge" "$work/bridge.zip"
  xcrun notarytool submit "$work/bridge.zip" --key "$NOTARY_KEY_PATH" --key-id "$NOTARY_KEY_ID" \
    --issuer "$NOTARY_ISSUER" --wait
fi

mkdir -p "$(dirname "$out")"
cp "$work/matter-mail-bridge" "$out"
lipo -archs "$out"
echo "Built $out"
