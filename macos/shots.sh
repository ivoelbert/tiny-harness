#!/bin/zsh
# Takes pictures of either app on the demo, in light and dark, so a change people can see is looked at in every state
# it touches. `macos/shots.sh phone` builds the iPhone app, starts it in the booted simulator in each state below, and
# saves /tmp/th-shots/phone-<state>-<light or dark>.png. `macos/shots.sh mac` does the same with the Mac app's window,
# 1180x720 unless WINDOW is set, such as WINDOW=760x620. States named after `phone` or `mac` are the only ones taken.
# A state is a name and the demo's variables that show it; add one to the list when the demo learns a new one. A
# state that needs a tap, such as an open menu, is not here: reach it from a temporary UI test (macos/AGENTS.md).
# A fresh cloud Mac needs macos/setup.sh first.
set -e
cd "${0:A:h}"
typeset -A states=(
	signin "TH_DEMO_STATE=signed-out"
	plans "TH_DEMO_STATE=no-gemini,codex-ended TH_DEMO_SHEET=plans"
	claude "TH_DEMO_STATE=no-claude TH_DEMO_SHEET=claude"
	gemini "TH_DEMO_STATE=no-gemini TH_DEMO_SHEET=gemini"
	codex "TH_DEMO_STATE=no-codex,codex-pending TH_DEMO_SHEET=codex"
	chatgpt "TH_DEMO_STATE=codex,gemini TH_DEMO_SHEET=codex"
	reconnect "TH_DEMO_STATE=gemini-ended TH_DEMO_SHEET=gemini"
	connected "TH_DEMO_STATE=gemini TH_DEMO_SHEET=gemini"
	empty "TH_DEMO_STATE=empty"
	home "TH_DEMO_STATE="
	ephemeral "TH_DEMO_STATE=ephemeral,archived TH_DEMO_OPEN=s-changelog"
	archived "TH_DEMO_STATE=archived TH_DEMO_OPEN=s-hello"
	marks "TH_DEMO_STATE=marks,team"
	session "TH_DEMO_OPEN=s-flaky"
	mac "TH_DEMO_STATE=mac TH_DEMO_OPEN=s-flaky"
	mac-sheet "TH_DEMO_STATE=mac TH_DEMO_OPEN=s-flaky TH_DEMO_SHEET=mac"
	preview-phone "TH_DEMO_STATE=preview-phone TH_DEMO_OPEN=s-flaky"
	preview-mac "TH_DEMO_STATE=preview-mac TH_DEMO_OPEN=s-flaky"
	preview-sheet "TH_DEMO_STATE=preview-mac TH_DEMO_OPEN=s-flaky TH_DEMO_SHEET=preview"
	mac-project "TH_DEMO_STATE=mac TH_DEMO_PLACE=project TH_DEMO_SHEET=project"
	connect "TH_DEMO_STATE=connect TH_DEMO_OPEN=s-connect"
	approval "TH_DEMO_STATE=approval TH_DEMO_OPEN=s-approval"
	mac-request "TH_DEMO_STATE=mac-request TH_DEMO_OPEN=s-mac"
	mac-enabled "TH_DEMO_STATE=mac-enabled TH_DEMO_OPEN=s-mac"
	mac-dismissed "TH_DEMO_STATE=mac-dismissed TH_DEMO_OPEN=s-mac"
	long "TH_DEMO_OPEN=s-long"
	steps "TH_DEMO_OPEN=s-flaky TH_DEMO_UNFOLD=1"
	working "TH_DEMO_OPEN=s-flaky TH_DEMO_SAY=slow"
	schedules "TH_DEMO_PLACE=schedules"
	workflows "TH_DEMO_STATE=flows TH_DEMO_PLACE=workflows"
	workflows-empty "TH_DEMO_STATE=empty TH_DEMO_PLACE=workflows"
	workflow "TH_DEMO_PLACE=workflow"
	workflow-run "TH_DEMO_STATE=flows TH_DEMO_PLACE=workflow TH_DEMO_WORKFLOW=4"
	workflow-together "TH_DEMO_PLACE=workflow TH_DEMO_WORKFLOW=2 TH_DEMO_RUN=1"
	workflow-repeat "TH_DEMO_PLACE=workflow TH_DEMO_WORKFLOW=3 TH_DEMO_RUN=1"
	workflow-arrived "TH_DEMO_PLACE=workflow TH_DEMO_WORKFLOW=6"
	flow-asks "TH_DEMO_STATE=flows TH_DEMO_OPEN=s-flow"
	flow-together "TH_DEMO_STATE=flows TH_DEMO_OPEN=s-checks"
	flow-stopped "TH_DEMO_STATE=flows TH_DEMO_OPEN=s-stuck"
	flow-proposed "TH_DEMO_STATE=flows TH_DEMO_OPEN=s-propose"
	projects "TH_DEMO_PLACE=projects"
	icon "TH_DEMO_STATE=icon,team TH_DEMO_PLACE=projects"
	icon-project "TH_DEMO_STATE=icon TH_DEMO_PLACE=project"
	icon-sheet "TH_DEMO_STATE=icon TH_DEMO_PLACE=project TH_DEMO_SHEET=project"
	artifacts "TH_DEMO_STATE=team TH_DEMO_PLACE=artifacts"
	artifacts-empty "TH_DEMO_STATE=empty TH_DEMO_PLACE=artifacts"
	artifacts-failed "TH_DEMO_STATE=artifacts-failed TH_DEMO_PLACE=artifacts"
	artifact "TH_DEMO_PLACE=artifact"
	artifact-long "TH_DEMO_PLACE=artifact TH_DEMO_ARTIFACT=a-slow"
	artifact-theirs "TH_DEMO_STATE=team TH_DEMO_PLACE=artifact TH_DEMO_ARTIFACT=a-suite"
	artifact-gone "TH_DEMO_PLACE=artifact TH_DEMO_ARTIFACT=a-missing"
	artifact-card "TH_DEMO_OPEN=s-copy"
	team "TH_DEMO_STATE=team TH_DEMO_OPEN=s-max"
	mention "TH_DEMO_STATE=team,mention TH_DEMO_OPEN=s-max"
	answered "TH_DEMO_STATE=team,answered TH_DEMO_OPEN=s-changelog"
	told "TH_DEMO_STATE=team TH_DEMO_OPEN=s-flaky TH_DEMO_SAY=notify"
	team-project "TH_DEMO_STATE=team TH_DEMO_PLACE=project"
	team-schedules "TH_DEMO_STATE=team TH_DEMO_PLACE=schedules"
	team-schedule "TH_DEMO_STATE=team TH_DEMO_SHEET=schedule"
	schedule-deletion "TH_DEMO_STATE=schedule-deletion TH_DEMO_OPEN=s-delete"
	schedules-deletion "TH_DEMO_STATE=schedule-deletion TH_DEMO_PLACE=schedules"
	schedule-sheet-deletion "TH_DEMO_STATE=schedule-deletion TH_DEMO_SHEET=schedule"
	team-connections "TH_DEMO_STATE=team TH_DEMO_SHEET=project-connections"
	invited "TH_DEMO_STATE=empty,invited,no-claude,no-github"
	join "TH_DEMO_STATE=empty,invited,no-claude,no-github TH_DEMO_SHEET=join"
	joined "TH_DEMO_STATE=empty,joined,no-claude,no-github TH_DEMO_PLACE=joined"
	joined-later "TH_DEMO_STATE=empty,joined TH_DEMO_PLACE=joined"
	joined-connections "TH_DEMO_STATE=empty,joined,no-github TH_DEMO_PLACE=joined TH_DEMO_SHEET=joined-connections"
	people "TH_DEMO_STATE=team TH_DEMO_PLACE=project TH_DEMO_SHEET=people"
	developer-people "TH_DEMO_STATE=team,developer TH_DEMO_PLACE=project TH_DEMO_SHEET=people"
	developer-project "TH_DEMO_STATE=team,developer TH_DEMO_PLACE=project TH_DEMO_SHEET=project"
	developer-secrets "TH_DEMO_STATE=team,developer TH_DEMO_PLACE=project TH_DEMO_SHEET=secrets"
	developer-picker "TH_DEMO_STATE=team,developer TH_DEMO_PLACE=project TH_DEMO_SHEET=picker"
	project "TH_DEMO_PLACE=project"
	secrets "TH_DEMO_PLACE=project TH_DEMO_SHEET=secrets"
	secrets-empty "TH_DEMO_PLACE=project TH_DEMO_SHEET=secrets TH_DEMO_STATE=secrets-empty"
	new-secret "TH_DEMO_PLACE=project TH_DEMO_SHEET=new-secret"
	secret-request "TH_DEMO_OPEN=s-secrets TH_DEMO_STATE=secret-request"
	tool-card "TH_DEMO_STATE=tools TH_DEMO_OPEN=s-tools"
	tools "TH_DEMO_STATE=tools TH_DEMO_OPEN=s-tools TH_DEMO_SHEET=tools"
	tools-empty "TH_DEMO_PLACE=project TH_DEMO_SHEET=tools"
	tools-project "TH_DEMO_STATE=tools TH_DEMO_PLACE=project TH_DEMO_SHEET=project"
	developer-tools "TH_DEMO_STATE=team,developer,tools TH_DEMO_OPEN=s-tools TH_DEMO_SHEET=tools"
	channels "TH_DEMO_PLACE=project TH_DEMO_SHEET=channels"
	picker "TH_DEMO_PLACE=project TH_DEMO_SHEET=picker"
	slack-empty "TH_DEMO_PLACE=project TH_DEMO_SHEET=channels TH_DEMO_STATE=slack-empty"
	slack-disabled "TH_DEMO_PLACE=project TH_DEMO_SHEET=channels TH_DEMO_STATE=slack-disabled"
	connections "TH_DEMO_SHEET=connections"
	invitations "TH_DEMO_SHEET=invitations"
	billing "TH_DEMO_SHEET=billing"
	namespace-failed "TH_DEMO_SHEET=billing TH_DEMO_STATE=namespace-failed"
	pending "TH_DEMO_SHEET=billing TH_DEMO_STATE=billing-pending"
	failed "TH_DEMO_SHEET=billing TH_DEMO_STATE=billing-failed"
	preferences "TH_DEMO_SHEET=preferences"
	quick "TH_DEMO_QUICK=1"
	settings "TH_DEMO_OPEN=s-flaky TH_DEMO_SHEET=settings"
	newschedule "TH_DEMO_SHEET=new-schedule"
	newproject "TH_DEMO_SHEET=new-project"
)
order=(signin plans claude gemini codex chatgpt reconnect connected empty home ephemeral archived marks session mac mac-sheet preview-phone preview-mac preview-sheet mac-project mac-request mac-enabled mac-dismissed long steps working schedules schedule-deletion schedules-deletion schedule-sheet-deletion workflows workflows-empty workflow workflow-run workflow-together workflow-repeat workflow-arrived flow-asks flow-together flow-stopped flow-proposed projects artifacts artifacts-empty artifacts-failed artifact artifact-long artifact-theirs artifact-gone artifact-card project team mention answered told team-project team-schedules team-schedule team-connections invited join joined joined-later joined-connections people developer-people developer-project developer-secrets developer-picker secrets secrets-empty new-secret secret-request tool-card tools tools-empty tools-project developer-tools channels picker slack-empty slack-disabled connections invitations billing namespace-failed pending failed approval preferences quick settings newschedule newproject)
app=$1
[[ $app == phone || $app == mac ]] || { echo "usage: macos/shots.sh phone|mac [state ...], where a state is one of: $order"; exit 1; }
shift
wanted=(${@:-$order})
for state in $wanted; do (( ${+states[$state]} )) || { echo "No state is named $state. The states are: $order"; exit 1; }; done
mkdir -p /tmp/th-shots

