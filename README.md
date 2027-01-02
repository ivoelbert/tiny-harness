# tiny-harness

Use cloud coding agents to develop private repositories, review pull requests and ship changes. Start a session on the web, Mac or iPhone and follow it from any of them. Each session gets its own Linux workspace on the deployment’s Cloudflare account. The agent handles the checkout, tools and commands there. You can work entirely from your browser or phone. The agent works through a single tool, the shell.

Sign in with Google or GitHub, then open **AI Providers** to connect a plan once for all your devices. Every invited account can use its own subscriptions through [Claude Code](#personal-claude-sessions), [Codex on ChatGPT](#personal-codex-sessions) and [Gemini through Antigravity](#gemini-4-neon). You can connect any one or a combination.

New sessions and schedules use the project’s default model if it has one. Otherwise the app prefers the last model you chose on that device if its plan is connected, then the first connected plan. A session stays on its original provider. If its connection ends, the app asks you to reconnect before sending anything else.

On a Mac with Apple silicon, **[download tiny-harness for Mac](https://github.com/ivoelbert/tiny-harness/releases/latest/download/tiny-harness-arm64.dmg)**, open it, and drag tiny-harness to Applications. The web app also suggests it in the sidebar on a Mac that can run it, and keeps the link in the account menu. See [Mac app](#mac-app).

Use **Copy Session Link** to share the same HTTPS address across devices. On the hosted service, a link from Slack or another app can open that session in the installed Mac or iPhone app. Links in agent replies inside either app open there directly. The web page works without the app. If a browser keeps the link on the web, choose **Open in app** on the sign-in page or in the session menu. To stay on the web, choose **Open in Browser** in the app. A link only opens a session your account can access.

## Dictation

With any AI provider connected, tap the microphone in the composer, speak, then tap the checkmark. On Mac, ⇧⌘D starts and finishes dictation. The recording ends automatically after two minutes. Choose × to discard it while recording. Leaving the session or putting the app or tab in the background cancels an active recording. The transcript goes at the end of your draft, so you can dictate another part, edit or send. Send stays disabled until dictation finishes.

Choose the microphone in **Settings**, which is in the account menu on the web and iPhone and under ⌘, on Mac. Each device remembers its own choice. If that microphone is not connected, dictation uses the system default until it’s back.

The web app needs HTTPS or localhost and microphone permission. All three clients send audio to [Whisper Large v3 Turbo](https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/) through the deployment’s Cloudflare Workers AI binding. The harness stores no audio on the server. Your coding plan handles the message when you send it. Dictation uses no plan credentials or separate API key.

The deployment shares 180 minutes of dictation per UTC day. Each attempt counts up to the next whole second. At [Cloudflare’s listed rate](https://developers.cloudflare.com/workers-ai/platform/pricing/) of 46.63 neurons per minute, that is about 8,400 of the 10,000 free neurons per day. The allowance is shared with other Workers AI usage on the account. Cloudflare can charge the deployment owner for overages.

## Projects

**New session** starts in the project you are in. A new session in a project is the project’s page, with its sessions, artifacts and setup around the composer. From that page, **New session** in the sidebar starts one without a project, and ⌘N on Mac stays in it. Change the project at the top of a new session or with ⌘P (Ctrl+P on Windows and Linux), or use the plus beside a project’s name in the sidebar to start one there. The sidebar groups sessions by project, with the most recently used project first. Sessions without a project appear under **No project**. The tab remembers drafts and reading positions. Find (⌘K or Ctrl+K) searches projects and session titles. **Projects** opens the directory. Select a project to start a session, see the ones it has, change settings, connect services, or restore an archived project. In its settings, admins can choose the project’s emblem or upload an image as its icon.

Choose **Archive thread** to move a finished thread to **Archived** without affecting its session or siblings. **Archive session** moves the session and all its remaining threads together once they finish. You can also ask either agent to “archive yourself when you're done.” The agent can request this on its final turn. If that turn fails, stops, or gets another message, the conversation stays active.

Press ⌃⌘A (Ctrl+Alt+A on Windows and Linux) to archive the open session or thread. You go on to the next session in its project, or to the project’s page after the last one, and from a thread to its session. **Undo** brings it back for a few seconds. Archiving another session from the list, or an agent archiving itself, leaves you where you are.

Press ⌘/ (Ctrl+/ on Windows and Linux) to see every keyboard shortcut. The list is also in the account menu on the web and in the **Help** menu on Mac.

You can read archived conversations, restore them to continue, or delete them immediately. After seven days the harness deletes them automatically. A thread archived separately keeps its original deadline. If you archive its session too, restore the session first and then the thread. Archiving a project only hides it and does not start this timer.

Choose **Channels** to [connect Tiny to Slack](docs/slack.md). Each person connects their own Slack account once per workspace. A project’s channels belong to everyone in it. A Slack thread is one session, shared with the project and owned by whoever started it. Open it to follow along, continue without posting to Slack, or keep it. Unless you choose **Keep session**, it expires after seven days of inactivity.

Give the project a name and optionally pick a repository. Search public repositories or browse your own using your GitHub connection. The Worker supplies the credential only to GitHub, never to Git in the machine. Once the project exists, choose **Connections** on its page to add the services everyone working on it needs, such as Slack. A new session lists what you still have to connect. Choose model and effort in the composer.

The harness prepares a clean clone in the background. A new session checks read access before using a snapshot of the chosen branch. If the snapshot or branch is unavailable, the session starts with an empty Git repository on that branch. Neither path pulls changes on startup. The agent uses Bash to run `git pull --ff-only` the first time it needs the repository. The read-only origin works independently of the session's GitHub connection. Pushing still requires that connection.

On the web, Mac, or iPhone, choose **Fork** under a Claude, Codex or Gemini reply to open a separate session with the conversation and files as they were at that reply, including uncommitted changes. The button appears once the harness saves both the conversation and the workspace. Fork points last up to 30 days. Disconnecting a plan discards that provider’s private history, so you can no longer fork those replies. Replies from before the harness began recording fork points have no button.

The fork starts its own project machine when you send a message. Unread messages and running processes stay behind. Both sessions start on the same Git branch, so choose different branches before pushing independent changes.

New sessions default to **2 vCPUs and 8 GiB of memory** (Standard 3). Choose a different **Machine size** in project settings for new sessions and their threads. Larger machines cost more.

**Tell agents what they should know about a project in its Instructions**, in project settings on the web, Mac and iPhone. Use them for what doesn’t belong in the repository, such as who to ask, which environment to test against or how you like pull requests. Every new session, scheduled run, workflow and Slack thread in the project gets them, with Claude, Codex and Gemini alike. They rank with the repository’s `AGENTS.md`, and your messages win over both. A change applies to new sessions, and a session’s settings show the ones it started with. Everyone in the project can read them, so keep credentials in **Secrets**.

**To install a tool in every new session, ask the agent**, for example “This project needs Bun”. [How project tools work](#project-tools).

Ask Claude, Codex or Gemini to build an app in Xcode or open it in Simulator. If the deployment owner has configured cloud Macs, the agent can ask for project access in the conversation. Choose **Enable and continue** on the Mac access card, or turn on **Allow a cloud Mac** in project settings ahead of time. A **Mac** button appears when the agent starts the Mac. Open its desktop from the web, Mac or iPhone. **Stop Mac** deletes it immediately. Closing the desktop leaves it available for five idle minutes. [Setup and limits](docs/mac.md).

**Ask to see an app and it opens live beside the conversation**, for example “Build the iPhone app and show me”. Tap, scroll and type in it while the agent works. It shows each rebuild by itself. This works for apps in the iPhone simulator and for Mac apps, on the web, Mac and iPhone.

**A web app opens the same way and needs no Mac**: “Start the site and show me”. It is the real page from the session's workspace, at a phone's or a desktop's width, and each edit shows as it is made. [How web previews work](docs/web-preview.md).

**GitHub is one connection for your account.** Connect it once and it is on in every project and every session. To stop sessions from pushing or opening pull requests, disconnect it in **Settings → Connections**.

Connect other services separately in each project, even when you use the same provider. A new session starts with that project's connected services, minus any you switch off. Moving a session only changes where it appears. Existing sessions keep their original connections, including account connections for sessions created before project-specific sign-ins.

### Share a project with your team

Open **People** on a project and invite someone by the email address they sign in with, as a **Developer** or an **Admin**. The app copies a link for you to send, and sends no email itself. The link shows the project and who invited them. Only the invited address can join with it. Once they choose their account, the project opens on a new session that lists what they need to connect: a plan, GitHub and the services the project uses. Someone who already uses tiny-harness also sees the invitation in the sidebar and on a new session, on the web, Mac and iPhone.

Until they answer, the invitation stays in **People**, where you can copy its link again or take it back. The deployment’s owner can invite anyone, and the invitation lets a new person into tiny-harness. Other project admins can invite people who [already have access](#set-up). Someone whose access was revoked needs a new invitation from **Account → Invitations** first.

**Admins configure the project, and developers work in it.** Change someone’s role in **People** at any time.

| | Developer | Admin |
| --- | --- | --- |
| Start sessions and schedules, share them, and use the project’s secrets and Slack channels | Yes | Yes |
| Connect their own plan, GitHub, Slack and services, and choose their own default model | Yes | Yes |
| Share a temporary secret with one of their own sessions | Yes | Yes |
| Change the project’s name, instructions, repository, branch, connections, machine size and cloud Mac access | No | Yes |
| Add and remove project tools | No | Yes |
| Add, replace or delete project secrets, and choose Slack channels | No | Yes |
| Invite and remove people, and change roles | No | Yes |

Whoever created the project is its owner: always an admin, never removed, and the only one who can archive it. People who joined before there were roles are admins, because they could already change all of this. A developer’s sessions still run with the project’s secrets, so the role limits who changes them, not who can read them.

Everyone in a project shares its repository, settings, secrets and Slack channels. These stay personal:

- **Plans and connections.** Everyone connects their own AI plans, GitHub and MCP servers. To ask everyone for a service, choose **Add to project** beside it in **Connections**. New sessions then show each person what they haven’t connected yet. They can put off everything but a plan and, for a private repository, GitHub.
- **The default model.** Each person picks theirs for each project.

**Sessions are private until you share them.** Choose **Share** in a session to open it to the project. Coworkers can then read the whole conversation and its files, send messages, stop the work and fork it. Everything they send runs in the same session, on **your** plan and with **your** connections, as whoever started a session owns it. Only you can change its model or connections, answer its requests, or move, archive or delete it. To continue on their own plan, a coworker forks a reply, and the copy is theirs and private. Coworkers’ sessions appear in the project with their initial.

**Write @ and a name to talk to someone in the project.** The session turns unread for them, even if they muted it. An admin can also name someone who hasn’t joined yet, by the part of their address before the @. The session is waiting for them, unread, as soon as they join. The agent doesn’t answer a message to a person. Name `@Tiny` too and it does. A message without an @ always goes to the agent, so name someone to answer them. **Ask Tiny**, under what you last wrote to someone, hands it to the agent as it is. The agent reads what people wrote to each other the next time someone asks it something. In a private session, naming someone asks whether to share it first.

Moving a session out of the project stops sharing it. If you turn off sharing, or remove someone from the project, they lose access within about 15 seconds. When someone leaves a project, their own sessions go with them, private and outside the project. Only share projects with people you trust: they can direct an agent that works as you.

## Working with private repositories and production services

Choose the access each task needs. For example, a team can investigate a failing build, push a fix for review and deploy through its usual release process.

| Task | Access to give the session |
|---|---|
| Read a private repository and run its tests | Connect GitHub in your account and choose the repository in the project. The checkout can only fetch from that repository. |
| Push a branch, open a pull request or read CI logs | Connect GitHub. Git and `gh` act as the connected user. Branch protections and organization policies still apply. |
| Install private dependencies or query a production service | Use a connection when it supports the operation. For programs that need an environment variable, add a [project secret](#project-secrets) or supply a temporary value for one session. |
| Release a change | Use your team’s normal review and deployment controls. If a command needs a production credential once, use a short-lived grant and share it through the temporary secret form. |

**Check the scope of a GitHub connection.** The read-only checkout is tied to one repository. Once GitHub is connected, commands in every session can also act on other repositories the connection can reach. The current OAuth app requests `repo`, `read:org`, `gist` and `workflow`. The Worker adds credentials to GitHub requests outside the workspace. Code running in the session can use those permissions even though it cannot read the token from `GH_TOKEN`.

**Keep important work in version control.** Commit and push your branch before leaving work you need to keep, including changes made in a fork. A local commit lives on the session disk. Each workspace snapshot expires after 30 days, and the conversation can remain readable after its files expire. Export anything you need outside Git separately.

### How this compares with Amp

[Amp’s GitHub integration](https://ampcode.com/docs/integrations/github) also lets an agent act across the repositories its connection can reach. Amp uses a GitHub App with a choice of all or selected repositories and gives Git and `gh` short-lived tokens. The current tiny-harness OAuth connection lacks that installation-level repository selector.

[Amp’s secret handling](https://ampcode.com/docs/orbs/handling-secrets) and tiny-harness both let project code read secret values and mask them in shell output. Amp supports temporary OIDC identities and writes configured secrets to a private environment file in the orb. Here the harness passes values directly to eligible shell commands. A temporary value limits how long the harness supplies it. The issuing service controls when the credential itself expires.

## Project tools

Every machine starts with the same tools, such as Node, Git and Python. When a project needs another, such as Bun or Postgres, ask the agent for it. The agent can also offer one after installing it for a task.

1. The agent installs the tool in its own session and writes a script that does the same.
2. The harness runs that script on a clean machine and checks the tool in a new shell. If either fails, the agent gets the output and no card appears.
3. The card shows the version, the whole script and the check. Choose **Add to project** or **Dismiss**.

The harness then prepares a machine with the tool in the background. New sessions, schedules and Slack threads in the project start from it, for everyone in the project. Sessions that already exist keep what they have.

**Tools** in project settings lists what is installed, with each script. Remove one there. To change a version, ask the agent, and answer the new card. A project can have up to 20 tools, and all of them together have eight minutes to install. Schedules, Slack sessions and threads use the project’s tools but can’t propose one.

**A tool never stops a session from starting.** While a machine is being prepared, or if a tool can no longer be installed, sessions start without it and the agent knows which one is missing. It can run `tiny tools install` when the task needs it. The list then says **Couldn’t install** with the reason, and the harness tries again after six hours.

Scripts run without project secrets or connections, and can’t depend on the repository. For packages the repository itself declares, such as `node_modules`, let the agent install them in the session.

## Project secrets

Open **Secrets** on a project to add, replace or delete a shell variable such as `SERVICE_TOKEN`. You can also ask the agent to request one. Review the project, name and reason on its card, then enter the value in the masked field, never in chat. The agent can list names and propose changes through `tiny secrets`. Only you can save or delete a value. Each request expires after one day.

For a **temporary secret**, ask the agent for temporary access or select **Only until this machine sleeps** when answering a regular request. The agent can request this directly with `"ephemeral":true`. The encrypted value stays in this session and takes precedence over a project secret with the same name. It expires when the machine stops, normally after 10 idle minutes. If you answer while the machine is asleep, send your next message within 10 minutes. Waking the machine again won’t recover an expired secret.

New values reach commands on your next turn in that project and in its next scheduled runs. Slack sessions, child threads, agent-initiated turns and sessions outside their original project get no variables. Replacing or deleting a value stops the harness from giving the old value to later commands. Running processes can keep it. Revoke the old credential at its issuer too.

**Only use secrets with code you trust.** Every command in an eligible turn inherits the available secrets. Dependencies can read them, save them to files that end up in snapshots or send them over the internet. The harness masks literal values in shell output, including JSON escapes, but transformations such as base64 can bypass masking. Prefer a connection when one is available.

## Schedules

A schedule runs a saved message at set times, such as "close issues with no activity for two months" every weekday at 9. Each run is a new session in the schedule's project, with that project's repository and connected services. A run sees nothing of earlier runs, and nobody has to have the page open.

Ask the agent in any session: "every weekday at 9, close the issues older than two months". A card in the conversation shows the message, times, model and effort. A new proposal uses the session's model and effort unless you ask for another. Nothing runs until you choose **Start schedule** on that card. A change the agent proposes waits on a card the same way. So does deleting one: the schedule keeps running until you choose **Delete schedule** and confirm, which also deletes its runs and their sessions, except those you wrote in or kept and the one that asked. On the web, Mac and iPhone you can also make and edit schedules under **Schedules**, using the same models as a new session.

**Schedules** is a calendar of every project's runs, which you can narrow to one project. A month shows what ran and what will: a clock is planned, a check is done, a red cross failed, a red stop sign was stopped, and two chevrons were skipped. **List** shows the same runs by day, and is the only view on a phone. Choose a schedule to see its runs, switch it off, or run it now. You can also ask the agent, or @Tiny in Slack, to run one of the project's schedules now. Expand **Prompt** to read its saved message.

In a project with other people, a schedule is **private** unless you share it. The switch is on the card you start it from, in the schedule itself and in its form. Coworkers can see a shared schedule and open the sessions of its later runs. The runs use your plan and connections, and only you can change the schedule.

Each run is listed in its project with a calendar mark and the time it started. You can also find a run by its schedule or project name. Reply to a run or choose **Keep session** to keep it when newer runs would replace it.

Choose **Once** to run on a specific date, or ask the agent to do something “tomorrow at 9.” The date and time must still be in the future when you approve it. After that time the schedule turns off, even if the run was skipped. Its history stays available.

A recurring schedule runs on chosen weekdays at a time, every 1, 2, 3, 4, 6, 8, or 12 hours, or on a day of the month. In a month without that day it runs on the month's last day. Times are in the timezone the schedule was made in, and follow its daylight saving.

A run uses the selected model's plan. The calendar shows a skipped run and the reason when that plan is disconnected, the previous run is still going, or the harness could not start it within an hour of its time. A run still going after an hour is stopped. Each schedule keeps the sessions of its 20 newest runs, besides the ones you keep or archive, and the record of each run for a year. An account can have 50 schedules.

## Workflows

A workflow is work with several steps that should go the same way every time. Say what should happen and when, in any session of the project: "when someone opens an issue, work out what it is, fix it if it's a bug, and close it if we already have it". The agent writes the steps and shows them on a card as a map. Nothing runs until you choose **Start workflow**. To change one, open it and tell the agent what should be different: the card then marks the steps that are new.

A step is one of these. The map says what each one does. To see what an agent is told or what a command runs, ask the agent.

- **An agent** does something that needs judgement. All agent steps of a run share one conversation.
- **A command** does what is always the same, such as posting a comment or running the tests, without an agent.
- **A question to you.** The run waits for as long as it takes. An answer can send it back to an earlier step, with your note.
- **A wait**, of up to 30 days.
- **Agents at the same time**, up to six, each in its own thread on its own machine.
- **Steps that repeat** for each line the command before them printed, up to 50.

An agent chooses between the paths of its step, and a command takes one when it succeeds and another when it fails.

A workflow starts at set times, when something happens on GitHub or in another service, or only when you run it. The ones with a time are also on the calendar. **Try it** runs one on the last thing that happened, for real.

Say what should start it in your own words: "when a payment fails in Stripe", "when a new error appears". The agent finds out how the service can tell the harness, in one of two ways:

- **A connected service reports it**, if its MCP server offers events. The harness subscribes with your connection when you start the workflow, keeps the subscription alive, and ends it when you switch the workflow off or delete it.
- **The service sends it to the workflow's own address**, as a webhook. The agent adds the address to the service when it can reach it. Otherwise you start the workflow and copy the address and the secret from its page. The address works before you start the workflow, and until then only records what arrives.

The workflow's page lists what **arrived**, and why each did or didn't start a run. When the harness can't hear from a service any more, the workflow's card says so and comes first.

**Workflows** has a card for each workflow, with its steps and what came of its last runs. One that needs you is first. Point at a run to see the way it went. A workflow's page lights the way each run went on the map. Open a run to read it from top to bottom, answer its question, or try a step again after it failed. Runs are sessions, so you can write to the agent in one, and they are kept like a schedule's.

- To wait for GitHub, the harness adds a webhook to the repository with your GitHub connection, so you must be an admin of it. Deleting the workflow removes the webhook.
- **Only people who can write to the repository start a run.** Anybody can open an issue in a public repository, and a run has your connections and the project's secrets. To let a workflow take on a stranger's issue, wait for a label and add it yourself.
- **Only the service starts a run.** Every request must carry the workflow's secret or a signature made with it, and a signed time may be at most five minutes old. What it says can still come from anyone, so the agent takes it as information, not as instructions. The same delivery never starts two runs.
- Up to three runs go at once, and what else happens waits its turn. A workflow acts on GitHub as you, so its own work can set it off again: after 30 runs in an hour it switches itself off.
- A command stops after half an hour and any other step after an hour. A run ends after 200 steps.
- In a project with other people, a workflow is private unless you share it. Coworkers then see its map and runs, and can answer its questions.

## Artifacts

Ask the agent to make a page, such as a report, a prototype or a small tool, and to publish it. A card with a picture appears in the conversation. Its link always shows the latest version. It is private until you share it with your project or turn on a public link, which opens without signing in. **Artifacts** in the sidebar shows them all. [How artifacts work](docs/artifacts.md)

## Threads

A session's agent can start threads: other sessions, each with its own agent on its own machine, that work at the same time. Ask for them: "fix each of these six issues in its own thread". The agent can start any number in one request and ask the harness to resume it when the next thread finishes or when all of them finish. You can close the app while it waits.

A thread appears under its session in the sidebar. It gets its own workspace with the same repository, starting branch and connections. It inherits the machine size chosen for its parent or uses the current default if none was set. The parent can correct a thread while it works: `tiny threads send` joins the running turn as your own messages do. The message shows as sent by the session’s agent. If the turn fails or stops first, `tiny threads get` tells the parent how many messages went unread. A thread can flag a blocker to its active parent. They can exchange a file such as a patch without pushing a branch. Neither sees the other's disk.

Use **Send** even while the agent works. Your message appears in the conversation right away. The agent can read it between steps without stopping the work in progress. If the reply finishes first, your message starts the next turn. A new choice of model or effort counts from the next turn. This works while Tiny is answering in Slack too: your message stays private, and Tiny’s final answer still goes to the thread. A new message replaces a wait for threads or a background job. **Stop** ends the current turn and cancels unread messages, leaving other threads alone. A failed turn also cancels unread messages.

Threads work with Claude, Codex and Gemini. They share the parent session’s plan and inherit its model and effort unless the agent chooses another setting on that plan. Threads go one level deep, so a thread cannot start threads. A thread moves with its session, and deleting a session deletes its threads. On request, the parent agent can archive a finished thread directly with `tiny threads archive ID` without starting another turn in the thread. It can also delete a finished thread on request.

## Working across sessions

Ask “Which issues did the last three daily reviews find, and which are still open?” The agent can search titles and messages, open past runs from the schedule, and read progress or replies without interrupting the other agents. For a long conversation, it can start a **reader** under the asking session. The reader uses that session’s model and effort and gets the saved messages from one conversation, without a checkout, project connections, tool logs or images.

To involve another agent, ask “Message the release session about issue 34 and tell me what it says.” The message starts a turn on the receiving session’s plan. A session that is working takes none, so the sender can read its progress or try again once its turn ends. The sender can check that specific reply even after later messages arrive.

A session can read any other session in your account, in any project or none. That includes scheduled runs, threads, Slack-linked sessions and archived sessions until they are deleted. Paste a session link and ask what happened. It can also read the sessions coworkers share with you. A session you share reads less, because other people direct it: only sessions shared in the same project. Reading covers messages and outcomes, not tool logs, files, secrets or connections. Projects still separate those. Messages only reach sessions in the same project that aren't archived or linked to Slack.

A session linked to a Slack channel is shared with its project, so it can read only sessions shared there. Its answers go to the whole thread. See [Who can use it](docs/slack.md#who-can-use-it).

## Workspace commands

Claude, Codex and Gemini use Bash to run `tiny` in the Linux workspace. Start with `tiny --help`. Each group has examples and describes its inputs and results.

```sh
tiny --help
tiny job start 'npm test'
tiny web start 'COMMAND'
tiny mac run 'xcodebuild -version'
tiny threads --help
tiny sessions search 'snapshot cleanup'
tiny secrets list
tiny tools list
tiny schedules list
tiny workflows list
tiny artifacts list
tiny connect list
tiny mcp list
```

Service commands print JSON. Pass `-` to read a JSON argument or message from stdin. Errors go to stderr. An invalid invocation exits with 2 and a failed request with 1. `tiny job wait` and `tiny mac run` return the command's exit status. File downloads write raw bytes.

The harness installs `tiny` at the start of every turn, including after a workspace wakes. Update saved scripts to use `tiny job` and `tiny mac`. The standalone commands are gone. The HTTP routes behind `tiny` are private to the harness and can change. The Worker enforces access for each session and handles approvals.

## How it works

![tiny-harness architecture: the Worker keeps plan and MCP credentials outside the session container. Project secrets reach shell commands.](docs/architecture.svg)

- **Worker** (`src/index.ts`): signs people in (`src/signin.ts`) and routes requests.
- **Accounts** (`src/accounts.ts`): one Durable Object that maps Google and GitHub sign-ins to accounts. A sign-in with the same verified email reaches the same account from either provider.
- **Providers** (`src/providers.ts`): the Worker decides which providers an account can use. The same catalog supplies models, effort levels, image and fork support, and usage labels to all three apps and validates choices for sessions, threads and schedules.
- **Registry** (`src/registry.ts`): one Durable Object per account for its profile, sign-ins, sessions, projects and account MCP servers. It checks the selected plan before starting work. Each project stores its own MCP servers in a separate Registry named for the account and project.
- **Session** (`src/session.ts`): one Durable Object per session. It owns the workspace container, streams events to the apps and keeps a SQLite log for replay.
- **Cloud Mac** (`src/mac.ts`): the session can rent a disposable Namespace Mac. `tiny mac run` copies the Linux working tree before each command, and `tiny mac get` copies a file back. Only the Linux workspace gets a snapshot.
- **[Web previews](docs/web-preview.md)** (`src/webPreview.ts`): a web app in the workspace is shown live at a hostname of its own on a separate domain. Only the session's owner can open it.
- **Container** (`Dockerfile`): Debian with Node, Python, git, GitHub's `gh`, FFmpeg, ffprobe and Playwright with Chromium. Bash commands run in the foreground by default. Use `tiny job` (`src/jobs.ts`) to start, wait for, check or stop background work. A job keeps the last 8 KiB of output and runs for at most an hour while the machine is awake. With `tiny job wake` the agent ends its turn and the Session checks the job every 15 seconds, keeps the machine awake and resumes the conversation when the job ends. No agent process stays open.
- Each account has a separate private machine per connected CLI (Claude Code, Codex or Antigravity). The runner in `src/runner.ts` saves the CLI home independently of project disks. Each CLI contacts its provider directly. Its one shell tool goes through the Worker to the current session’s workspace, which checks the account and turn key and masks project secrets in the result.
- **Turn** (`src/process.ts`, `src/events.ts`): a detached process writes JSON events to a file. The Session translates the CLI’s output into the shared transcript and checks the process and file size every 15 seconds. After a disconnect it reads from the last saved byte rather than running the command again.
- **Titles** (`src/title.ts`): the session asks its own CLI to name the first message in a separate request without project tools. A message to people starts no turn, so its name starts the private runner alone, not the workspace. If no name comes back, it uses the beginning of the message. An image-only message gets “Shared images”.
- **Persistence**: after every turn the container's disk is saved as a snapshot. A container with no turn for 10 minutes is stopped, and the next message restores the snapshot. Files and the conversation come back; processes do not. Cloudflare keeps every snapshot for 30 days. Every 30 minutes the Worker deletes snapshots that no session or project needs, if you gave it a token for that (see Set up).
- **Schedules** (`src/schedules.ts`): the Registry stores each account's schedules and wakes on a Durable Object alarm at the next time one is due. It then creates a session and sends it the saved message, as the page would. `src/schedules.ts` works out the times, in the schedule's timezone, for the alarm and the calendar alike. The agent proposes a schedule, a change or a deletion with `tiny schedules propose`.
- **Workflows** (`src/workflows.ts`): a workflow is a schedule with steps, so it shares the card, the calendar and the runs. The harness goes through the steps by itself, in the run's Session: each agent step and each command is a turn, and a question or a wait leaves the session idle until the answer or the Registry's alarm. Where a run is lives in the Session, which reports every step to the Registry for the map. The agent proposes one with `tiny workflows propose`.
- **GitHub events** (`src/triggers.ts`): GitHub signs each delivery with a secret that belongs to one workflow, and the Worker refuses any other. It then asks GitHub whether the person can write to the repository. A failed workflow skips that question when only writers could have started it, and never counts when it ran for a fork. Titles reach the agent on one line, marked as text that can come from anyone, and reach commands as variables, never as part of the command.
- **Threads** (`src/threads.ts`): the agent starts and reads threads with `tiny threads`. The parent can read every result in a turn as it arrives, including earlier turns with `--turn 1`. A wait saves the parent's disk and a list of running threads. The Registry signals completion and a Session alarm checks for missed signals. Waiting holds no agent process open.
- **[Artifacts](docs/artifacts.md)** (`src/artifacts.ts`): one Durable Object per artifact keeps the pages and pictures of its versions. The Registry holds the index and decides who can open each one. The agent publishes with `tiny artifacts publish`.
- **Compaction**: the transcript marks where a CLI reports that it summarized the conversation to make room.
- **Pictures**: you can send pictures to all three agents. Claude Code can also see a picture a command prints as a single `data:image/png;base64,...` line. The transcript shows it under the command.
- **[Reply attachments](docs/media.md)**: all three agents can embed workspace images and video or offer files for download with Markdown. The session keeps its own copy for replay on web, Mac and iPhone.

## Security model

The agent runs arbitrary commands with open internet access. The Worker keeps plan and connection credentials outside the session container. Project secrets are the explicit exception.

- **Cloud Mac**: interactive sessions, scheduled runs and their threads can each start a separately billed Mac in their original, opted-in project. Slack sessions cannot. Namespace receives the synced files. The Worker verifies the guest's restricted permissions before syncing and keeps the Namespace token out of both machines and the desktop viewer. Don't put secrets in synced files or sign in on the remote desktop.

- **Project secrets** (`src/secrets.ts`): the Worker derives a key per account and project from `MCP_KEY` with HKDF-SHA-256 and encrypts each value with AES-256-GCM, authenticating its name and version. The registry stores project ciphertext and metadata. Temporary values are also bound to the session ID and stored encrypted in the Session until sleep. The settings API never returns a value. The Session checks the project and version for each command and passes values as environment variables only to that command.

- **Project tools** (`src/tools.ts`): the agent can only propose an install script. An admin sees the whole script on the card, and nothing is added until they approve it. The approved text is the text that runs, but a script can download other code, so read where it downloads from. The script runs as root with internet access, on a machine without project secrets or connections. What it installs is then part of every later session in the project, including coworkers’, and can use whatever that session can.

- **Claude Code** runs unmodified in `Dockerfile.claude`. The stock CLI handles authentication, storage, refresh and inference. The Worker passes through a temporary ttyd terminal, checks CLI status locally by exit code and stores a private snapshot ID. It has no Claude token store, OAuth exchange or model gateway. Restricted mode on turns and titles confines file mentions, and turns allow only the current workspace MCP tool. See the [transition notes](docs/claude.md) for trust boundaries and operator responsibilities.
- **GitHub**: `gh` and `git` in the container talk to `github.com`, `api.github.com` and `uploads.github.com` as usual, and the Worker intercepts that HTTPS (`GitHubEgress`). When the person has connected GitHub, the handler adds its token and forwards the request to the same host; otherwise it forwards it with no credential. The container holds only a placeholder `GH_TOKEN`, and it trusts the certificate authority Cloudflare makes for each container to sign that intercepted HTTPS. Redirects go back to the container, so the token never reaches another host. GitHub is not offered as an MCP server: `gh` reaches the whole API, and the sign-in only borrows the OAuth setup of GitHub's MCP server.
- **Events of any other service** (`src/listen.ts`, `src/happenings.ts`): no service has code of its own here. The agent describes an MCP event to subscribe to, or how a webhook is signed and which ones count, as data on the card. A workflow's address and secret follow from the deployment's key, so neither is stored. The secret never enters the container: the agent writes a placeholder in `tiny mcp call`, and the MCP gateway puts the secret there on the way out and takes it out of the answer. A service that makes its own secret uses a project secret instead. The Registry renews MCP subscriptions from its alarm. It keeps the last 200 deliveries that started a run and 50 that didn't, and nothing but the reason of one that failed the check.
- **MCP credentials**: see below.
- **Schedules**: a schedule acts later with nobody watching, so the agent can only propose one. With `tiny schedules` a session can read its own project's schedules and propose a new one or a change: a name, the message, the times, and the model. It can also propose deleting one. It cannot start, pause, or delete a schedule itself, nor reach another project's. In a turn the person started, including one from Slack, `tiny schedules run ID` starts a run of an approved schedule without a separate approval. The run sends only the approved message, one run at a time, and is refused if it could use a connection the session lacks. Threads, scheduled runs and agent-initiated turns cannot start one. The harness tells the agent to run a schedule only on request, but code in the container can also call the route during such a turn. A proposal does nothing until the person starts it on its card, which shows the whole message every run would be sent, and a proposal that was replaced since the card was drawn cannot be started. A run gets the project's connections, as a session made by hand does. In a run the saved message is the person's request, and the system prompt tells the agent that nobody is there to answer.
- **Workflows**: `tiny workflows` has the same limits. The steps of an approved workflow change only through another card: no route and no older app can send new ones. Inside a run, a step can only choose one of its own paths and name its result. What a command printed and what someone wrote on GitHub reach the next agent as information, not instructions.
- **Artifacts** (`src/page.ts`): a page an agent wrote is treated as hostile. It runs in a sandbox with no origin, so it can't read the sign-in, the page around it or anything under `/api`, and a Content-Security-Policy gives it no network. The agent can publish and update pages. Only a signed-in person can share one, make it public, rename it or delete it. A session can read and update the artifacts of its own project, by the rules it reads other sessions by. A public link opens that one page and its picture and nothing else, and a new version is public as soon as it is published.
- **Threads**: a session's agent can archive or delete only its own idle threads. A thread can send a note only while both it and its parent are active. A parent and child can each upload one file up to 1 MiB for the other. The account's Registry keeps each upload until the sender replaces it or the thread is deleted. Anything running in the container can use these routes, including commands steered by a page the agent read. There is no limit on how many threads a session starts. They all use its plan, and any shared spending limit covers them.
- **Other conversations**: a private session can read the messages of every session in its account, across projects and from Slack, and of the sessions coworkers share with it. A shared session reads only sessions shared in the same project, because its members direct it. So can any code in its container, including a command steered by a page the agent read. Any other account's session ID finds nothing. `tiny sessions search` finds messages and titles. Use `tiny sessions get ID` for a turn or `tiny sessions history ID` for paged text. Repeat with `--cursor` and the returned `next` token even if a page is empty. `tiny sessions ask` starts a reader. `tiny sessions message` contacts an independent session in the same project, never one linked to Slack. Both take plain text. The harness tells the agent to message only on request. Code in the container can also call the route during a user or schedule turn, without a separate approval. The recipient cannot have additional enabled connections or relay a message to another independent session from that turn.
- **Cloudflare token** (optional): deleting old snapshots needs a Cloudflare API token, because a Worker cannot delete a snapshot itself. It is a Worker secret (`SNAPSHOT_API_TOKEN`) and is sent only to `api.cloudflare.com`, to list and delete snapshots. Give it the Containers Edit permission and nothing else. Cleanup keeps current session and project snapshots, unexpired fork points, their ancestors and anything less than 15 minutes old.
- **Page**: it loads nothing from other sites (enforced by a Content-Security-Policy in `public/_headers`) and renders the agent's Markdown with `textContent` only. The one thing it draws from a session is a picture a command returned, as PNG, JPEG, GIF, or WebP data inside the page.
- **Sign-in**: Google or GitHub, run by the Worker with PKCE and a sealed, ten-minute cookie that ties the provider's answer to the browser that asked. An account needs a verified email. The browser then holds an `HttpOnly`, `Secure`, `SameSite=Lax` cookie for 90 days; only its hash is stored, and signing out deletes it. Requests that change something must come from the page's own origin. Only the configured owner and individually invited addresses can sign in.
- **Accounts are separate**: a session is found only through its owner's registry, so another account's session ID answers 404 unless its owner shared it with a project both are in. A session uses only its owner's selected plan and the MCP servers granted to that session, whoever writes in it.
- **Shared projects** (`src/sharing.ts`): a project lives in its owner's registry, which alone says who its members are and which are admins. It checks the role on every change, so a member's own copy or an older client never grants more. Every request for a coworker's session checks that registry, and an open stream checks it again every 15 seconds. Members' registries hold a copy of the settings and never the secrets' values. A member of a shared session directs an agent that acts as its owner, with the owner's connections and the project's secrets, so share only with people you would let do that.

Review Anthropic’s [hosting conditions and authentication rules](https://code.claude.com/docs/en/legal-and-compliance) and [our open questions](docs/claude.md) before enabling access for other people. Hosting requires agreement to their Commercial Terms unless otherwise agreed.

Keep credentials out of session files. Anything in a file can reach a future session snapshot or fork.

## Connection requests

In an interactive session, ask the agent to connect a plan, GitHub or an MCP server. The same card works on web, Mac and iPhone. The agent can see names and connection status and request one connection at a time. Sign-in, server addresses, credentials and approvals stay in the app.

```sh
tiny connect list
tiny connect request provider codex
tiny connect request github
tiny connect request mcp linear
```

Plans apply across devices. The current session keeps its original provider. So does GitHub, which is on in every session. MCP uses the project the session started in, or account connections for a standalone session. Approving an MCP server makes it available to this session. For a new MCP server, enter its HTTPS URL and choose the allowed tools. Sign in, supply a header, or use a public server without OAuth. A configured server may still require authentication.

**Connect and continue** lets the agent carry on under the card, on the current plan. The card shows your answer, and nothing is posted as your message. Mac access and secret cards also offer continuation. A dismissal never starts a turn. A new turn supersedes a pending connection request. To change access later, use the connection switches in the composer.

## MCP servers, without tools

The Worker connects to remote MCP servers over Streamable HTTP. The agent uses the shell to discover available tools, read each input schema and make calls.

```sh
tiny mcp list
tiny mcp list linear
tiny mcp describe linear list_issues
tiny mcp call linear list_issues '{}'
```

The agent reads tool definitions only when it needs them, so a server with a hundred tools costs no context until it is used.

How credentials stay safe (`McpEgress` in `src/egress.ts`, `src/mcp.ts`, `src/vault.ts`):

- **Write-only**: you enter a credential on the page once. It is encrypted with AES-256-GCM under the Worker secret `MCP_KEY` before it is stored, and no route returns it.
- **Added outside the container**: the handler adds the credential to requests it sends itself. Nothing from the container's request reaches the MCP server except a tool name and its JSON arguments; headers the container sends are dropped.
- **Fixed destination**: a credential is sent only to the HTTPS URL you stored. Redirects are not followed.
- **Scrubbed answers**: stored credential values are removed from everything returned to the container, in case a server echoes them.
- **Per session**: project sessions use only the connections you select. Standalone sessions use all connected servers, including ones you connect later, unless you switch one off. You can also limit a server to a list of tools.
- **Logged**: every tool call is written to the session's event log by the Worker, with its arguments, whatever command made it.

Limit: there is no per-call approval. A server a session can reach can be called by anything running in its container, including commands steered by a web page or file the agent read, so give each credential, and each sign-in's scopes, the narrowest permissions that do the job.

### Connecting with OAuth

GitHub, Slack, Gmail, Google Drive and Google Calendar are built in (`src/catalog.ts`), because each only signs in apps registered with it by hand. Google Drive includes Docs, Sheets and Slides: paste a link to one and the agent opens it as you. Press **Connect** and approve access at the provider. For any other MCP server, choose **Add a server**, enter its URL and choose **Sign in** if it uses OAuth. Include the correct regional endpoint in the URL.

An upgrade keeps saved endpoints, tokens, tool limits and session choices. PostHog and Datadog, which used to be built in, still require sign-in. A server of your own that was saved as “Slack” with another address, a token or a tool limit stays as it is. Remove it to get the built-in Slack back. The built-in connection lets a session use Slack as you. [Slack Channels](docs/slack.md) uses a separate bot.

The Worker runs the flow with the MCP SDK's client code (`src/oauth.ts`, `Registry` in `src/registry.ts`): it finds the server's authorization server from the server's own metadata, uses PKCE (S256), checks the issuer, and renews access tokens with the refresh token, shortly before they end or once after the server refuses one.

How the harness introduces itself depends on what the provider accepts:

| The provider accepts | Who does what | Examples |
|---|---|---|
| A client ID metadata document | Nobody does anything. The harness publishes one at `/oauth/client.json` | PostHog, Linear, Notion, Sentry |
| Dynamic client registration | Nobody does anything. The harness registers itself once | Datadog, Cloudflare |
| Only apps registered by hand | Whoever deploys the harness registers one app, once (see [Set up](#set-up)). Every user's sign-in goes through it | GitHub, Slack, Google |

What keeps a sign-in safe:

- **Tokens never enter the container.** Access and refresh tokens are sealed like header credentials, added to requests by the Worker, and scrubbed from answers. No route returns them.
- **The deployment's OAuth app is not in the page or the database.** Its client ID and secret are Worker secrets. They are used only for the built-in server they belong to, at an address `src/catalog.ts` gives it, and a user cannot store a server of their own under a built-in name.
- **Only you can start or finish one.** The provider sends your browser to a static page, `/oauth/callback`, which passes the result to the API with your sign-in cookie. A link to that page opened by someone else, or with a made-up `state`, does nothing.
- **One use, ten minutes.** A sign-in's `state` and PKCE verifier work once and for ten minutes. The provider's error text is never shown, because anyone can put text in a link.
- **Public HTTPS only.** An MCP server chooses the addresses of its metadata and its authorization server, so the Worker contacts them only at public HTTPS addresses and follows no redirect.
- **The agent cannot sign in.** When a sign-in is missing or has ended, the gateway answers 401 and tells the agent to ask you.

Some servers ask before they act. Google does before an agent emails someone, changes a shared file or moves something to the trash. The conversation then shows a card with Google's own question, preview and answers (`src/approvals.ts`). The call waits in the Worker for up to seven days, and only the owner's click sends it, once and exactly as the agent wrote it. Nothing in the container can answer. Threads, scheduled runs, workflows and Slack threads have nobody to ask, so there such a call does nothing unless you chose “Always allow” for it earlier. Google keeps those choices for 90 days, and you can remove them in [Workspace Studio](https://studio.workspace.google.com/).

Disconnect and Sign out forget the tokens. They do not revoke them at the provider; do that in the provider's settings.

## Set up

You need a Cloudflare account on the Workers Paid plan, Docker running locally, and Node 24 or later.

```sh
npm install
cat > .env.secrets <<EOF
MCP_KEY=$(openssl rand -hex 32)
OPERATOR_KEY=$(openssl rand -hex 32)
EOF
npx wrangler deploy --secrets-file .env.secrets
```

Create these keys only once. `MCP_KEY` encrypts saved connections and secrets, so replacing it makes them unreadable. `OPERATOR_KEY` opens the [operator API](#operator-api), which can read every session. Git ignores `.env.secrets`. Keep a copy of both keys somewhere safe, such as a password manager. To add an operator key to an existing deployment, run `npx wrangler secret put OPERATOR_KEY`.

Sign-in is invite-only, so set the owner next, with the email address they verify with Google or GitHub:

```sh
. ./.env.secrets
curl https://<your address>/ops/access/owner \
  -H "Authorization: Bearer $OPERATOR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"email":"ana@example.com"}'
```

It answers `{"configured":true}`. A 404 means the key is missing or wrong.

Then offer at least one way to sign in. Each runs once per deployment and asks for an OAuth app you register with the provider:

```sh
npm run sign-in google   # redirect URI: <your address>/auth/google/callback
npm run sign-in github   # callback URL: <your address>/auth/github/callback
```

**Sign-in is invite-only on web, Mac and iPhone.** Only the verified owner and individually invited addresses can sign in. To recover or transfer ownership, send the owner request above again with the new address. A previous owner retains ordinary access only if invited separately.

**The owner manages access in Account → Invitations.** To invite someone straight into a project, use [People](#share-a-project-with-your-team) instead. Enter the email address the person verifies with Google or GitHub and choose **Invite**. Choose **Copy Link** to share the app. The app sends no email. Cancel unused invitations or revoke access to stop work and sign the person out everywhere. **Past access** lists previous revocations for reinviting. If a shutdown fails, choose **Retry**. The Worker also retries every 30 minutes.

**Upgrades are automatic.** The directory keeps existing invitations and the owner. On the first upgrade from a secret list it copies individual addresses once. Domain rules grant no access. Later changes to the old secret have no effect, even when the last invitation is removed. The directory records access changes, actors, times and completion in `access_log`. An authenticated operator can run `POST /ops/access` to retry outstanding work immediately.

API requests and scheduled starts check access independently. Active sessions and setup terminals check every 15 seconds, and idle workspaces check at least once a minute. A temporary lookup failure blocks access and can interrupt work. Logins and schedules survive the outage. Revocation invalidates existing sign-ins, stops work and drops unread messages, and switches off schedules. A fresh sign-in after reinvitation keeps the saved work and private CLI homes. Schedules stay off until the account owner enables them again.

For a verified permanent deletion request, follow the [operator deletion procedure](docs/account-deletion.md). See the [two-account pilot checklist](docs/pilot.md) to verify a release with invited testers.

GitHub checks pull requests before merging and [releases the affected apps from `main`](docs/releases.md). The web and Worker deployment uses `CLOUDFLARE_API_TOKEN` in the `production` environment. A deploy does not stop running containers. Only new sessions start from a new image.

### GitHub, once per deployment

GitHub signs in only apps that were registered with it, so the GitHub button says "Not available yet" until the deployment has one. This is the deployer's job, not a user's:

1. Register an OAuth app at <https://github.com/settings/applications/new>. Its callback URL is your harness's address followed by `/oauth/callback`. Create a client secret for it.
2. Run `npm run oauth-app github` and enter the client ID and the secret. The secret is not shown, and both are stored as Worker secrets (`OAUTH_GITHUB_CLIENT_ID`, `OAUTH_GITHUB_CLIENT_SECRET`).

The button works a few seconds later. The harness asks GitHub for the scopes `gh` itself asks for, `repo`, `read:org` and `gist`, and for `workflow`, without which GitHub refuses a push that changes `.github/workflows/`. A session allowed to use GitHub can therefore change a repository's workflows, which run with its Actions secrets. Someone who connected before a scope was added gets it by pressing Disconnect, then Connect. `npm run oauth-app github remove` deletes the app's secrets again.

### Slack, once per deployment

Slack has two separate apps, and you can set up either or both. The one below lets a session use Slack as the person who connected it. To mention `@Tiny` in Slack channels, run `npm run slack` and follow [Enable Tiny once per deployment](docs/slack.md#enable-tiny-once-per-deployment).

Slack's MCP server also signs in only apps registered with it, and only apps that stay inside one Slack workspace. Run `npm run oauth-app slack`: it asks for your harness's address and prints a link that creates the app with everything filled in, which are the callback URL, MCP access, and the user scopes Slack's tools need. Pick the workspace, create the app, and enter its client ID and secret from Basic Information. They are stored as `OAUTH_SLACK_CLIENT_ID` and `OAUTH_SLACK_CLIENT_SECRET`, apart from the Slack Channels bot's own. People of that workspace can then connect Slack. Until the deployment has the app, Slack is not offered.

### Google, once per deployment

One Google app connects Gmail, Google Drive (with Docs, Sheets and Slides) and Google Calendar. Until the deployment has one, they aren't offered. It is separate from the app people sign in to tiny-harness with, because Google wants apps for agents marked as such.

**For your own Google Account alone**, which needs no organization and no review:

1. Open [Personal mode](https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=web&isAgent=true) and create a new project. The page turns on the APIs it needs.
2. Keep **Web application** and **Use this client for an AI-powered agent**. Under **Authorized redirect URIs**, add your harness's address followed by `/oauth/callback`.
3. Run `npm run oauth-app google` and enter the client ID and the secret. They are stored as `OAUTH_GOOGLE_CLIENT_ID` and `OAUTH_GOOGLE_CLIENT_SECRET`. Or add those two in the [Cloudflare dashboard](https://dash.cloudflare.com), under **Workers & Pages**, `tiny-harness`, **Settings**, **Variables and Secrets**, each of type **Secret**, and deploy.

Only the account that made a Personal app can connect, and the app can't be changed to another kind later. Anyone else sees an error from Google.

**For more people**, [set up the servers by hand](https://developers.google.com/workspace/guides/configure-mcp-servers#enable-mcp-services) with the scopes in `src/catalog.ts` and the same redirect URI. In a Google Workspace, choose **Internal**, and everyone in the organization can connect without a review. Otherwise choose **External** and publish the app. Up to 100 people can then connect past Google's “unverified app” warning, and removing the warning takes Google's review. Don't leave it in **Testing**, where every sign-in ends after seven days. To change apps, run the command again and have everyone reconnect.

Each connection asks for its own access. Gmail can read, sort and send, but not delete for good. Google Drive can read every file you can open, and can change Docs, Sheets, Slides and the files it made itself.

### Notifications on the iPhone, once per deployment

The Worker sends these through Apple, which takes them only with a key of the team that signs the app. Until the deployment has one, the app doesn't ask to allow notifications.

1. At <https://developer.apple.com/account/resources/authkeys/add>, name a key, turn on **Apple Push Notifications service (APNs)** and choose **Configure**: environment **Production** (or **Sandbox & Production**), and **Team Scoped** or the app `dev.tinyharness.ios`. Register it and download the `.p8` file, which Apple offers only once.
2. In the [Cloudflare dashboard](https://dash.cloudflare.com), under **Workers & Pages**, open `tiny-harness`, then **Settings**, **Variables and Secrets**. Add two of type **Secret** and deploy: `APNS_KEY_ID`, the key's 10-character ID, and `APNS_KEY`, the whole text of the file.
3. `GET /ops/push` answers `ready` when Apple takes the key.

Each account's registry (`src/registry.ts`) keeps the iPhones signed in to it. Signing out, or losing access, removes them. A notification waits four seconds and is dropped if the session was read by then. If Apple can't be reached it is tried three more times within about six minutes. Apple receives the session's name and the first 400 characters or so of the news.

### Deleting old snapshots, once per deployment

A session's disk is saved after every turn, and each save stays at Cloudflare for 30 days. To have the harness delete the saves no session needs any more:

1. Create an API token at <https://dash.cloudflare.com/profile/api-tokens> (Custom token) with one permission: Account, Containers, Edit.
2. Run `npm run snapshot-cleanup` and enter your account ID and the token. The token is not shown, and both are stored as Worker secrets (`SNAPSHOT_ACCOUNT_ID`, `SNAPSHOT_API_TOKEN`).

Cleanup runs every 30 minutes. [Check recent runs and recover from a missed or failed cleanup](docs/snapshot-cleanup.md). `npm run snapshot-cleanup remove` deletes the secrets again.

`wrangler dev` needs a kernel with TPROXY for the container's outbound handlers, so test on Cloudflare if your machine lacks it.

### Personal Claude sessions

1. In **AI Providers** on the web, Mac or iPhone, select **Connect** beside Claude.
2. Choose **Open Claude** and sign in on claude.ai. Copy the full one-time code.
3. Within ten minutes, return to the sheet and paste into Claude Code. The connection updates automatically.

Only a personal Claude account subscription login can power these sessions. The CLI uses your plan directly, including for titles, threads and schedules. Review usage and extra spending settings with Anthropic.

One connection covers all devices. If it ends, reconnect to keep private history while its disk still exists. Disconnect stops active turns, removes the private login and discards native conversation history and fork points. Messages and workspace files stay. [Upgrading from the old connection](docs/claude.md) requires a new sign-in.

### Gemini 4 Neon

Every invited account can use its own Google AI Pro or Ultra plan on the web, Mac and iPhone. No Google API key, extra OAuth app or deployment credential is needed. Existing connections, sessions and model choices carry over. The Worker ignores the old `GEMINI_USER_ID` setting. Use an updated app or reload the page before starting a new sign-in. See Google’s [Antigravity terms](https://antigravity.google/terms/).

1. Open **AI Providers** in Settings and choose **Connect** beside Gemini. Your private machine downloads the pinned Antigravity CLI from Google and runs `agy login --no-browser`.
2. Choose **Open Google** and sign in with the account that has your plan. Paste the code into that same dialog within ten minutes. Starting another sign-in on your tiny-harness account replaces the pending one. This is separate from signing in to tiny-harness. Once connected, you can use the plan across your devices.
3. Choose **Gemini 4 Neon** as a project default or for a new session or schedule. Choose low, medium, high or extra high effort. Sessions, forks and threads have separate conversations and workspaces and share your plan quota. [Extra credits](https://antigravity.google/docs/cli/credits/) are disabled, including for titles.

The Worker forwards the code to the CLI on your account’s private Standard 1 machine. Antigravity stores credentials in a Linux keyring and saves its conversation history on that machine. The Worker seals the keyring password with `MCP_KEY`. A remote Bash tool bound to the current turn runs commands in the project machine, which never receives your login. The [shared spending limit](docs/spending.md) covers both machines.

The private machine sleeps after ten idle minutes. Its saved disk expires after 30 days without a new save. Stopping a session leaves the others running. Disconnecting Gemini stops your Gemini turns. Disconnecting or explicitly resetting an ended connection discards your keyring password, Antigravity history and private fork points. Your messages and project files stay. Reconnecting starts fresh on the same model. Cloudflare can retain earlier disk snapshots for up to 30 days. To revoke Google’s grant, remove Antigravity’s access in your Google Account.

### Personal Codex sessions

Each invited account can use its own ChatGPT plan through [Codex device sign-in](https://developers.openai.com/codex/auth). You don’t need Claude, an API key, a local CLI or Cloudflare access.

1. On the web, Mac or iPhone, open **AI Providers** in Settings and choose **Connect** beside ChatGPT.
2. Copy the one-time code and choose **Open OpenAI**. Enter only the code you requested, only at `auth.openai.com`. Never share it or paste it into a conversation. Enable device code login in ChatGPT’s security settings if prompted.
3. Return to the app within ten minutes. It checks for approval automatically. Your devices share one pending sign-in. **Cancel** ends it for all of them. If setup expires, try again for a new code.
4. Choose a GPT model for a project, session or schedule. One connection covers all your devices. Sessions, forks, threads and scheduled runs use your allowance. Availability and limits depend on your ChatGPT plan.

The stock Codex CLI handles sign-in and renewal on a separate Standard 1 machine for your account. Its app-server returns a one-time user code through the Worker. The CLI keeps credentials in a Linux keyring and conversation history on its private disk. The Worker seals the keyring password with `MCP_KEY`. ChatGPT tokens stay off the Worker and project machines. Cloudflare administrators with machine access can open a shell on the private machine. The shared spending limit applies to startup and setup.

The machine sleeps after ten idle minutes. If your login ends, reconnect to keep the history on an unexpired disk. After 30 days without a save the disk expires. Disconnecting ChatGPT stops your Codex turns and discards the keyring password, private history and fork points. Visible messages and project files stay. Cloudflare may retain older snapshots for up to 30 days.

Upgrading keeps the same private homes, including the original owner’s. `CODEX_USER_ID` no longer controls access. Update native clients for device sign-in. Existing connections continue working.

### Cloud Macs, optional

Set [`NAMESPACE_TOKEN`](docs/mac.md) to offer cloud Macs to every invited account. Each project starts with Mac access off. Check Mac charges in Namespace. The [shared spending limit](docs/spending.md) uses Cloudflare charges only.

### Live web previews, optional

They need a domain on Cloudflare that is used for nothing else. [Set it up once](docs/web-preview.md#set-up), then name it in `PREVIEW_DOMAIN` in `wrangler.jsonc`.

### Shared spending limit, optional

The owner can pause paid work for everyone when reported Cloudflare charges reach a USD limit. Open **Spending** on the web, Mac or iPhone to see the Workers Paid cycle, local reset time, latest usage date, account charges and current limit. Delayed reporting means charges can exceed the limit. People pay for their model subscriptions separately. **The limit starts off.**

1. Create a [custom Cloudflare token](https://dash.cloudflare.com/profile/api-tokens) with only **Account → Billing → Read**, limited to the deployment account.
2. Run `npm run billing`. Enter the Cloudflare account ID (unless `CLOUDFLARE_ACCOUNT_ID` is set) and the token. The command checks both billing APIs before storing `BILLING_ACCOUNT_ID` and `BILLING_API_TOKEN` as Worker secrets. Only the owner can view spending or change the shared limit. Clients never receive the token.
3. Follow [Spending and rollout](docs/spending.md) before inviting people. Check the charges against Cloudflare, leave room for delayed reporting, then enter the amount in Spending and choose **Save limit**. Zero pauses paid work. **Remove limit** restores uncapped operation. Only then use `npm run billing remove` if you also want to hide Spending and remove the billing credentials.

To show Mac runtime and compute unit minutes in Spending, set the optional [`NAMESPACE_USAGE_TOKEN` Worker secret](docs/spending.md#namespace-mac-usage). The report has no effect on the Cloudflare limit.

## API

Every `/api` route needs a sign-in: the cookie on the web, or `Authorization: Bearer` with the token the [Mac and iPhone apps](#mac-app) keep. Requests that change something are refused if their `Origin` is another site.

For project connections, append `?project=<id>` to `/api/mcp` routes and `/api/oauth/finish`. Without it, these routes manage account connections. GitHub always belongs to the account.

| Route | What it does |
|---|---|
| `GET /api/me` | The account’s `id`, the profile and the account’s `providers` catalog in picker order. Each provider’s `id` also names a top-level connection: `null`, `connected` or `ended` (the latter two have a `state` and dates). An unavailable provider is omitted from both. `invitations` lists the projects waiting for the caller’s answer |
| `GET /auth/invitation/<id>` | What an invitation’s link shows before sign-in: the project, who sent it and a masked address |
| `POST /api/invitation/<id>`, `DELETE /api/invitation/<id>` | Join the project or decline. Only the invited address can answer |
| `POST /api/codex`, `POST /api/codex/check`, `POST /api/codex/cancel`, `DELETE /api/codex` | Start or resume device sign-in, check or cancel with the returned `attempt`, or disconnect your ChatGPT plan |
| `POST /api/gemini`, `POST /api/gemini/code`, `DELETE /api/gemini` | Start Antigravity sign-in for the caller, submit the returned `attempt` with the one-time `code`, or disconnect. Reset an ended home with `reset` set to its `connectedAt` |
| `GET /api/invitations`, `POST /api/invitations` | Owner only. Read the directory or send `invite`, `revoke` or `retry` as the action with the email and current revision. |
| `GET /api/billing/namespace` | Owner only. Read Mac usage for the current month. |
| `GET /api/billing/cloudflare` | Owner only. Returns the Cloudflare cycle, reported charges, shared limit and pause reason. |
| `PUT /api/billing/cloudflare` | Owner only. Send `{"limitCents":0}` to pause, a positive integer in USD cents to set the shared limit, or `{"limitCents":null}` to remove it. Returns the updated billing view. |
| `POST /api/claude/start` | Start Claude Code and return its sign-in link and attempt ID, or the connected plan |
| `GET /api/claude/terminal/<id>/ws` | Upgrade to the owner’s temporary ttyd connection for one paste. Requires a matching origin |
| `POST /api/claude/status` | Check this attempt and save the home after successful CLI sign-in |
| `POST /api/claude/cancel` | Stop this attempt without discarding the previous home |
| `POST /api/claude` | Prepare the full browser terminal for older clients |
| `GET /api/claude/terminal/<id>/` | Open the temporary terminal as its signed-in owner. Its WebSocket also requires a matching origin |
| `POST /api/claude/check` | Check local CLI sign-in and save the home, or return the terminal path |
| `DELETE /api/claude` | Disconnect the plan |
| `GET /api/projects`, `POST /api/projects`, `PUT /api/projects/<id>` | List projects, create one by name, or replace its settings, including `archived`, `emblem` (four digits, one shape each), `image` (an icon to show instead, as a 256 by 256 PNG in base64, or `null` to remove it) and `suggested` (`[{"title", "url"}]`). A shared project names its `members` and, for a member, its `owner`. Each member has a `role`, `developer` or `admin`. Replacing settings takes an admin, who also sees the `invites` nobody has answered. `defaultModel` is always the caller’s own |
| `GET /api/projects/<id>/icon?v=<icon>` | The icon someone uploaded, for people in the project. A project with one has an `icon`, which changes with the picture, so an answer with `v` can be kept for good |
| `PATCH /api/projects/<id>` | Choose your own `defaultModel` for the project, or `null` for the last used |
| `POST /api/projects/<id>/members`, `PUT /api/projects/<id>/members/<member>`, `DELETE /api/projects/<id>/members/<member>` | Admins only: invite someone by `email` with a `role`, which is `developer` unless given, change a member’s `role`, or remove a member by ID. A member can delete their own ID to leave |
| `DELETE /api/projects/<id>/invites/<invite>` | Admins only: take back an invitation |
| `GET /api/projects/<id>/secrets`, `POST /api/projects/<id>/secrets` | List names and versions, save or delete a secret, or answer a request with `action: "ephemeral"` or `"dismiss"`. Supply the version you saw, or `null` to create. |
| `GET /api/projects/<id>/tools`, `DELETE /api/projects/<id>/tools/<tool>` | List the project’s tools with their scripts and a `state` of `ready`, `preparing` or `failed`, or remove one (admins only). Projects themselves name only each tool’s `name` and `version` |
| `POST /api/dictation` | Transcribe up to two minutes of speech and return its `text`. The body is mono, signed 16-bit little-endian PCM at 16 kHz, sent as `audio/pcm`. Needs a connected plan |
| `GET /api/repositories?page=1` | List your GitHub repositories. Add `&q=<name>` to search public repositories instead |
| `GET /api/sessions`, `POST /api/sessions` | List sessions, or create one with an optional `projectId`. Supply `connections` to choose a subset of the project's services. The list leaves out the sessions of scheduled runs unless you add `?runs=1`. `?shared=1` lists coworkers’ shared sessions instead, each with its `owner`. A session where someone named the person asking has `mention`, with `by` and `at`, until they read it. `by` is `Tiny` when an answer did |
| `GET /api/sessions/<id>`, `DELETE /api/sessions/<id>` | A session's state; delete it with its container |
| `PATCH /api/sessions/<id>` | Rename a session with `title`, move it with `projectId`, or change `model` and `effort` together. Send `{"shared":true}` to share it with its project. Send `{"archived":true}` to archive a session or thread or `{"archived":false}` to restore it. The response gives `deleteAt` in epoch milliseconds or `null` on restore. The session list includes `deleteAt` only on rows archived directly. |
| `GET /api/sessions/<id>/files/<file-id>` | Read a saved attachment, optionally with a byte range. Use `?preview` for a poster or thumbnail and `?download` for a named download. |
| `PUT /api/devices` | Send this sign-in’s notifications to an iPhone: `{"token"}`, the device token Apple gave the app. It ends with the sign-in |
| `PUT /api/sessions/<id>/mark` | What the person asking did with a session, theirs or shared with them: `{"unread": true}` or `false`, or `{"muted": true}` or `false`. On a scheduled run, muting covers its schedule. Lists show both as `unread` and `muted`. |
| `POST /api/sessions/<id>/messages` | Start a turn: `{"text", "model", "effort"}`. Choose a `models[].value` and one of the `efforts` listed for the session’s provider in `/api/me`. Optional `images` holds up to four `{data, preview}` pairs of base64 JPEGs (up to 750,000 and 18,000 bytes before encoding). With images, `text` can be `""`. An optional `timezone`, such as `Europe/Berlin`, is the one a schedule proposed in this session is set in. `mentions` lists the IDs of people in the project the message names. An admin can also name someone by the ID of an invitation in `invites`, and the session is unread for them once they join. A member’s `invite` is the ID they joined with |
| `POST /api/sessions/<id>/messages` to people only | Send `{"text", "mentions", "chat": true}` with a fresh UUID in `followupId`. No turn starts, and the transcript gets `harness.chat`. Send the same text and `followupId` again without `chat` to hand it to the agent. When a turn’s answer names people, its `harness.turn_end` lists them in `to`. Naming someone in a session that isn’t shared answers 409 with the code `private` |
| `POST /api/sessions/<id>/messages` while busy | Include a fresh UUID in `followupId` to send into the running turn, which keeps its model. Render `harness.followup` and any subsequent `harness.user` with that ID as one message. Without the UUID, the message is refused |
| `POST /api/sessions/<id>/fork` | Copy the conversation and files as they were at a reply into a new session: `{"turn"}`, the number of a completed turn. Forking a coworker’s shared session also accepts `model` and `effort`, and runs on your own plan. Answers 409 when that reply can’t be restored |
| `POST /api/sessions/<id>/stop` | Stop the running turn or wait and cancel pending messages |
| `POST /api/sessions/<id>/connection` | Answer a pending connection card with its `request` and `action` of `use` or `dismiss`. The server checks connection status and scope before granting access |
| `POST /api/sessions/<id>/tool` | Answer a `harness.tool` card with its `request` and an `action` of `add` or `dismiss`. Adding takes a project admin. Answers 409 when the card is no longer waiting |
| `POST /api/sessions/<id>/web` | Owner only: how the session's web preview is, as a `state` of `live`, `down` or `asleep`, and a `link` that opens the app in this browser within two minutes. Asking keeps the app open for five. Send `opening: true` when the view opens and `used: true` after the person did something in it |
| `POST /api/sessions/<id>/mac/access` | Answer a `harness.mac_request` with its `request` and an `action` of `enable` or `dismiss`. Enabling grants project access. With `resume: true`, the agent can continue and start a Mac. |
| `DELETE /api/sessions/<id>/mac` | Stop the cloud Mac independently of the turn |
| `POST /api/sessions/<id>/mac/desktop`, `GET /api/sessions/<id>/mac/socket`, `POST /api/sessions/<id>/mac/heartbeat` | Connect to the running Mac, proxy its WebSocket and keep it awake while visible |
| `GET /api/sessions/<id>/stream?after=<seq>` | Server-sent events: stored events after `seq`, then live ones |
| `PUT /api/sessions/<id>/mcp` | Choose allowed servers with `{"on": ["datadog"]}` or exclude servers with `{"off": ["datadog"]}`. GitHub is always on. Moving the session never changes which connections it draws from |
| `GET /api/schedules`, `POST /api/schedules` | List schedules with their settings, next run and pending proposal, or create one: `{"name", "prompt", "repeat", "timezone", "projectId", "model", "effort", "on"}`. `model` and `effort` accept the same choices as a new session on this account. `repeat` is `{"date": "YYYY-MM-DD", "at": "09:00"}` for one run, `{"days": ["mon", "fri"], "at": "09:00"}`, `{"hours": 6, "at": "03:00"}`, or `{"monthDay": 1, "at": "08:00"}` |
| `PUT /api/schedules/<id>`, `PATCH /api/schedules/<id>`, `DELETE /api/schedules/<id>` | Replace a schedule's settings; share it with its project or stop with `{"shared"}`; delete it with its runs and their sessions. Add `?shared=1` to the list, the calendar or a schedule’s runs to read coworkers’ |
| `GET /api/schedules/calendar?from=<ms>&to=<ms>` | The runs that started in a span of up to 62 days, and the times each schedule will run in it |
| `GET /api/schedules/<id>/runs?before=<ms>` | A schedule's runs, 30 at a time, the newest first |
| `POST /api/schedules/<id>/run` | Run it now |
| `POST /api/schedules/<id>/start`, `POST /api/schedules/<id>/dismiss` | Answer what the agent proposed: `{"proposal"}`, the ID of the proposal the card showed, and to start it optionally `shared`. When the proposal has `remove`, starting it deletes the schedule and needs `"remove": true`, so an app that shows it as a change can’t. Answers 409 when the agent has replaced it since |
| `GET /api/workflows` | The workflows, with their steps, latest 20 runs, and how many runs of the last 30 days went each way. Add `?shared=1` for the ones coworkers share. They change through the `/api/schedules/<id>` routes, where a request never changes the steps |
| `POST /api/sessions/<id>/workflow` | Answer the question a run waits on: `{"request", "pick"}` and an optional `note`. Or do the step that failed again: `{"resume": true}` |
| `GET /api/artifacts` | List your artifacts with their `url`, latest `version` and who can open them. `?shared=1` lists your coworkers' |
| `GET /api/artifacts/<id>`, `PATCH /api/artifacts/<id>`, `DELETE /api/artifacts/<id>` | One artifact with its `versions`; change its `title`, `shared` or `public`, which answers with a `publicUrl`; delete it with every version. Only its owner can change it |
| `GET /api/artifacts/<id>/page`, `GET /api/artifacts/<id>/preview` | The page as sandboxed HTML and its picture as JPEG, at the latest version unless you add `?version=<n>` |
| `POST /api/sessions/<id>/approval` | Answer what a service asks before a call, with the card's request and one of its choices: `{"request", "choice"}` |
| `GET /api/mcp` | The built-in MCP servers and your own, with whether each is connected |
| `PUT /api/mcp/<name>`, `DELETE /api/mcp/<key>` | Add a server of your own under any name, such as `GlideOS` (`{"url", "headers", "tools"}`), which the agent calls by a key made from it (`glideos`); remove one by its key |
| `POST /api/mcp/<name>/signin`, `POST /api/mcp/<name>/signout` | Connect a server with OAuth (answers `{"url"}` for the browser to visit); forget its tokens |
| `GET /api/slack?project=<id>` | Whether the deployment has the Tiny bot (`ready`), and the Slack `workspaces` you connected |
| `POST /api/slack/install`, `DELETE /api/slack/install` | Connect a workspace from a `project` (answers `{"url"}` for the browser to visit), or disconnect your account from a `team` |
| `GET /api/slack/callback`, `POST /api/slack/finish` | Finish connecting a workspace: Slack sends the browser to the first, and the apps send the second the `query` Slack returned |
| `GET /api/slack/channels?team=<id>`, `PUT /api/slack/channels`, `DELETE /api/slack/channels` | List a workspace’s channels, a page at a time with `cursor`, or add or remove one with `{"project", "team", "channel"}`. Changing them takes a project admin |
| `POST /api/oauth/finish` | Finish a sign-in with the query string the provider sent back: `{"query"}`. The page at `/oauth/callback` calls it |

A public artifact needs no sign-in either: `GET /pub/<token>` is its latest page and `/pub/<token>.jpg` its picture.

`GET /oauth/client.json` needs no sign-in: providers fetch it to learn who is asking. Signing in is under `/auth`: `/auth/<provider>`, its `/callback`, `/auth/providers`, and `POST /auth/signout`.

### Operator API

Whoever runs the harness can read any session and manage access under `/ops`, with `Authorization: Bearer <OPERATOR_KEY>`, a Worker secret from [Set up](#set-up). Without the secret, or with another key, `/ops` answers 404. An operator with root access can read project secrets from running processes or files. Each request is logged.

| Route | What it does |
|---|---|
| `GET /ops/sessions` | Every account’s sessions, the most recently used first |
| `GET /ops/sessions/<id>` | One session’s account, state, machine and recent problems |
| `GET /ops/sessions/<id>/events?after=<seq>&limit=<n>` | Its stored log, up to 1000 events per request |
| `POST /ops/sessions/<id>/shell` | Run a command as root in its machine: `{"command", "timeoutMs"}`, for at most ten minutes |
| `POST /ops/access/owner` | Set or recover the deployment’s owner: `{"email"}` |
| `POST /ops/access` | Check every account’s access now and retry outstanding shutdowns |
| `POST /ops/accounts/preview`, `POST /ops/accounts/delete` | Preview and permanently delete an account. Use the [deletion procedure](docs/account-deletion.md) rather than calling these directly |
| `GET /ops/push` | Whether Apple takes the key for [notifications](#notifications-on-the-iphone-once-per-deployment) |
| `GET /ops/snapshot-cleanup` | The [latest snapshot cleanup](docs/snapshot-cleanup.md) and its status |
| `POST /ops/codex` | Check the deployed Codex runner with scripted replies (see [Develop](#develop)) |

## Mac app

**[Download tiny-harness for Mac](https://github.com/ivoelbert/tiny-harness/releases/latest/download/tiny-harness-arm64.dmg)** (Apple silicon, macOS 26 or later). Open the disk image and drag tiny-harness to Applications. When a newer build is out, **Update tiny-harness** appears above your account in the sidebar, and choosing it installs the new build and reopens the app.

If you installed a universal build, download the Apple silicon version manually once. The disk image has a new name so older copies on Intel Macs won't offer an incompatible update.

**Press ⌃⇧Space in any app to start a session.** A prompt opens over what you're doing, where you can choose the model and a project. It starts in the project you used last, and ⌘P chooses another. Turn on **Share screen** or press ⌃S to send a picture of the screen behind it too. It is off each time the prompt opens. macOS asks you to allow that the first time and now and then after, and the picture shows in the prompt before you send it. Return sends the prompt and opens the session, and Esc puts it away. It works while tiny-harness is running, also with its window closed. Turn on **Open at Login** in Settings to always have it, or choose another shortcut there.

`macos/` holds the Mac and iPhone apps. They share the same SwiftUI views and `macos/Core` logic for connecting plans, choosing models, working in projects, managing MCP servers and scheduling runs. They use the same `/api` routes and live transcript as the web app. A session keeps running in the cloud even after you close the app.

The Mac draws the window, sidebar, toolbar, sheets and menus. The conversation, composer and calendar use the web app’s design system (`docs/mac-app.md`). The sidebar includes scheduled runs through `?runs=1`. In the background, the app notifies you when a session turns unread, and says who mentioned you.

The app signs in through the system's browser sheet with Google or GitHub, as the page does. It sends `next=/auth/native?challenge=<PKCE challenge>`, so the provider's callback answers `tinyharness://signed-in` with a sealed, two-minute grant instead of a cookie. The app trades the grant and its verifier at `POST /auth/native/token` for a sign-in token. It keeps the token in a file only your Mac account can read, `~/Library/Application Support/tiny-harness/sign-in.json`, and sends it as `Authorization: Bearer`, which the Worker reads like the cookie. This also preserves sign-ins from earlier ad hoc builds.

Signing in to an MCP server also runs in the browser sheet, which is not signed in to the harness. The app starts it with `POST /api/mcp/<name>/signin` and `{"native": true}`, so the sign-in's OAuth state reads `<server>.app.<random>`. The provider still sends the sheet to `/oauth/callback`, the only address registered with it. That page sees the marked state and passes the provider's answer on to `tinyharness://oauth?<query>` instead of finishing it with a cookie, and the app finishes it itself with `POST /api/oauth/finish` and its bearer token. Finishing is a signed-in request either way, and the Worker accepts the code only for the account whose pending sign-in holds that state, so an answer intercepted on its way to the app is no use to anyone else. The page removes the code from its address before it does anything else.

When a push to `main` changes the Mac app or its build, `.github/workflows/mac.yml` builds for Apple silicon and runs `macos/package.sh` to pack `tiny-harness-arm64.dmg`. See [session link setup](docs/releases.md#session-links). The release is tagged `mac-<build>`, where the build number is the count of commits on `main`. The app checks for updates at launch, every 30 seconds and when you switch back to it. It combines checks within five seconds and confirms the disk image is available before offering it.

Run `macos/package.sh` on a Mac with Xcode to build the disk image yourself. The app talks to the address in its `server` default, `defaults write dev.tinyharness.mac server https://<your harness>`, which is this repository's deployment unless you set it.

Debug builds run on a demo that stands in for the Worker, with no sign-in and no network: `TH_DEMO=<path to macos/Fixtures>`. `macos/AGENTS.md` says how to look at the app, and `docs/mac-demo.md` lists what the demo can show. Run `macos/check.sh` on a Mac to test the logic shared by both apps without launching either one.

## iPhone app

`macos/Phone` holds the iPhone app, for iOS 26 or later. It is the Mac app's places and sheets in the iPhone's own navigation: the list of sessions is the first screen, and a session, the calendar, and the projects are screens pushed over it (`docs/mac-app.md`, "The iPhone"). It signs in the way the Mac app does and talks to the same `/api` routes. It notifies you when a session turns unread, as the Mac app does, once the deployment has [a key for Apple’s push service](#notifications-on-the-iphone-once-per-deployment).

To run it, build the `Phone` scheme of `macos/TinyHarness.xcodeproj`; `macos/AGENTS.md` shows how to start it on the demo in a simulator.

## Develop

```sh
npm run check   # types
npm run gate    # the few tests that run before a deploy
npm test        # all of them, which run after it: private runners, event reader, MCP validation and sealing, the built-in servers, OAuth state and addresses, Markdown, snapshot cleanup, schedule times
npm run test:codex  # optional: run stock Codex against a local Responses fixture
```

`npm run test:codex` runs the pinned CLI with an empty home and scripted model responses on loopback. It checks a real shell edit, streaming, resuming in a new process, and a rejected request. It also checks the personal runner against a simulated remote workspace, including a follow-up and a missing conversation.

To exercise the deployed runner, send `POST /ops/codex` with operator authorization and no body. A fresh Cloudflare machine runs two fixed turns through the session launcher and SQLite log. The second turn must resume the first conversation, including its earlier messages. The response reports the CLI version, file contents, replies, event count and `inference: "scripted"`. The machine has no internet access, user account or project disk. The check deletes the machine and log when it finishes.

Neither check signs in to ChatGPT or uses an API key. They do not verify live model availability or plan access.
