# Connect Tiny to Slack

Open **Projects → your project → Channels → Add to Slack** on the web, Mac or iPhone. Approve Tiny once, then turn on the channels where you want to use it. For a private channel, invite @Tiny in Slack first. For another project, choose the same workspace and turn on its channels. You can also invite Tiny to a channel and choose a project in Slack.

If Channels says Slack needs setup, the person running tiny-harness must [enable Tiny](#enable-tiny-once-per-deployment) first. You do not need a Slack MCP connection.

Choose **Project settings → Default model** on the web, Mac or iPhone. Tiny uses that model for Slack conversations and new sessions. With **Last used**, new sessions use the last model you chose on that device and Slack uses Opus. Slack starts at high effort. Existing sessions keep their own model and effort.

## Try it in a thread

1. Reply to a report with “@Tiny, can you check what changed?” Tiny can inspect the project's branch and use its connections to check pull requests, GitHub Actions runs and other sources. Questions stay in Slack without adding a session to your list.
2. Reply “@Tiny, please revert that PR.” Tiny starts a project session, links it in the thread and posts the result. To read private PR descriptions, push or open a PR, connect GitHub in the project's **Connections**. Access to clone a repository alone doesn't grant those permissions.
3. Mention Tiny in the same thread for follow-ups. Ask for a separate session to start fresh. You can also open the session in any client. Replies to messages you send in the app aren’t automatically posted to Slack.

If a channel has several projects, name one or choose from Tiny’s private menu. The choice sticks to the thread. In a DM with Tiny, you can choose any active project. Start a different thread to change projects.

## Who can use it

Each workspace is linked to one tiny-harness account and the Slack member who authorized it. Only that member can ask Tiny to act. Questions and new work sessions use the same project connections, including any write permissions. **Everyone who can see the thread can read Tiny’s answers**, including information from private repositories and connected services. Only connect channels where that is appropriate. Opening a session link still requires the owner’s tiny-harness sign-in.

Tiny reads the thread when asked, including other people's messages. It sends thread context to the selected model, including the linked session's model when you continue work there. It doesn't listen to ordinary channel conversations. Describe screenshots in words because Tiny doesn't download Slack attachments. Very long threads may be incomplete, and Slack can delay access to history for apps installed outside their home organization.

Turn off a channel to unlink just that project. **Forget workspace** removes the bot connection for all your projects, including DMs. Neither action deletes sessions, stops work already started, or removes Slack messages. To remove the app itself, uninstall Tiny in Slack.

## Enable Tiny once per deployment

1. Deploy the Worker with Channels support and sign in to Wrangler for that deployment. From the repository root, run `npm run slack` with Node 24 or newer. Enter your public tiny-harness HTTPS address.
2. Open the generated link, pick a Slack workspace and create the preconfigured Tiny app. This is a separate bot from the optional `npm run oauth-app slack` integration, which lets a session use Slack as you.
3. Under **Basic Information → App Credentials**, copy the client ID, client secret and signing secret into the terminal prompts. The script sends them to Wrangler on standard input. Never send them in chat. Updating Worker secrets publishes a Worker version.
4. In **Event Subscriptions**, check that the request URL is verified. Retry after saving the secrets if Slack checked too early. Events and interactivity both use `/slack/events`. The OAuth redirect is `/api/slack/callback`.
5. To install this same bot outside its home workspace, enable distribution in Slack under **Manage Distribution**. Your workspace may require admin approval. Now use **Add to Slack** in Channels.

For a smoke test, invite Tiny to a test channel, ask a question about a recent change, then request a small edit without publishing. Expect a single linked session only after the edit request. Confirm another member's mention cannot start work.
