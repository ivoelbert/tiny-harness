#!/bin/bash
set -eu
# Antigravity CLI 1.5.32, pinned to the Linux x64 release in Google's updater manifest.
curl --fail --silent --show-error --retry 2 --max-time 90 -o /tmp/agy.tar.gz \
	https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/linux-x64/cli_linux_x64.tar.gz
echo 'f6ad9a71eaedf44327e9923336b5997566d2c42a960871b7dc900b38fd6a8087b37f5d2a69d155ef885292c76de655cd70d0c4c29c9e0f5592bb7f6895125545  /tmp/agy.tar.gz' | sha512sum -c -
tar xzf /tmp/agy.tar.gz -C /tmp antigravity
install /tmp/antigravity /usr/local/bin/agy
rm /tmp/agy.tar.gz /tmp/antigravity
agy --version
