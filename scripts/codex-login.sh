#!/bin/sh
# Run from the owner's Wrangler terminal. Use the same Linux keyring as the detached CLI.
export HOME=/root XDG_RUNTIME_DIR=/run/agent DBUS_SESSION_BUS_ADDRESS=unix:path=/run/agent/bus
codex login --device-auth && touch /run/agent/signed-in