if [[ $app == phone ]]; then
	xcodebuild build -project TinyHarness.xcodeproj -scheme Phone -destination 'generic/platform=iOS Simulator' -derivedDataPath ${TH_PHONE_BUILD:-/tmp/th-phone} \
		CODE_SIGNING_ALLOWED=NO > /tmp/th-shots/build.log 2>&1 || { grep "error:" /tmp/th-shots/build.log | sort -u; exit 1; }
	xcrun simctl install booted ${TH_PHONE_BUILD:-/tmp/th-phone}/Build/Products/Debug-iphonesimulator/tiny-harness.app
	for look in light dark; do
		xcrun simctl ui booted appearance $look
		for state in $wanted; do
			xcrun simctl terminate booted dev.tinyharness.ios > /dev/null 2>&1 || true
			env SIMCTL_CHILD_TH_DEMO="$PWD/Fixtures" ${${=states[$state]}/#/SIMCTL_CHILD_} xcrun simctl launch booted dev.tinyharness.ios > /dev/null
			sleep ${WAIT:-4}
			xcrun simctl io booted screenshot /tmp/th-shots/phone-$state-$look.png > /dev/null 2>&1
			echo /tmp/th-shots/phone-$state-$look.png
		done
	done
	xcrun simctl ui booted appearance light
else
	xcodebuild build -project TinyHarness.xcodeproj -scheme TinyHarness -derivedDataPath ${TH_BUILD:-/tmp/th-build} \
		CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= > /tmp/th-shots/build.log 2>&1 || { grep "error:" /tmp/th-shots/build.log | sort -u; exit 1; }
	for look in light dark; do
		for state in $wanted; do
			pkill -x tiny-harness 2> /dev/null && sleep 1
			shows=(); for variable in ${=states[$state]}; do shows+=(--env $variable); done
			open -n ${TH_BUILD:-/tmp/th-build}/Build/Products/Debug/tiny-harness.app --env TH_DEMO="$PWD/Fixtures" --env TH_DEMO_APPEARANCE=$look \
				--env TH_DEMO_WINDOW=${WINDOW:-1180x720} $shows
			sleep ${WAIT:-5}
			screencapture -x -C /tmp/th-shots/mac-$state-$look.png
			sips -Z 1600 /tmp/th-shots/mac-$state-$look.png > /dev/null
			echo /tmp/th-shots/mac-$state-$look.png
		done
	done
	pkill -x tiny-harness 2> /dev/null || true
fi
