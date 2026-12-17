#!/bin/zsh
# Prepares a fresh cloud Mac, such as an Amp Mac satellite, for the two things it cannot do as it starts: take
# pictures of the screen and drive the Mac app in UI tests, and show the iPhone app in a simulator. Run it once after
# the Mac starts; running it again changes nothing. It needs sudo without a password, which a cloud Mac has. On your
# own Mac, allow your terminal in System Settings, Privacy & Security instead, and open a simulator yourself.
set -e
# The process that runs an agent's commands on a satellite, which is what macOS asks about.
agent=${TH_AGENT:-/opt/namespace/vmguest}
for service in kTCCServiceScreenCapture kTCCServiceAccessibility kTCCServicePostEvent; do
	sudo sqlite3 "/Library/Application Support/com.apple.TCC/TCC.db" \
		"INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, flags) VALUES ('$service', '$agent', 1, 2, 4, 1, 0)"
done
sudo killall tccd 2> /dev/null || true

# A Mac-only change needs no simulator.
if [[ $1 == mac ]]; then exit 0; fi

# The simulator with the name the tests use (macos/check.sh), on the iOS this Xcode builds for or else the newest,
# with the clock every screenshot of an iPhone shows.
name=${TH_PHONE:-iPhone 17 Pro}
if ! xcrun simctl list devices booted | grep -q Booted; then
	ios="-- iOS $(xcrun --sdk iphonesimulator --show-sdk-version) --"
	id=$(xcrun simctl list devices available | awk -v ios="$ios" -v name="$name (" '/^--/ { mine = ($0 == ios) } index($0, name) { if (mine) first = $0; last = $0 } END { print first ? first : last }' | grep -oE "[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}")
	[[ -n $id ]] || { echo "No simulator is named $name."; exit 1; }
	xcrun simctl boot $id
fi
xcrun simctl bootstatus booted > /dev/null
xcrun simctl status_bar booted override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3
echo "Ready: the screen can be pictured and driven, and $(xcrun simctl list devices booted | grep Booted | sed 's/^ *//') is running."
