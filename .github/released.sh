#!/bin/bash
# Waits until a merge is live on the web and Mac, and fails if something did: `.github/released.sh [commit]`, the newest on
# main unless named. It leaves out the iPhone, because Apple can take half an hour and Slack announces it.
set -uo pipefail
cd "$(dirname "$0")/.."
git fetch -q origin main
commit=$(git rev-parse "${1:-origin/main}")
run= jobs=
for (( try = 0; try < 360; try++ )); do
	[[ $run ]] || run=$(gh run list -w ci.yml -e push -c "$commit" -L 1 --json databaseId --jq '.[0].databaseId // empty')
	# Until the first job has said what to release, it is the only one.
	jobs=$([[ $run ]] && gh run view "$run" --json jobs --jq '[.jobs[] | select(.name | startswith("testflight") | not)]
		| if length > 1 and all(.status == "completed") then .[] | select(.conclusion != "skipped") | "\(.conclusion) \(.name)" else empty end')
	[[ $jobs ]] && break
	sleep 10
done
echo "${jobs:-No release of $commit finished within an hour.}"
[[ $jobs ]] && ! grep -qv ^success <<< "$jobs"
