# Data and privacy

[简体中文](./privacy.md) | [繁體中文（台灣）](./privacy_zh-TW.md) | English | [日本語](./privacy_ja.md) | [한국어](./privacy_ko.md) | [Русский](./privacy_ru.md) | [Español](./privacy_es.md) | [Português (Brasil)](./privacy_pt.md) | [Türkçe](./privacy_tr.md)

**In one sentence:** conversations, memory, files and keys are stored on your device; whatever you send to a model goes to the model provider you chose, directly with your own official API key and otherwise through Modelflare. We do not claim your data is beyond all risk — anything sent to a model leaves your device.

This document explains what AnyModelBot stores where, what leaves your device, and how to delete it. Questions: [support@anymodel.bot](mailto:support@anymodel.bot).

## Data directory

| How you run it | Data directory |
| :--- | :--- |
| Desktop · Windows | `%APPDATA%\anymodel bot\data` |
| Desktop · macOS | `~/Library/Application Support/anymodel bot/data` |
| Desktop · Linux | `~/.config/anymodel bot/data` |
| Command line `npm start` | `./data` (change with `AMB_DATA_DIR`) |
| Docker | `/data` in the container (mounted as the `amb-data` volume in the README example) |

## Data inventory

| Data | Where it lives (inside the data directory) | Does it leave the device? | Where it goes |
| :--- | :--- | :--- | :--- |
| Conversations and sessions | `anymodel.db` (SQLite) | The part a reply needs | Sent as model context through Modelflare to the provider you chose |
| Imported skills | `skills/<bot ID>/`; enabled copies in `dsh/<bot ID>/skills/` | Names, descriptions and content loaded during use do | Context for the selected model; import uploads only to your AnyModelBot instance and does not contact GitHub |
| Chat search index | `message_search` and its full-text index in `anymodel.db` | No | Searches saved messages inside the instance without model calls |
| Memory | `memory/` (Markdown: `bots/`, `groups/`; About me: `about-me.json`, with 30 days of change history; `team/` is the team memory from before the upgrade, moved into About me and no longer read) | When it is used | Included as context in model requests; anything that looks like a secret is filtered before it is written, ID and bank card numbers are never saved, and addresses, phone numbers and emails go into About me only after you confirm |
| Bot workspace files | `workspaces/<bot>/` (including received files in `inbox/` and generated images and video in `media/`) | When a bot reads them and sends them to a model | Same as above |
| Message attachments | `attachments/` (copies of images you paste and of images and text files you drag into a chat, stored under random names; images are kept without EXIF and other metadata). Unsent copies are kept for up to 24 hours and sent ones for 30 days, then deleted | When you send the message | The images and the full text of the files go with that message in the model request to the provider you chose; deleting the local copy does not recall what was already sent |
| Modelflare sign-in credential | `modelflare-account.json` (mode 600) | Only to modelflare.dev when refreshing tokens | Modelflare |
| API key | The gateway's isolated config in `magpie/config/` | As authentication on every model request to Modelflare | Modelflare |
| Official API key (if you add one) | The gateway's isolated config in `magpie/config/` | As authentication on every model request to that provider | That model provider |
| WeChat sign-in state and sync cursor | Inside the data directory (`weixin/` and others) | When talking to the WeChat iLink API | Tencent WeChat |
| App ID / Secret of Feishu chat accounts | `anymodel.db` | When opening the long connection to the Feishu Open Platform | Feishu |
| Telegram, Slack and Discord tokens | `anymodel.db` | When talking to that platform | The platform you connected |
| WhatsApp login state (the linked device's keys) | `whatsapp/<account>/` | When talking to WhatsApp | WhatsApp (Meta) |
| Allowlist and access requests | `anymodel.db`: who may use which channel account, and the first message a stranger sent (truncated, so you can tell who it is) | No | — |
| Replies waiting to be sent | `anymodel.db` outbox: unsent message content and the reason, including WeChat messages held until the person writes again (kept up to 7 days; sent ones are deleted after 7 days, undeliverable ones after 30) | When they are sent | WeChat / Feishu |
| Background tasks and rules | `anymodel.db` (tasks, rules and run logs, kept 30 days); task folders in `workspaces/<bot>/tasks/`, deleted after 30 days unused (you are told first in Needs you); their session files in `dsh/<bot>/sessions/`, deleted with the task | While they run | As for chats: context in model requests, sent through Modelflare to the provider you chose |
| Settings | `config.json` | No | — |
| Anonymous usage statistics (when on) | `usage_counters` and `usage_days` in `anymodel.db`; the install ID is a setting in `anymodel.db` | Yes, one report a day with counts and state only | modelflare.dev, see Telemetry below |
| Logs | `logs/app.log` (rotated by size) | Not by default; "Copy diagnostics" is something you copy by hand, with keys replaced by `***`. If you tick "Include runtime status and recent logs" under Report a problem in Requests & Feedback and send, the last 120 lines (keys replaced) go with that submission | Your private Modelflare ticket (only when you send) |
| Credentials for connected apps (only if you connect them): sign-in tokens, pasted tokens and keys, dedicated URLs, and the headers / query parameters / environment variables of custom MCP connectors | `app-secrets.json` (permission 600, outside the database); masked in logs, diagnostics and the interface | Sent to that service as authentication each time a bot reads or writes; environment variables of a local command only go to the local program you added | The apps you connect (Feishu, Tencent Docs, DingTalk, Amap, Yuque, Notion, GitHub, Linear, Atlassian, Canva), or the custom MCP servers you add |
| Names, addresses, status and tool lists of connections | `anymodel.db` (dedicated URLs and addresses that contain a key are stored masked) | No | — |
| Content a bot reads from connected apps (docs, messages, issues…) | Not stored separately; once in a chat it's stored with that chat | Yes | Sent as context in model requests, through Modelflare to the provider you chose |
| Screenshots (computer use) | Not kept long-term | Yes | Sent as part of the model request through Modelflare to a vision-capable model; never forwarded to WeChat or Feishu chats unless you ask for them as files |

## Local console access control

- The console listens on `127.0.0.1:3600` by default and cannot be reached from your network or the internet.
- The desktop app generates a random access token on every launch, so other local programs cannot call the management API directly.
- The console API always requires an access token, on the loopback address too. The desktop app keeps its token in memory only; the command-line version and Docker generate one when none is configured and keep it in `ui-token` in the data directory (Docker: `docker exec amb cat /data/ui-token`). Started from a terminal, the command-line version prints a link with the token once.
- Do not expose port 3600 directly to the internet. For remote access, put it behind a VPN or an authenticating reverse proxy you control.

## Signing in to Modelflare

- Sign-in uses the OIDC authorization code flow with PKCE (RFC 7636), as a native app per RFC 8252: AnyModelBot is a public client with no client secret, and the authorization result is delivered to a temporary loopback port.
- You sign in on modelflare.dev; AnyModelBot never sees your Modelflare password.
- Revoke this device at any time under "Authorized apps" on your Modelflare profile page. "Sign out" in the app also revokes the authorization and deletes the keys issued for this device and its bots.

## Model requests and Modelflare

- Model requests go from the bundled magpie gateway to Modelflare, which forwards them to the provider you chose.
- A request contains what the model needs to answer: the prompt, conversation context, memory in use, file contents, tool results and, with computer use, screenshots.
- Requests carry an `X-Modelflare-Skill: anymodel-bot/<version>` header so Modelflare can identify the source; Modelflare links opened from the app carry `utm_source=anymodelbot`. When the app opens the top-up page, the URL carries the account identifier from the sign-in ID token after `#` (`#amb_account=…`, not a secret) so the Modelflare page can check that the browser is signed in to the same account; what follows `#` is not sent to servers, CDNs or analytics scripts. The "Key configuration changed" notice compares an HMAC of the key computed locally with a random salt; the key and its digest are neither stored for this nor uploaded.
- When you top up or subscribe in the app, the app sends Modelflare only the amount, payment method, coupon code and plan ID, and gets back the order number, the payment page address and the order status. Card numbers and other payment details are entered on the payment provider's page; neither the app nor Modelflare sees your full card number. WeChat Pay QR codes are drawn on this computer.
- Modelflare keeps request logs; see the [Modelflare Trust Center](https://modelflare.dev/trust?utm_source=anymodelbot&utm_campaign=amb_readme) for what is kept and for how long. How each model provider handles data is governed by its own terms.
- Castaly (the image and video bot in the catalog): when it generates, the prompt, the settings and the reference media you had it use are sent with your signed-in Modelflare account to Castaly (Modelflare's image and video creation service, castaly.ai). The results appear in your creation history on castaly.ai and are charged to the balance Castaly can use. When you have it look at or bring in works and assets from Castaly, it reads your creation history and asset library there, and the files it brings in are stored on this device. When it upscales a video or adds frames to it, that video is uploaded to Castaly as a temporary asset for that one task. Only when you ask for it and confirm in the app's dialog does it submit a work to the Castaly community (after review anyone can see it; the prompt, settings and reference media become public too only if you confirmed that in the dialog), withdraw a submission, or delete tasks from your creation history on Castaly. The app asks you every time for these. How your workbench is arranged, your recipes, your quick actions and your defaults are stored only on this device. It asks you first the first time it generates and the first time it reads your creation history. Without an account sign-in these features are unavailable.

## Using your own official API keys

- After you enter an official key from OpenAI, Anthropic or another provider on the welcome screen or in Settings → Models, the built-in gateway sends that provider's model requests straight to them. They don't pass through Modelflare and don't carry the `X-Modelflare-Skill` header. That provider's own terms govern how the content is kept.
- Provider addresses are fixed in the app and can't be changed from the interface or its API, so your key isn't sent anywhere else. Keys live only in the gateway's isolated config (mode 600), never in logs or command-line arguments, and the interface shows only the last 4 characters.
- With only official keys and no sign-in, the app doesn't read Modelflare's account data or price catalog. When you enter a key, the app uses it to read that provider's model list once to check it, then hourly to keep the list current.
- The built-in gateway reads the public model catalog from `models.dev` (context lengths, reference prices). This request only downloads, and carries no keys or conversation content.
- Image and video generation is only available through Modelflare.

## Telemetry

### Anonymous usage statistics

By default AnyModelBot sends anonymous usage statistics, so we can see which features work well and which often fail. You can turn this off at any time.

- **What is sent**: one report a day, with two kinds of data.
  - Counts: how many times something happened that day, for example `turn.weixin.done` (a message answered in WeChat), `tool.bash.err` (the agent failed to run a command), `turn_fail.balance` (a reply failed for lack of balance), `ui_settings.privacy` (Settings › Privacy & security was opened).
  - State: what this install looks like now, for example how many bots there are, which messaging apps and apps are connected, which family the default model belongs to (such as `claude` or `gpt`), and which getting-started steps are done.
  - Also included: a randomly generated install ID, the app version, how it runs (desktop / Docker / command line), the operating system and CPU architecture, the interface language, the day the ID was created and whether it was a new install or an upgrade.
- **What is not sent**: chat and message content, prompts, files and file names, memory, bot and group names, keys, your Modelflare account and email, machine names and network addresses, error text (only a category such as `balance` or `network`), full model names, and the names, addresses and tool names of MCP servers you added yourself (recorded only as `custom` and `other`).
- **The list**: every key and value that can be sent is fixed in [`src/telemetry/schema.ts`](../src/telemetry/schema.ts), which also explains each item; a value that is not on the list is recorded as `other` or dropped. The server accepts only this shape: keys and values may contain only letters, digits, `.`, `-` and `_`, so they cannot hold a sentence, a path or an email address.
- **Install ID**: a random UUID stored in the data directory, not linked to your Modelflare account or to this machine. It is deleted when you turn statistics off; turning them on again creates a new one.
- **Where it goes**: `https://modelflare.dev/api/anymodelbot/usage`, received and stored by Modelflare's own service, with no third-party analytics service; the statistics records do not store IP addresses. When a day's numbers change, that day is sent again and replaces the earlier report.
- **When sending starts**: after the interface has shown this notice once: at the bottom of the sign-in page for new users, at the top of the main window after an upgrade for existing users. Until then, counts are only recorded on this device. When running from a source checkout, counts are recorded locally and never sent.
- **See it**: Settings › Privacy & security › Anonymous usage statistics › See what is sent shows today's report as the exact JSON that will be sent.
- **Turn it off**: use the switch on the same row, or set the environment variable `AMB_TELEMETRY=0` or `DO_NOT_TRACK=1` (recommended for the command line and Docker), which also locks the switch off. Once off, nothing is recorded or sent, and the counts and install ID on this device are deleted.
- **On this device**: counts are kept in the `usage_counters` and `usage_days` tables of `anymodel.db`; unsent days are kept for at most 7 days.
- **Deleting statistics already sent**: the records are not linked to an account, so we cannot look them up by person. To have them deleted, copy `install_id` from See what is sent before turning statistics off, and email it to [support@anymodel.bot](mailto:support@anymodel.bot).

### Third-party components

- Telemetry in the bundled computer-use driver (Cua Driver) is switched off with `CUA_TELEMETRY_ENABLED=0` and `CUA_DRIVER_RS_TELEMETRY_ENABLED=0`.
- The bundled magpie gateway runs with auto-update and account discovery off, and does not read credentials of other AI tools on your computer.
- Bundled third-party components behave as their own documentation describes; we make no guarantees for them here.

## Other network requests the app makes

Besides model requests, the app goes online to:

- Read Modelflare's model catalog, your balance, usage and notifications (your account data, from modelflare.dev).
- When you send from Requests & Feedback (Use cases & ideas, Report a problem, or Business & partnerships): what you wrote, any context or business details you added, the role you chose, where you opened it from, the version and system details, and the error and logs you chose to include (keys replaced by `***`) go to modelflare.dev as a private ticket on your Modelflare account. Replies are emailed to you and appear on Modelflare's tickets page. You can review exactly what will be sent first; conversations and screenshots are never attached. Contact details are not sent by default: only if you open "Open to a follow-up?", tick "I agree to be contacted about this feedback only" and pick your account email or enter an email or WeChat ID, and only for following up on that feedback. Closing the window, signing in or switching accounts asks you again. Drafts stay in the app's data folder on this device (per account, readable only by you, not by bots, cleared after 7 idle days) and are never synced. Without a Modelflare sign-in, or with an external gateway, you can't create in-app tickets; you can send it yourself by email or on GitHub (public) instead, and that copy leaves out contact details and business details. "Contact Modelflare" opens the business contact page without anything you typed.
- Anonymous usage statistics (when on, after the notice has been shown): one report of counts a day to modelflare.dev, see Telemetry above.
- Read a model's request format from docs.modelflare.dev when generating images or video.
- WeChat channel: talk to `ilinkai.weixin.qq.com` and download images and files you send from the WeChat CDN.
- Feishu channel: keep a long connection to the Feishu Open Platform.
- Telegram, Slack and Discord channels: once connected, talk to `api.telegram.org`, `slack.com`, `discord.com` and their file hosts to send and receive messages and the files you send.
- WhatsApp channel: once connected, stay connected to WhatsApp's servers (`web.whatsapp.com`, `*.whatsapp.net`) as a linked device on your account, to send and receive messages and files.
- Voice message transcription: a voice message you send a bot on WhatsApp, Telegram, Discord or Slack is downloaded to this device, and the audio is sent to a transcription service to be turned into text. With Modelflare connected it goes to Modelflare (with this bot's key); without Modelflare but with an official OpenAI key it goes to OpenAI; a deployment that points at its own OpenAI-compatible endpoint sends it there. The audio isn't kept on this device; the transcript is saved as the message text. WeChat transcribes its own voice messages.
- On Windows, with agent mode on and no working PowerShell 7 on the system, download PowerShell 7 from Microsoft's official release location (turn this off with `AMB_PWSH_AUTO_INSTALL=0`; see the [development guide](./development_en.md)).
- Installed desktop apps check GitHub for updates after startup and every 6 hours, and download update files in the background by default. You can turn automatic downloads off in Settings → General. Requests contain no account credentials or chat content. Installation requires you to click Restart and update, with no tasks running.
- When you open What's new for a version you haven't installed yet, the app reads that version's changelog from GitHub (`raw.githubusercontent.com`). It only does so when you open it, with no account credentials or chat content. The changelog for installed versions ships with the app and needs no network.
- Only when you explicitly set `AMB_CATALOG_URL` to use a remote bot catalog does the app fetch its list and download packages on demand, verifying signatures and hashes without uploading your data. By default, the official bot catalog, UIs, sample data and skills ship with the app; opening and installing them makes no such network requests.

## Computer use and screenshots

- Reading the screen takes screenshots, which are sent as part of the model request to a vision-capable model.
- By default, computer-use actions run automatically. In Bot settings → Computer use you can switch to "ask me before actions that change the screen"; reading the screen stays automatic.
- Bots with the read-only preset only get read tools.

## Channels

- Messages you exchange with a bot on WeChat, Feishu, Telegram, Slack, Discord or WhatsApp pass through those platforms' servers and are subject to their privacy policies.
- WhatsApp links this computer to your account as a device (through the open-source library Baileys; it isn't an official bot API), so every message your account receives reaches this app. By default it only handles what you write in your "Message yourself" chat and drops messages from every other chat: they aren't saved, sent to a model or answered. Only after you turn on "Other people can ask to use it" are other people's messages handled as access requests. When you link, WhatsApp syncs part of your recent chat history to the new device; this app uses it only to recognise contacts' addresses, doesn't save the chat content and doesn't send it to a model.
- By default only the owner and people you allow can talk to a bot; messages from anyone else are not given to a model, only recorded as access requests (see the [developer guide](./development_en.md#who-can-use-a-bot)).

## Deleting your data

1. Quit AnyModelBot (tray menu → Quit).
2. Delete the data directory from the table above. Docker: `docker rm -f amb && docker volume rm amb-data`.
3. Revoke AnyModelBot under "Authorized apps" on your Modelflare profile page.
4. If needed, disable the apps you created on the Feishu Open Platform (including any created by scanning), unbind the bot in WeChat, delete the bots you created on Telegram (@BotFather), Slack and Discord, and in each app's own settings (Notion, Feishu, GitHub and so on) revoke AnyModelBot's authorization and delete any tokens and keys you created. Disconnecting WhatsApp in the app also logs this linked device out and deletes its login state; you can also remove it under Linked devices in WhatsApp on your phone (it shows as Chrome).
5. To delete anonymous usage statistics already sent, see Telemetry above.
