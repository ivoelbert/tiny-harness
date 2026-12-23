# Connect Tiny to Slack

Open **Projects → your project → Channels → Add to Slack** on the web, Mac or iPhone. Approve Tiny once, then turn on the channels where you want to use it. For a private channel, invite @Tiny in Slack first. For another project, choose the same workspace and turn on its channels. You can also invite Tiny to a channel and choose a project in Slack.

If Channels says Slack needs setup, the person running tiny-harness must [enable Tiny](#enable-tiny-once-per-deployment) first. You do not need a Slack MCP connection.

Choose **Project settings → Default model** on the web, Mac or iPhone. Tiny uses that model for new Slack conversations and asks you to reconnect if its plan ends. With **Last used**, the apps prefer the last model you chose on that device when its plan is connected. Slack has no device preference, so it uses the first model of the first connected plan in **AI Providers**. Slack starts at high effort. Existing sessions keep their own model and effort.

## Try it in a thread

1. Reply to a report with “@Tiny, can you check what changed?” Tiny replies in the thread with a **Follow along** link, then replaces that note with the answer. Open the link, or find the session in its project by its Slack mark on the web, Mac or iPhone, to watch the commands, stop the work or ask a follow-up.
2. Continue in tiny-harness. The app doesn’t forward those turns to Slack. Say “report this to Slack” to have Tiny post an update to the original thread. Use **Slack thread** to go back. The same agent sees both sides of the conversation, so start a separate session for anything it should never use in Slack.
3. Reply “@Tiny, please revert that PR.” Tiny can keep the same session in the project and do the work there, with the same history, files and connections. To read private PR descriptions, push or open a PR, connect GitHub in the project's **Connections**. Access to clone a repository alone doesn't grant those permissions.

Choose **Keep session** at any time to keep an investigation yourself. After seven days of inactivity, tiny-harness deletes an unkept session and its child threads. Reading the session doesn’t reset the timer. Mention Tiny again in the same Slack thread to continue, or to start a new session if the old one expired, was archived or was deleted.

If a channel has several projects, name one or choose from Tiny’s private menu. The choice sticks to the thread. In a DM with Tiny, you can choose any active project. Start a different thread to change projects.

## Who can use it

Only the member who connected Slack can start or restart a session. Once it’s linked, **anyone who replies in that thread and mentions @Tiny can ask questions or request changes**. Their requests use the owner’s plan and the same project connections, including write permissions. A reply without a mention doesn’t start work.

Everyone who can see the thread can read Tiny’s answers, including information from private repositories and connected services. Tiny can also read the owner’s other tiny-harness sessions, in every project, so anyone who can ask it questions can ask about those. It is told to share only what the request needs, but nothing enforces that. Only connect channels where that is appropriate. Opening a session link still requires the owner’s tiny-harness sign-in.

Tiny reads the thread when asked, including other people's messages. It sends thread context to the selected model, including the linked session's model when you continue work there. It doesn't listen to ordinary channel conversations. Describe screenshots in words because Tiny doesn't download Slack attachments. Very long threads may be incomplete, and Slack can delay access to history for apps installed outside their home organization.

Turn off a channel to unlink just that project. **Forget workspace** removes the bot connection for all your projects, including DMs. Neither action deletes sessions, stops work already started, or removes Slack messages. To remove the app itself, uninstall Tiny in Slack.

## Enable Tiny once per deployment

1. Deploy the Worker with Channels support and sign in to Wrangler for that deployment. From the repository root, run `npm run slack` with Node 24 or newer. Enter your public tiny-harness HTTPS address.
2. Open the generated link, pick a Slack workspace and create the preconfigured Tiny app. This bot is independent of any MCP server you configure.
3. Under **Basic Information → App Credentials**, copy the client ID, client secret and signing secret into the terminal prompts. The script sends them to Wrangler on standard input. Never send them in chat. Updating Worker secrets publishes a Worker version.
4. In **Event Subscriptions**, check that the request URL is verified. Retry after saving the secrets if Slack checked too early. Events and interactivity both use `/slack/events`. The OAuth redirect is `/api/slack/callback`.
5. To install this same bot outside its home workspace, enable distribution in Slack under **Manage Distribution**. Your workspace may require admin approval. Now use **Add to Slack** in Channels.

For a smoke test, invite Tiny to a test channel and ask a question about a recent change. Check that the link opens a session with a Slack mark in the project. Ask a private follow-up in the app, then ask Tiny to report back. Only the requested update should appear in Slack. Have another member mention @Tiny in the thread to request a small edit without publishing. Check that the same session appears in the project and that their mention in a new thread gets no reply.
