# A Mac for sessions (plan, not built)

A session that needs macOS, such as one working on `macos/`, gets a Mac rented by the minute from [Namespace](https://namespace.so). The agent drives it through a new gateway, `http://mac.internal`, the way it already reaches MCP servers. Claude Code stays in the Linux container. Nothing here is built yet. **To resume, start with "What it takes to resume" and the first step under "Build order".**

Cloudflare Containers run only Linux, and Apple's license allows macOS only on Apple hardware, so the Mac has to come from a Mac provider. Namespace fits best: it starts a fresh Mac in seconds, bills per minute (about $0.06 to $0.09 a minute for 6 vCPU and 14 GB), has a plain HTTP API, and throws the machine away afterwards, as we do with containers. EC2 Mac (24-hour minimum, about $30 a day) and a shared Mac mini (sessions would see each other's files) were the alternatives, and both fit worse.

## What it takes to resume

- **A Namespace account** with a workspace used only for tiny-harness. The pay-as-you-go plan is enough; it keeps a macOS machine for at most 3 hours.
- **One scoped token.** On a Mac with [`nsc`](https://namespace.so/docs/reference/cli/installation) installed, run `nsc login`, pick that workspace, then:

  ```sh
  nsc token create --name "tiny-harness" --expires_in 365d --output token \
    --grant '{"resource_type":"instance","resource_id":"*","actions":["create","destroy","exec","get","list","refresh","wait"]}'
  ```

  It can start, find, extend, run commands on, and end machines, and nothing else: no secrets, no registry, no new tokens. It expires after a year at most.
- **Store it twice:** as the Amp project secret `NAMESPACE_TOKEN`, so agents can test against Namespace from an orb, and as a Worker secret, `npx wrangler secret put NAMESPACE_TOKEN`. No Apple developer account is needed: unsigned builds run on the Mac.

## How it works

The agent asks for the Mac with `curl`, and the Worker does the rest:

```
container ──curl──▶ http://mac.internal ──▶ MacEgress (Worker) ──NAMESPACE_TOKEN──▶ Namespace API ──▶ the session's Mac
                                              │
                                              └─▶ Session Durable Object: which Mac, when it idles, the event log
```

- **The gateway** is a new `MacEgress` in `src/egress.ts`, intercepted in `Session.intercept()` next to `McpEgress`, with the session and user as props. Like `McpEgress`, it answers `GET /` with usage text, so the agent learns the API from the gateway itself.
- **Its operations:**
  - `POST /sync` takes a gzipped tar of files and replaces `~/workspace` on the Mac with it: `tar -cz -C /workspace --exclude=node_modules . | curl -s --data-binary @- http://mac.internal/sync`. Copying is one way, container to Mac, as in Amp. The container stays the source of truth, because the Mac is deleted when it stops.
  - `POST /run` takes a shell command as the body and runs it with `zsh -c` in `~/workspace`, with Homebrew and the system on `PATH` (a Namespace macOS command starts with only `/opt/nsc/bin`). It answers with the output and exit code.
  - `POST /stop` ends the Mac now, when the agent is done with it.
- **The first request starts the Mac.** The Session stores `{ instanceId, commandEndpoint, startedAt, lastUsed }` in its KV. The size, macOS version, deadline, and permissions come from the Session, never from the request.
- **It stops on its own.** The Session's existing alarm also ends a Mac unused for 10 minutes. Every Mac is also created with a deadline of one hour, extended with `refresh` while it is in use, so Namespace ends it even if the Session loses track. The existing 30-minute cron lists the workspace's instances and destroys any that no session claims.
- **The agent sees the app.** `curl -s http://mac.internal/run -d 'screencapture -x /tmp/s.png && echo "data:image/png;base64,$(base64 -i /tmp/s.png)"'` prints one `data:image/png` line, so the existing Pictures mechanism gives the model the picture and the page shows it. No new tool is needed.
- **Only projects that ask for it get one.** A project setting, "This project uses a Mac", turns the gateway on. Without it, `mac.internal` answers with a sentence saying the person can turn it on in the project's settings. `src/prompt.ts` mentions `mac.internal` only when it is on.
- **The person sees every command.** The gateway records each `/run` and `/sync` as a `harness.mac` event (command, exit code, duration), written by the Worker like `harness.mcp`, so it shows even when the agent's own command hid it. `public/transcript.js` folds a run of them into one row, as it does MCP calls. While a Mac runs, the session shows one quiet line saying so. Read `docs/design.md` before choosing its look: a running Mac is neither the person nor a failure, so it is black on paper and needs no primary color.

## Security model

The Mac is as untrusted as the container: the agent runs anything on it, and it has open internet access. That is the point of the feature and needs no defense. What matters is that the Mac holds no credential and that nothing on it can reach anyone else's.

| | Linux container today | Mac via Namespace |
|---|---|---|
| Credentials on the machine | Only placeholders; the Worker adds real ones | None, once Namespace's workload token is stripped (below) |
| What it reaches through us | `anthropic.internal`, `mcp.internal`, `git.internal`, GitHub | Nothing. Its traffic does not pass through the Worker. |
| Which session it belongs to | The Session sets the props of each gateway | The same: the Session stores the Mac's ID; the container sends only commands and files |
| Files on it | The checkout; its remote holds no token | A copy of what the agent synced, not `~/.claude` or the conversation |
| Who hosts it | Cloudflare | Namespace too, which sees the code while the Mac runs |
| After it stops | Snapshot kept 30 days | Deleted |
| Worst case if hijacked | Burns the person's Claude plan and container time | Also burns Namespace minutes, paid by the deployment's owner |

What the build must get right:

- **Strip Namespace's workload token.** By default every Namespace machine gets a token in `/var/run/nsc/token.json` that can list and create instances in the workspace. Left on, one session's Mac could find other sessions' Macs or run up the bill. Create each Mac with the narrowest `workloadPermissions` Namespace accepts, then prove on a real Mac that the token is missing or useless: `ListInstances` and `CreateInstance` called from the Mac must fail. An empty list may mean "the defaults", which is why this is tested, not assumed. The dedicated workspace limits the damage of any leak to tiny-harness Macs.
- **Keep `NAMESPACE_TOKEN` in the Worker.** It is sent only to Namespace's API hosts and the instance's command endpoint, which the Worker checks is a Namespace host before sending.
- **Cap the cost.** One Mac per session, the 10-minute idle stop, the deadline, the cron sweep, and the per-project switch together bound what a misled agent can spend. A page that tricks one agent cannot start a Mac in every session.
- **Unchanged:** Anthropic's terms, because Claude Code and the plan token never leave the container, and the rule that answers to the container are untrusted.

Signing certificates and App Store Connect keys stay off the Mac. Signed builds and TestFlight uploads would be a separate design, with the key held by the Worker.

## Build order

1. **Prove the workload token is gone.** From an orb with `NAMESPACE_TOKEN`, create a macOS instance over plain HTTP (the Compute API speaks the Connect protocol: JSON `POST` to `https://us.compute.namespaceapis.com/namespace.cloud.compute.v1beta.ComputeService/CreateInstance`) with narrowed `workloadPermissions`, run a command on it, and check the token as described above. If it cannot be stripped, stop and rethink before writing any harness code.
2. **Answer the open questions below** on that same instance.
3. **Write a small Namespace client** in `src/mac.ts`: create, wait, run a command, write a tar, refresh, destroy, list. Use `fetch` with the Connect JSON protocol; add the `@namespacelabs/sdk` package only if plain `fetch` falls short.
4. **Add `MacEgress`, the Session's Mac state, and the alarm and cron cleanup.** Test with a session whose project turns the Mac on: sync `macos/`, build it with `xcodebuild`, launch it, and screenshot it.
5. **Add the project setting, the `harness.mac` events, the transcript row, and the running line.** Look at them in light and dark and at phone width.
6. **Update the README:** the architecture list, the security model, and Set up (the Worker secret).

## Open questions

- **Long commands.** `xcodebuild` can run for minutes. Check whether an outbound handler can stream a response that long, and whether Namespace's streaming `RunCommand` works over plain HTTP. If either fails, `/run` waits about 100 seconds, then answers with a job ID, and `GET /jobs/<id>` returns more output, with the command running detached on the Mac like a turn does in the container.
- **Writing the tar.** Find how to get bytes onto the Mac: a command with stdin, a file-write call, or base64 in chunks. Check the size limit of a request body into an outbound handler.
- **Screenshots.** Check that `screencapture` works in Namespace's GUI session without a screen-recording prompt, and that a launched app's window is visible.
- **Startup time.** Measure how long creating a Mac takes. If it is more than a few seconds, the first `/run` answers with "starting a Mac" progress instead of a silent wait.
- **Region and image.** Pick `us` or `eu` to match where the Worker mostly runs, and the macOS and Xcode image the `macos/` project needs.
