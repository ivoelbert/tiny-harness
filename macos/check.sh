#!/bin/zsh
# Checks the Mac app and the iPhone app, on a Mac with Xcode 26: that the iPhone app builds, that the Mac app builds,
# and that its tests pass. `macos/check.sh` runs the unit tests (CoreTests), which take seconds. `macos/check.sh ui`
# also runs the tests that click and type in the real Mac app on the demo's saved answers (UITests), which take a few
# minutes and need a Mac whose screen can be driven. `macos/check.sh phone` runs the tests that tap and type in the
# iPhone app (PhoneUITests) in a simulator, TH_PHONE or an iPhone 17 Pro, which take about four minutes. Other
# arguments go to xcodebuild, such as -only-testing:UITests/SessionTests. macos/AGENTS.md says when to run which.
set -e
cd "${0:A:h}"
show() {
	grep -E "^/.*(error|warning):|^(Core|TinyHarness|Phone|CoreTests|UITests|PhoneUITests)/.*(error|warning):|^error:|Test Case .*(passed|failed)|^\s+Executed|\*\* (TEST|BUILD)" | sed "s|$PWD/||" || true
}
phone=(-project TinyHarness.xcodeproj -scheme Phone -derivedDataPath ${TH_PHONE_BUILD:-/tmp/th-phone} CODE_SIGNING_ALLOWED=NO)
if [[ $1 == phone ]]; then
	shift
	echo "The iPhone app's tests"
	xcodebuild test $phone -destination "platform=iOS Simulator,name=${TH_PHONE:-iPhone 17 Pro}" "$@" 2>&1 | show
	exit ${pipestatus[1]}
fi
only=(-only-testing:CoreTests)
if [[ $1 == ui ]]; then only=(); shift; fi
echo "The iPhone app"
xcodebuild build $phone -destination 'generic/platform=iOS Simulator' 2>&1 | show
[[ ${pipestatus[1]} == 0 ]] || exit 1
echo "The Mac app and its tests"
xcodebuild test -project TinyHarness.xcodeproj -scheme TinyHarness -destination 'platform=macOS' -derivedDataPath ${TH_BUILD:-/tmp/th-build} \
	CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= $only "$@" 2>&1 | show
exit ${pipestatus[1]}
