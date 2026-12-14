#!/bin/bash
# Builds Ava's macOS helpers (ava-hands, ava-ocr, ava-wake) for this Mac's processor into the given folder.
#   native/mac/build.sh assets            (Xcode's command line tools, macOS 12 or later)
# Each one carries a small Info.plist (the reasons macOS shows when asking for the microphone and speech
# recognition) and an ad-hoc signature, which Apple silicon needs to run any program.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="${1:?usage: build.sh <out-dir>}"
mkdir -p "$OUT"
ARCH="${ARCH:-$(uname -m)}"
TARGET="${ARCH}-apple-macos12.0"
SHARED=("$HERE"/shared/*.swift)
for tool in hands ocr wake; do
  echo "building ava-$tool ($TARGET)"
  xcrun swiftc -O -swift-version 5 -target "$TARGET" \
    -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$HERE/Info.plist" \
    "${SHARED[@]}" "$HERE/$tool/main.swift" -o "$OUT/ava-$tool"
  codesign --force --sign - --identifier "com.ghostline.app.ava-$tool" "$OUT/ava-$tool"
done
ls -l "$OUT"/ava-hands "$OUT"/ava-ocr "$OUT"/ava-wake
