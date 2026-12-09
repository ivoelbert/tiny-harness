# tiny-harness

A very small cloud harness for coding agents. Each session is one Linux container on Cloudflare that runs the stock [Claude Code](https://docs.anthropic.com/en/docs/claude-code) CLI with a single tool, the shell. A Worker serves a web page where you start sessions, send messages, and watch the agent work. It runs on your Claude subscription and entirely on your own Cloudflare account.

It is built for one person: whoever holds the key is the owner.

## How it works

![tiny-harness architecture: your browser talks to a Cloudflare Worker that holds every credential; each session's container runs Claude Code and reaches Anthropic and MCP servers only through gateways in the Worker](docs/architecture.svg)

- **Worker** (`src/index.ts`): checks the key and routes requests. It serves the page from `public/`.
- **Session** (`src/session.ts`): one Durable Object per session. It owns the session's container and its event log (SQLite), and streams events to the page.
- **Container** (`Dockerfile`): Debian with Node, Python, git, Claude Code, and Playwright with Chromium. No harness code runs in it.
- **Turn**: one run of `claude -p --tools Bash` in the container, detached, writing JSON events to a file. The Session follows that file, so a turn keeps running when you close the page or the Worker is redeployed.
- **Persistence**: after every turn the container's disk is saved as a snapshot. A container with no turn for 10 minutes is stopped, and the next message restores the snapshot. Files and the conversation come back; processes do not. Cloudflare keeps every snapshot for 30 days. The Worker deletes the ones no session needs any more every 30 minutes, if you gave it a token for that (see Set up).
- **Compaction**: Claude Code summarizes a conversation by itself when it nears the model's context window. The page shows when that happened.
- **Pictures**: the agent sees a picture by printing it. When a command prints one `data:image/png;base64,...` string on a single line and nothing else, Claude Code gives the model the picture instead of the text, so no second tool is needed. The system prompt (`src/prompt.ts`) tells the agent, and the page shows the picture under the command.

## Security model

The container is treated as untrusted: the agent runs any command in it and it has open internet access, so anything in it could be read and sent elsewhere. Therefore it holds no credential.

- **Claude token**: Claude Code in the container talks to `http://anthropic.internal`, which exists only as a handler in the Worker (`AnthropicEgress`). The handler adds the subscription token and forwards to `api.anthropic.com`. It allows only `POST /v1/messages`, and refuses requests that would make Anthropic's servers contact an address the container picks: `mcp_servers`, server-side tools such as web fetch, and content sourced from a URL (`src/policy.ts`).
- **MCP credentials**: see below.
- **Cloudflare token** (optional): deleting old snapshots needs a Cloudflare API token, because a Worker cannot delete a snapshot itself. It is a Worker secret (`SNAPSHOT_API_TOKEN`) and is sent only to `api.cloudflare.com`, to list and delete snapshots. Give it the Containers Edit permission and nothing else. The cleanup deletes only snapshots of this harness that are older than 15 minutes and that no session's current snapshot is built on.
- **Page**: it loads nothing from other sites (enforced by a Content-Security-Policy in `public/_headers`) and renders the agent's Markdown with `textContent` only. The one thing it draws from a session is a picture a command returned, as PNG, JPEG, GIF, or WebP data inside the page.
- **Sign-in**: one long random key, `ADMIN_KEY`, sent as a bearer token. The page keeps it in the browser's local storage. Putting [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/) in front of the Worker is a good addition.

What this does not protect: the files in a session. The agent can send anything in its container anywhere, so do not put secrets there.

## MCP servers, without tools

You can connect remote MCP servers (Streamable HTTP), but the model never gets them as tools. Its only tool stays the shell. The Worker is the MCP client, and the container reaches it at `http://mcp.internal`:

```sh
curl -s http://mcp.internal/                      # the servers this session can use, and how to use them
curl -s http://mcp.internal/github                # a server's tools: name and one-sentence summary
curl -s http://mcp.internal/github/get_me         # one tool: full description and input schema
curl -s http://mcp.internal/github/get_me -d '{}' # call it; the body is the tool's arguments as JSON
```

The agent reads tool definitions only when it needs them, so a server with a hundred tools costs no context until it is used.

How credentials stay safe (`McpEgress` in `src/egress.ts`, `src/mcp.ts`, `src/vault.ts`):

- **Write-only**: you enter a credential on the page once. It is encrypted with AES-256-GCM under the Worker secret `MCP_KEY` before it is stored, and no route returns it.
- **Added outside the container**: the handler adds the credential to requests it sends itself. Nothing from the container's request reaches the MCP server except a tool name and its JSON arguments; headers the container sends are dropped.
- **Fixed destination**: a credential is sent only to the HTTPS URL you stored. Redirects are not followed.
- **Scrubbed answers**: stored credential values are removed from everything returned to the container, in case a server echoes them.
- **Per session**: every session can reach your connected servers, including ones you connect later, unless you switch a server off in that session. You can also limit a server to a list of tools.
- **Logged**: every tool call is written to the session's event log by the Worker, with its arguments, whatever command made it.

Limit: there is no per-call approval. A server a session can reach can be called by anything running in its container, including commands steered by a web page or file the agent read, so give each credential, and each sign-in's scopes, the narrowest permissions that do the job.

### Connecting with OAuth

Most hosted MCP servers want an OAuth sign-in instead of a pasted token. A user never fills anything in for that:

- **Built-in servers** (GitHub; the list is `src/catalog.ts`) have a **Connect** button under "Connections". The browser goes to the provider, the user approves, and the provider sends them back.
- **Any other server**, such as Linear, Notion, or Sentry: "Add a server" takes its URL, and **Sign in** does the rest if the server uses OAuth.

The Worker runs the flow with the MCP SDK's client code (`src/oauth.ts`, `Registry` in `src/registry.ts`): it finds the server's authorization server from the server's own metadata, uses PKCE (S256), checks the issuer, and renews access tokens with the refresh token, shortly before they end or once after the server refuses one.

How the harness introduces itself depends on what the provider accepts:

| The provider accepts | Who does what | Examples |
|---|---|---|
| A client ID metadata document | Nobody does anything. The harness publishes one at `/oauth/client.json` | Linear, Notion, Sentry |
| Dynamic client registration | Nobody does anything. The harness registers itself once | Cloudflare |
| Only apps registered by hand | Whoever deploys the harness registers one app, once (see [Set up](#set-up)). Every user's sign-in goes through it | GitHub |

What keeps a sign-in safe:

- **Tokens never enter the container.** Access and refresh tokens are sealed like header credentials, added to requests by the Worker, and scrubbed from answers. No route returns them.
- **The deployment's OAuth app is not in the page or the database.** Its client ID and secret are Worker secrets. They are used only for the built-in server they belong to, at the address `src/catalog.ts` gives it, and a user cannot store a server of their own under a built-in name.
- **Only you can start or finish one.** The provider sends your browser to a static page, `/oauth/callback`, which passes the result to the API with your key. A link to that page opened by someone else, or with a made-up `state`, does nothing.
- **One use, ten minutes.** A sign-in's `state` and PKCE verifier work once and for ten minutes. The provider's error text is never shown, because anyone can put text in a link.
- **Public HTTPS only.** An MCP server chooses the addresses of its metadata and its authorization server, so the Worker contacts them only at public HTTPS addresses and follows no redirect.
- **The agent cannot sign in.** When a sign-in is missing or has ended, the gateway answers 401 and tells the agent to ask you.

Disconnect and Sign out forget the tokens. They do not revoke them at the provider; do that in the provider's settings.

## Set up

You need a Cloudflare account on the Workers Paid plan, Docker running locally, Node 24 or later, and a Claude subscription.

```sh
npm install

# The subscription token. Run this where Claude Code is installed and copy the token it prints.
claude setup-token

# The Worker's three secrets, in a file that git ignores.
cat > .env.secrets <<EOF
CLAUDE_TOKEN=<the token from claude setup-token>
ADMIN_KEY=$(openssl rand -hex 32)
MCP_KEY=$(openssl rand -hex 32)
EOF

npx wrangler deploy --secrets-file .env.secrets
```

Open the Worker's URL and sign in with `ADMIN_KEY`. Later deploys are `npx wrangler deploy`. A deploy does not stop running containers; a session picks up a new image the next time its container starts from the image, which is only for new sessions.

### GitHub, once per deployment

GitHub signs in only apps that were registered with it, so the GitHub button says "Not available yet" until the deployment has one. This is the deployer's job, not a user's:

1. Register an OAuth app at <https://github.com/settings/applications/new>. Its callback URL is your harness's address followed by `/oauth/callback`. Create a client secret for it.
2. Run `npm run oauth-app github` and enter the client ID and the secret. The secret is not shown, and both are stored as Worker secrets (`OAUTH_GITHUB_CLIENT_ID`, `OAUTH_GITHUB_CLIENT_SECRET`).

The button works a few seconds later. The harness asks GitHub for the `repo` scope. `npm run oauth-app github remove` deletes the app's secrets again.

### Deleting old snapshots, once per deployment

A session's disk is saved after every turn, and each save stays at Cloudflare for 30 days. To have the harness delete the saves no session needs any more:

1. Create an API token at <https://dash.cloudflare.com/profile/api-tokens> (Custom token) with one permission: Account, Containers, Edit.
2. Run `npm run snapshot-cleanup` and enter your account ID and the token. The token is not shown, and both are stored as Worker secrets (`SNAPSHOT_ACCOUNT_ID`, `SNAPSHOT_API_TOKEN`).

The cleanup then runs every 30 minutes, and `POST /api/snapshots/cleanup` runs it at once. `npm run snapshot-cleanup remove` deletes the secrets again.

`wrangler dev` needs a kernel with TPROXY for the container's outbound handlers, so test on Cloudflare if your machine lacks it.

## API

Every route needs `authorization: Bearer <ADMIN_KEY>`.

| Route | What it does |
|---|---|
| `GET /api/sessions`, `POST /api/sessions` | List sessions, create one |
| `GET /api/sessions/<id>`, `DELETE /api/sessions/<id>` | A session's state; delete it with its container |
| `PATCH /api/sessions/<id>` | Rename a session: `{"title"}`. A session is named by Haiku from its first message until then |
| `POST /api/sessions/<id>/messages` | Start a turn: `{"text", "model", "effort"}`. `model` is `opus`, `fable`, or `sonnet`; `effort` is `low`, `medium`, `high`, `xhigh`, or `max` |
| `POST /api/sessions/<id>/stop` | Stop the running turn |
| `GET /api/sessions/<id>/stream?after=<seq>` | Server-sent events: stored events after `seq`, then live ones |
| `PUT /api/sessions/<id>/mcp` | Switch MCP servers off for the session: `{"off": ["github"]}`. The others stay available |
| `GET /api/mcp` | The built-in MCP servers and your own, with whether each is connected |
| `PUT /api/mcp/<name>`, `DELETE /api/mcp/<key>` | Add a server of your own under any name, such as `GlideOS` (`{"url", "headers", "tools"}`), which the agent calls by a key made from it (`glideos`); remove one by its key |
| `POST /api/mcp/<name>/signin`, `POST /api/mcp/<name>/signout` | Connect a server with OAuth (answers `{"url"}` for the browser to visit); forget its tokens |
| `POST /api/snapshots/cleanup` | Delete the snapshots no session needs, now. Answers how many were deleted and how many bytes that freed |
| `POST /api/oauth/finish` | Finish a sign-in with the query string the provider sent back: `{"query"}`. The page at `/oauth/callback` calls it |

`GET /oauth/client.json` needs no key: providers fetch it to learn who is asking.

## Develop

```sh
npm run check   # types
npm test        # unit tests: request policy, event reader, MCP validation and sealing, the built-in servers, OAuth state and addresses, Markdown, snapshot cleanup
```
