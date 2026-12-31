# Channels

WorkBot answers on the web, by SMS and WhatsApp through Twilio, and in Slack. Every
channel goes through one turn (`receive` in `src/lib/channels.ts`): the person behind a
sender is the WorkBot account it linked with `link <code>`, else a person of its own
with the tools for customers. This page says how to connect Slack.

## Slack

The bot is served through the Chat SDK (`src/lib/bot.ts`) at `/api/webhooks/slack`. It
keeps its state (the threads it follows, locks, queued messages) in WorkBot's own
database, in `chat_state` (`src/lib/chat-state.ts`), so a tenant's bot state sits under
the same row-level security as the rest of its data.

- **A mention starts a thread.** Mention the bot in a channel it was invited to, and it
  answers in a thread under the message. It follows that thread: every later message in
  it is answered there, without another mention.
- **The thread is the conversation.** Each thread is a conversation of its own, for each
  person in it, kept 90 days after its last message and erased by "Forget all".
- **The account sets the role.** A Slack user who sent `link <code>` (made on their
  settings page) gets the tools of their WorkBot role and their memory; anyone else gets
  the tools for customers.
- **Tools show.** A reply that used tools comes as a card that names them.
- **A limit.** Each Slack user gets at most 30 answers an hour, counted as each message
  is taken, so a reply that then fails still counts. Past it the bot says to try later,
  calls no model and doesn't follow the thread. Another bot or app is never answered.

### Set up the app

1. At [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App**, then
   **From a manifest**, pick the workspace, and paste the manifest below, with
   `https://workbot.example.com` replaced by the deployment's address (`APP_URL`).
2. Install the app to the workspace.
3. Set two environment variables on the deployment, then redeploy:
   - `SLACK_BOT_TOKEN`: **OAuth & Permissions**, the Bot User OAuth Token (`xoxb-…`).
   - `SLACK_SIGNING_SECRET`: **Basic Information**, App Credentials, the Signing Secret.
4. Under **Event Subscriptions**, Slack checks the request URL: the route answers its
   challenge once both variables are set. Without them it answers 503.
5. Invite the bot to a channel (`/invite @<name>`) and mention it.

```yaml
display_information:
  name: WorkBot
  description: Answers questions from the company's documents and tools.
features:
  bot_user:
    display_name: WorkBot
    always_online: true
oauth_config:
  scopes:
    bot:
      - app_mentions:read
      - channels:history
      - groups:history
      - chat:write
      - users:read
settings:
  event_subscriptions:
    request_url: https://workbot.example.com/api/webhooks/slack
    bot_events:
      - app_mention
      - message.channels
      - message.groups
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false
```

The scopes are the fewest the bot needs:

- `app_mentions:read` and the `app_mention` event, for a mention;
- `channels:history` and `groups:history`, with their `message.*` events, for the later
  messages of a thread it follows, in public and private channels;
- `chat:write`, to answer;
- `users:read`, for the author's name.

Each signed request is checked before anything is read: an unsigned, altered or
more-than-5-minutes-old one gets 401 (`docs/security.md`).

## GitHub, through the Chat SDK: not built

The Chat SDK also has a GitHub adapter, and GitHub issues are WorkBot's tickets. It
isn't used. With a personal token, the bot and the person who comments are the same
GitHub account, so the adapter takes a person's comment for one of its own and ignores
it. A GitHub App would give the bot an identity of its own; that is the way to build it.
