#!/bin/zsh
# Checks the Mac app, on a Mac with Xcode 26: that Core still builds for the iPhone, that the app builds, and that its
# tests pass. `macos/check.sh` runs the unit tests (CoreTests), which take seconds. `macos/check.sh ui` also runs the
# tests that click and type in the real app on the demo's saved answers (UITests), which take a few minutes and need
# a Mac whose screen can be driven. Other arguments go to xcodebuild, such as -only-testing:UITests/SessionTests.
# macos/AGENTS.md says when to run which.
set -e
cd "${0:A:h}"
only=(-only-testing:CoreTests)
if [[ $1 == ui ]]; then only=(); shift; fi
echo "Core for the iPhone"
xcrun swiftc -typecheck -sdk "$(xcrun --sdk iphoneos --show-sdk-path)" -target arm64-apple-ios26.0 -swift-version 5 -D DEBUG Core/*.swift
echo "Build and tests"
xcodebuild test -project TinyHarness.xcodeproj -scheme TinyHarness -destination 'platform=macOS' -derivedDataPath ${TH_BUILD:-/tmp/th-build} \
	CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= $only "$@" 2>&1 | grep -E "^/.*(error|warning):|^(Core|TinyHarness|CoreTests|UITests)/.*(error|warning):|^error:|Test Case .*(passed|failed)|^\s+Executed|\*\* (TEST|BUILD)" | sed "s|$PWD/||" || true
exit ${pipestatus[1]}
