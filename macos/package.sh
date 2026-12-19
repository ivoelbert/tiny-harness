#!/bin/zsh
# Builds the Mac app for Apple silicon and packs it into tiny-harness-arm64.dmg, next to this script: open the
# disk image and drag the app to Applications. The app is signed ad hoc, so the first open asks for approval in
# System Settings, Privacy & Security, until it is signed with a Developer ID and notarized.
# The build number is the count of commits on this branch, so every later build has a larger one, and the app offers
# an update when the newest release's is larger than its own (TinyHarness/Updater.swift).
set -e
cd "${0:A:h}"
number=${BUILD_NUMBER:-$(git rev-list --count HEAD 2>/dev/null || echo 1)}
build=$(mktemp -d)
stage=$(mktemp -d)
trap 'rm -rf $build $stage' EXIT
xcodebuild -project TinyHarness.xcodeproj -scheme TinyHarness -configuration Release -derivedDataPath $build \
	ARCHS=arm64 CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= \
	CURRENT_PROJECT_VERSION=$number -quiet build
ditto $build/Build/Products/Release/tiny-harness.app $stage/tiny-harness.app
codesign --force --deep --sign - --options runtime --entitlements Microphone.entitlements $stage/tiny-harness.app
ln -s /Applications $stage/Applications
hdiutil create -ov -volname tiny-harness -srcfolder $stage -format UDZO tiny-harness-arm64.dmg >/dev/null
echo "$PWD/tiny-harness-arm64.dmg"
