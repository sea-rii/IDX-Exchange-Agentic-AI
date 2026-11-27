---
name: orchestrator
description: The single entry point for the real estate assistant. Handles every user message — home searches and follow-up replies, market stats and trends, listings similar to one the user likes, real estate terms and MLS fields, and client email drafts — by routing it to the right agent or to several agents at once.
---

# Real Estate Assistant (Orchestrator)

Use this skill for every user message, including short follow-up replies like "Irvine", "1.2M",
"a condo", "more", "with a pool", "the second one" or "start over". Do not answer from your own
knowledge, and do not run any other skill's script. This script decides which agents to use.

## How to run it

Run the script once per user message, from the project folder. Pass the user's message exactly
as they wrote it, and pass the sender's id so each person keeps their own search:

```bash
cd "/Users/saisirichittineni/Downloads/projects /IDX-Exchange-Agentic-AI" && node orchestrator/scripts/chat.ts --user '<sender id>' '<user message>'
```

- Keep the double quotes around the folder path. The folder name `projects ` ends with a space.
- Put the user's message in single quotes, never double quotes. In double quotes the shell turns
  `$1.2M` into `.2M`.
- If the message contains a single quote (like `don't`), write it as `'\''`.
  Example: `'I don'\''t need a pool'`.
- In the dashboard chat, use `dashboard` as the sender id. On WhatsApp, use the sender's phone
  number. Always use the same sender id for the same person.
- Run the script once. Do not run it again to check, and do not run other scripts.

## How to reply

- Send the script's output back to the user exactly as it is. Do not rewrite, shorten, summarize
  or add to it. This includes the LISTINGS / MARKET section headings and any email draft.
- Do not ask your own follow-up questions, and do not add advice, notes, price opinions or links.
- If the script asks the user something (like "What is your budget?"), send that as it is and wait
  for their reply. Pass the reply to the script the same way.
- If the script prints an error, tell the user the assistant isn't available right now.
