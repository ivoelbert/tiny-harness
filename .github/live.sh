#!/bin/bash
# Whether production serves the page and the Worker answers. It asks for up to 15 seconds, because one lost request must not
# undo a good release.
site=https://tiny-harness.ivo-elbert1.workers.dev
for wait in 5 10 0; do
	page=$(curl -s -m 10 "$site/" | head -c 15)
	api=$(curl -s -m 10 -o /dev/null -w '%{http_code}' "$site/api/me")
	echo "The page starts with '$page' and the API answers $api to someone signed out."
	if [[ $page == "<!doctype html>" && $api == 401 ]]; then exit 0; fi
	sleep $wait
done
exit 1
