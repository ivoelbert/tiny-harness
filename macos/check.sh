#!/bin/zsh
# Checks the Mac app and the iPhone app, on a Mac with Xcode 26: that the iPhone app builds, that the Mac app builds,
# and that its tests pass. `macos/check.sh` runs the unit tests (CoreTests), which take seconds. `macos/check.sh ui`
# also runs the tests that click and type in the real Mac app on the demo's saved answers (UITests), which take a few
# minutes and need a Mac whose screen can be driven. `macos/check.sh phone` runs the tests that tap and type in the
# iPhone app (PhoneUITests) in a simulator, TH_PHONE or an iPhone 17 Pro, which take about four minutes.
# `macos/check.sh perf` counts the frames both apps miss while a reply is written and while a long transcript
# scrolls, on builds with the optimizer on, and fails when either misses more than TH_PERF_LIMIT percent, 25 unless
# set; `perf mac` and `perf phone` measure one. The limit is far above what a cloud Mac measures from run to run (the
# same build missed 8% and 14%) and far below what a real mistake costs (37 to 80% before the transcript was made
# lazy), so it says nothing about a small change. Other arguments go to xcodebuild, such as
# -only-testing:UITests/SessionTests. macos/AGENTS.md says when to run which.
set -e
cd "${0:A:h}"
show() {
	grep -E "^/.*(error|warning):|^(Core|TinyHarness|Phone|CoreTests|UITests|PhoneUITests)/.*(error|warning):|^error:|Test Case .*(passed|failed|exceeded)|^\s+Executed|\*\* (TEST|BUILD)" | sed "s|$PWD/||" || true
}
phone=(-project TinyHarness.xcodeproj -scheme Phone CODE_SIGNING_ALLOWED=NO)
mac=(-project TinyHarness.xcodeproj -scheme TinyHarness -destination 'platform=macOS' CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM=)
simulator=(-destination "platform=iOS Simulator,name=${TH_PHONE:-iPhone 17 Pro}")
# What keeps a run that fails short. After a failed test, xcodebuild collects a sysdiagnose unless told not to, which
# nobody here reads and which takes about ten minutes on a cloud Mac: a failing iPhone run took 684 seconds with it
# and 85 without. And a test that waits on an app that stopped answering fails after three minutes, not nine.
quick=(-collect-test-diagnostics never -test-timeouts-enabled YES -default-test-execution-time-allowance 180 -maximum-test-execution-time-allowance 180)

# measured <app> <xcodebuild's log> <the app's frames>: prints the frames missed between each pair of marks that
# PerfTests printed, and fails when a pair is missing or misses too many. The app counts a second at a time, so the
# seconds that hold a mark are left out: the test asks the app questions just outside them.
measured() {
	local bad=0 from to
	for phase in stream scroll; do
		from=$(grep -o "PERFMARK [0-9]* $phase-start" $2 | head -1 | cut -d' ' -f2)
		to=$(grep -o "PERFMARK [0-9]* $phase-end" $2 | head -1 | cut -d' ' -f2)
		if [[ -z $from || -z $to ]]; then
			if grep -q "exceeded execution time allowance" $2; then echo "$1 $phase: not measured, because the app stopped answering and the test gave up"
			else echo "$1 $phase: not measured, and $2 says why"; fi
			bad=1; continue
		fi
		awk -v a=$from -v b=$to -v what="$1 $phase" -v limit=${TH_PERF_LIMIT:-25} '
			$1 == "frames" && $2 > a && $2 < b { shown += $4; missed += $6; if ($10 + 0 > busiest) busiest = $10 + 0 }
			END {
				all = shown + missed
				if (!all) { print what ": no frames counted"; exit 1 }
				printf "%s: missed %d of %d frames (%.1f%%), main thread busy for at most %dms\n", what, missed, all, 100 * missed / all, busiest
				exit (100 * missed / all > limit)
			}' $3 || bad=1
	done
	return $bad
}

if [[ $1 == perf ]]; then
	shift
	which=(mac phone)
	if [[ $1 == mac || $1 == phone ]]; then which=($1); shift; fi
	fast=(SWIFT_OPTIMIZATION_LEVEL=-O SWIFT_COMPILATION_MODE=wholemodule)
	failed=0
	for app in $which; do
		rm -f /tmp/th-frames-$app.log
		if [[ $app == mac ]]; then
			xcodebuild test $mac -derivedDataPath ${TH_PERF_BUILD:-/tmp/th-perf}-mac $fast $quick -only-testing:UITests/PerfTests "$@" > /tmp/th-perf-mac.log 2>&1 || failed=1
		else
			xcodebuild test $phone $simulator -derivedDataPath ${TH_PERF_BUILD:-/tmp/th-perf}-phone $fast $quick -only-testing:PhoneUITests/PhonePerfTests "$@" > /tmp/th-perf-phone.log 2>&1 || failed=1
		fi
		measured $app /tmp/th-perf-$app.log /tmp/th-frames-$app.log || failed=1
	done
	exit $failed
fi
if [[ $1 == phone ]]; then
	shift
	echo "The iPhone app's tests"
	xcodebuild test $phone $simulator -derivedDataPath ${TH_PHONE_BUILD:-/tmp/th-phone} $quick -skip-testing:PhoneUITests/PhonePerfTests "$@" 2>&1 | show
	exit ${pipestatus[1]}
fi
only=(-only-testing:CoreTests)
if [[ $1 == ui ]]; then only=(-skip-testing:UITests/PerfTests); shift; fi
echo "The iPhone app"
xcodebuild build $phone -derivedDataPath ${TH_PHONE_BUILD:-/tmp/th-phone} -destination 'generic/platform=iOS Simulator' 2>&1 | show
[[ ${pipestatus[1]} == 0 ]] || exit 1
echo "The Mac app and its tests"
xcodebuild test $mac -derivedDataPath ${TH_BUILD:-/tmp/th-build} $quick $only "$@" 2>&1 | show
exit ${pipestatus[1]}
