# Inspecting sessions

A link to a session, `https://tiny-harness.ivo-elbert1.workers.dev/s/<id>`, is enough to find out what happened in it. For one of the user's own sessions, start with `tiny sessions history <id>`, which has the messages without tool logs. For tool logs, machine state or another account's session, use the operator API with the key in `$TINY_HARNESS_OPERATOR_KEY`, sent as `Authorization: Bearer`:

- `GET /ops/sessions`: every account's sessions, the most recently used first.
- `GET /ops/sessions/<id>`: its account, title, turn, machine, saved snapshot, and the problems its Durable Object hit since it last started.
- `GET /ops/sessions/<id>/events?after=<seq>&limit=<n>`: its stored log, exactly what the page replays, up to 1000 events per request.
- `POST /ops/sessions/<id>/shell` with `{"command", "timeoutMs"}`: runs a command as root in `/workspace` of its machine. Private CLI homes and logins are separate from this workspace. A stopped machine starts from its snapshot, and is stopped again unsaved after 10 minutes unless a turn runs, so reading changes nothing. Change files there only when the user asks you to.

The README lists [every operator route](../README.md#operator-api), including those that change access or delete accounts. Use those only when the user asks.

The Worker's logs are in Workers Observability. Query them from Cloudflare.
