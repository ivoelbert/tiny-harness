#!/bin/zsh
# Package the app that CI signed and notarized (.github/sign-mac.sh, .github/notarize-mac.sh). Without an argument, build and sign ad hoc.
# The build number is the count of commits on this branch, so every later build has a larger one, and the app offers
# an update when the newest release's is larger than its own (TinyHarness/Updater.swift).
set -e
cd "${0:A:h}"
number=${BUILD_NUMBER:-$(git rev-list --count HEAD 2>/dev/null || echo 1)}
build=$(mktemp -d)
stage=$(mktemp -d)
trap 'rm -rf $build $stage' EXIT
if [[ -n $1 ]]; then
	ditto "$1" "$stage/tiny-harness.app"
else
	xcodebuild -project TinyHarness.xcodeproj -scheme TinyHarness -configuration Release -derivedDataPath $build \
		ARCHS=arm64 CODE_SIGN_ENTITLEMENTS=Microphone.entitlements CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= \
		CURRENT_PROJECT_VERSION=$number -quiet build
	ditto $build/Build/Products/Release/tiny-harness.app $stage/tiny-harness.app
	codesign --force --deep --sign - --options runtime --entitlements Microphone.entitlements $stage/tiny-harness.app
fi
# Both signing modes must handle the web page's Open in app action.
scheme=$(plutil -extract CFBundleURLTypes.0.CFBundleURLSchemes.0 raw -o - "$stage/tiny-harness.app/Contents/Info.plist")
[[ $scheme == tinyharness-session ]] || { echo "Missing session URL scheme" >&2; exit 1; }
ln -s /Applications $stage/Applications
hdiutil create -ov -volname tiny-harness -srcfolder $stage -format UDZO tiny-harness-arm64.dmg >/dev/null
echo "$PWD/tiny-harness-arm64.dmg"
