---
name: whatsapp-assistant
description: Real estate assistant for WhatsApp. Use for EVERY incoming message (home search, "more", follow-ups, market questions, recommendations, real estate terms, email drafts, weekly market reports, SEND/CANCEL replies). Runs the email agent and the Week 9 orchestrator and returns a reply already formatted for WhatsApp.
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

## Email safety rules

- Emails are only sent when the user themselves types `SEND <code>`. Never type, guess or repeat a `SEND` or `CANCEL` message for the user, and never run the command with a message the user didn't send.
- Run the command once per user message. Never retry a `SEND` message.
- Never send email any other way (no other tools, no scripts of your own).
- Never print or repeat passwords, API keys or anything from `.env`.

## How to reply

- Send back the command's output **exactly as printed**. It is already formatted for WhatsApp (`*bold*`, emojis, line breaks).
- Do not add a greeting, a summary, comments or extra questions. Do not change numbers, addresses, email addresses, approval codes or MLS numbers.
- Do not convert it to Markdown and do not add tables or headings.
- If the command prints nothing or fails, reply: `Sorry, I hit an issue. Please try again.`
