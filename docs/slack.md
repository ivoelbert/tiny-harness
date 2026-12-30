# Connect Tiny to Slack

Open **Projects → your project → Channels → Add to Slack** on the web, Mac or iPhone. Approve Tiny once, then turn on the channels where you want to use it. For a private channel, invite @Tiny in Slack first. For another project, choose the same workspace and turn on its channels. A project’s channels belong to everyone in it, and its admins choose them. Everyone who wants to start sessions from Slack connects once from their own tiny-harness account. They share one bot, and the approval only tells Tiny which Slack member they are. If your workspace restricts apps, an admin may need to approve Tiny. You can also invite Tiny to a channel and choose a project in Slack.

If Channels says Slack needs setup, the person running tiny-harness must [enable Tiny](#enable-tiny-once-per-deployment) first. You do not need a Slack MCP connection.

Choose **Project settings → Default model** on the web, Mac or iPhone. Tiny uses that model for new Slack conversations and asks you to reconnect if its plan ends. With **Last used**, the apps prefer the last model you chose on that device when its plan is connected. Slack has no device preference, so it uses the first model of the first connected plan in **AI Providers**. Slack starts at high effort. Existing sessions keep their own model and effort.

## Try it in a thread

1. Reply to a report with “@Tiny, can you check what changed?” Slack shows that Tiny is looking into it, then Tiny replies with the answer and a link to the session. To watch the commands, stop the work or ask a follow-up before then, find the session in its project by its Slack mark on the web, Mac or iPhone. If you stop it, Tiny posts nothing. Where Slack can’t show a status, Tiny posts a note with a **Follow along** link and replaces it with the answer.
2. Continue in tiny-harness, even while Tiny is still answering in Slack. Messages there aren’t posted to Slack. Tiny is told to keep them out of its answer to the thread, but nothing enforces that. Say “report this to Slack” to have Tiny post an update to the original thread, right away if it is still working. Use **Slack thread** to go back. The same agent sees both sides of the conversation, so start a separate session for anything it should never use in Slack.
3. Reply “@Tiny, please revert that PR.” Tiny can keep the same session in the project and do the work there, with the same history, files and connections. To read private PR descriptions, push or open a PR, connect GitHub in **Settings → Connections**. Access to clone a repository alone doesn't grant those permissions.

The session’s owner can choose **Keep session** at any time to keep an investigation. After seven days of inactivity, tiny-harness deletes an unkept session and its child threads. Reading the session doesn’t reset the timer. Mention Tiny again in the same Slack thread to continue, or to start a new session if the old one expired, was archived or was deleted.

If a channel has several projects, name one or choose from Tiny’s private menu. The choice sticks to the thread. In a DM with Tiny, you can choose any active project. Start a different thread to change projects.

## News from a workflow

A [workflow](../README.md#workflows) can post to the project’s channels as Tiny, and have Tiny start on the message right away. For example: “when a new error appears, post it in #team and investigate it in the thread”. The answer arrives in the thread, and the session works like one you start by mentioning Tiny. Tiny also says in a few words on the workflow’s card what came of it, such as “Fixed in #143”, and again when later work in the thread changes that. It belongs to the workflow’s owner and runs on their plan and connections.

Only the commands you approve on the workflow’s card can post. An agent can’t post to a channel by itself.

## Charts

Ask for a chart in a thread and Tiny’s answer shows it as a picture. **Explore this chart** opens a page where anyone can hover, zoom and hide series. Pasting that page’s address elsewhere shows the picture as a preview where the app allows it.

**Anyone with a chart’s link can see it and its data, without signing in.** Slack needs that to load the picture. The address holds a signature that can’t be guessed, there is no list of charts, and search engines are told not to index it. Only charts in Tiny’s answers in Slack get a link. Other pictures and files stay in the session.

A session that posted a chart is kept, so the chart keeps working. Delete the session to end its links. Slack and browsers can hold a copy of a picture for longer.

An [artifact](artifacts.md) doesn't show in Slack. Tiny gives its link, which opens for people who can open the artifact in tiny-harness. Turn on its public link to show it to anyone else.

## Who can use it

**A thread is one session.** It belongs to whoever started it and runs on their plan and connections. Everyone in the project can open it in tiny-harness, unless its owner stops sharing it. When anyone else mentions @Tiny in the thread, their message goes to that same session.

**People who connected Slack and are in the project** can start a thread’s session. If the session expired, was archived or was deleted, the next of them to mention @Tiny in the thread starts a new one and owns it. [Invite coworkers](../README.md#share-a-project-with-your-team) under **People** on the project.

**Everyone else in the channel** can’t start or restart a session. In a thread that has one, they can mention @Tiny to ask questions or request changes. Their requests use the owner’s plan and connections, including write permissions. A reply without a mention doesn’t start work.

**DMs stay private** to the person who writes to Tiny.

Everyone who can see the thread can read Tiny’s answers, including information from private repositories and connected services. Tiny can also read the sessions shared in the same project, but not anyone’s private ones. It is told to share only what the request needs, but nothing enforces that. Only connect channels where that is appropriate. Opening a session link requires a tiny-harness sign-in and a place in the project.

Tiny reads the thread when asked, including other people's messages. It sends thread context to the selected model, including the linked session's model when you continue work there. It doesn't listen to ordinary channel conversations. If you point at something outside the thread, such as the message above, Tiny reads that channel itself, without anyone's own Slack connection. It can do that only while answering in Slack, and only in the channel of the thread. People in the project can see what it read in the session, including from a private channel. Describe screenshots in words because Tiny doesn't download Slack attachments. Very long threads may be incomplete, and Slack can delay access to history for apps installed outside their home organization.

Turn off a channel to unlink just that project. **Forget workspace** removes your connection, including DMs, and the channels of projects only you are in. Shared projects keep their channels, and the bot token is deleted with the last person’s connection. Neither action deletes sessions, stops work already started, or removes Slack messages. To remove the app itself, uninstall Tiny in Slack.

## Enable Tiny once per deployment

1. Deploy the Worker with Channels support and sign in to Wrangler for that deployment. From the repository root, run `npm run slack` with Node 24 or newer. Enter your public tiny-harness HTTPS address.
2. Open the generated link, pick a Slack workspace and create the preconfigured Tiny app. This is a separate bot from the optional `npm run oauth-app slack` connection, which lets a session use Slack as you.
3. Under **Basic Information → App Credentials**, copy the client ID, client secret and signing secret into the terminal prompts. The script sends them to Wrangler on standard input. Never send them in chat. Updating Worker secrets publishes a Worker version.
4. In **Event Subscriptions**, check that the request URL is verified. Retry after saving the secrets if Slack checked too early. Events and interactivity both use `/slack/events`. The OAuth redirect is `/api/slack/callback`.
5. To install this same bot outside its home workspace, enable distribution in Slack under **Manage Distribution**. Your workspace may require admin approval. Now use **Add to Slack** in Channels.

For a smoke test, invite Tiny to a test channel and ask a question about a recent change. Check that Slack shows Tiny’s status until the answer arrives, including for work longer than two minutes, and that the answer’s link opens a session with a Slack mark in the project. Stop another request in the app and check that the status goes away without a message. Ask a private follow-up in the app, then ask Tiny to report back. Only the requested update should appear in Slack. Have another member mention @Tiny in the thread to request a small edit without publishing. Check that the same session appears in the project and that their mention in a new thread gets no reply. Then invite them to the project under **People** and have them connect Slack from their own tiny-harness account. A new mention in the same thread should continue the same session. A mention in a new thread should start a session that they own and that you can open in the project.
