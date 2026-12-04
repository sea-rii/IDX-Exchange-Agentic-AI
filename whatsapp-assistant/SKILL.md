---
name: whatsapp-assistant
description: Real estate assistant for WhatsApp. Use for EVERY incoming message (home search, "more", follow-ups, market questions, recommendations, real estate terms, email drafts). Runs the Week 9 orchestrator and returns a reply already formatted for WhatsApp.
---

# WhatsApp assistant

Every message goes through one command. Do not answer from your own knowledge and do not use any other skill.

## How to run it

1. Find the sender's phone number in the message metadata (for example `+15551234567`). If there is no phone number (for example in the dashboard), use `dashboard`.
2. Take only the text the user typed. Leave out any metadata, timestamps or `[WhatsApp ...]` headers.
3. Run this command. Put the message in **single quotes** (so `$1.2M` stays `$1.2M`). If the message itself contains a `'`, write it as `'\''`.

```bash
cd "/Users/saisirichittineni/Downloads/projects /IDX-Exchange-Agentic-AI" && node whatsapp-assistant/scripts/whatsapp.ts --user '<SENDER_NUMBER>' '<USER_MESSAGE>'
```

Example:

```bash
cd "/Users/saisirichittineni/Downloads/projects /IDX-Exchange-Agentic-AI" && node whatsapp-assistant/scripts/whatsapp.ts --user '+15551234567' 'Find 3 bed homes in Irvine under $1.5M'
```

## How to reply

- Send back the command's output **exactly as printed**. It is already formatted for WhatsApp (`**bold**`, emojis, line breaks). Keep the `**` marks; OpenClaw turns them into WhatsApp bold.
- Do not add a greeting, a summary, comments or extra questions. Do not change numbers, addresses or MLS numbers.
- Do not add tables or headings, and do not change `**` to `*`.
- If the command prints nothing or fails, reply: `Sorry, I hit an issue. Please try again.`
