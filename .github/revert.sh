#!/bin/bash
# Opens a PR that undoes the commit on main whose tests failed after it shipped. It never merges it: fixing the commit is
# often as quick. GitHub doesn't let Actions push changes to workflows, so a commit that has some needs a revert by hand.
set -euo pipefail
title=$(git log -1 --format=%s "$GITHUB_SHA")
run="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
branch="revert-${GITHUB_SHA:0:7}"
open=$(gh pr list --json number,headRefName --jq '[.[] | select(.headRefName | startswith("revert-"))][0].number // empty')
if [[ $open ]]; then
	gh pr comment "$open" --body "The tests failed again after $GITHUB_SHA ($title) shipped: $run"
	exit 0
fi
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git switch --quiet -c "$branch"
git revert --no-edit "$GITHUB_SHA"
git push --quiet origin "$branch"
{
	echo "The tests failed after $GITHUB_SHA shipped: $run"
	echo
	if [[ ${LIVE:-} ]]; then
		echo "That run puts \`${LIVE:0:7}\` back on the web, unless its rollback failed too. These commits are on \`main\` but not in it, so check that this PR undoes the right one:"
		echo
		git log --format='- %h %s' "$LIVE..$GITHUB_SHA"
		echo
	fi
	echo "Merge this, or close it and merge a fix. Until then, the next web release ships the same commit again."
} > /tmp/body.md
gh pr create --base main --head "$branch" --title "Revert \"$title\"" --body-file /tmp/body.md
