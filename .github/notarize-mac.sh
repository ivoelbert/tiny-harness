#!/bin/bash
# Has Apple notarize the signed Mac app and staples the ticket to it, so the app opens without a warning from
# Gatekeeper, even offline. Publication waits for Apple, usually a few minutes.
set -euo pipefail
app=$1
private=$(mktemp -d)
trap 'rm -rf "$private"' EXIT
(umask 077 && printf '%s' "$ASC_PRIVATE_KEY" > "$private/key.p8")
unset ASC_PRIVATE_KEY
credentials=(--key "$private/key.p8" --key-id "$(tr -d '[:space:]' <<< "$ASC_KEY_ID")" --issuer "$(tr -d '[:space:]' <<< "$ASC_ISSUER_ID")")

ditto -c -k --keepParent "$app" "$private/app.zip"
xcrun notarytool submit "$private/app.zip" "${credentials[@]}" --wait --timeout 20m --output-format json > "$private/result.json" || true
cat "$private/result.json"; echo
# notarytool can succeed for a build that Apple rejected.
status=$(plutil -extract status raw -o - "$private/result.json" 2>/dev/null || true)
if [[ $status != Accepted ]]; then
	id=$(plutil -extract id raw -o - "$private/result.json" 2>/dev/null || true)
	if [[ $status == Invalid && -n $id ]]; then xcrun notarytool log "$id" "${credentials[@]}" || true; fi
	echo "Apple hasn't notarized this build. If the scan timed out, check https://developer.apple.com/system-status/ and rerun the release." >&2
	exit 1
fi
xcrun stapler staple "$app"
xcrun stapler validate "$app"
spctl --assess --type execute --verbose=2 "$app"
