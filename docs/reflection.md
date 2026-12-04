# Written Reflection

> Draft. Edit anything that doesn't sound like me before submitting.

## What I built

I built a multi-agent real estate assistant over two MLS tables, `rets_property` for active listings and `california_sold` for sold homes. You can talk to it on WhatsApp or in a small web chat. It can search homes in plain English, remember the search across messages, show market trends, find similar listings and check their prices against comps, answer questions about real estate terms and MLS fields, and draft emails that only go out after I approve them.

## What worked

- **Building one piece per week.** Each week reused the earlier ones. The orchestrator in Week 9 was mostly wiring because the agents already existed as separate skills.
- **Rules before the model.** Most messages are routed with simple rules, and the model is only asked when nothing matches. This made routing fast, predictable and almost free.
- **Tests with fake data.** Most tests run without MySQL or OpenAI, so I could check changes quickly and for free.
- **The approval gate.** Every email starts as a draft with a short code. Nothing is sent until I reply SEND with that code from the same chat.

## What was hard

- **API cost.** My first $5 of OpenAI credit ran out in about a day because OpenClaw kept calling the model in the background. After that I switched to a cheaper model and stopped the gateway after every use.
- **Real data surprises.** The sold data only covered about five months, and a few rows had wrong dates (one sale in 2072). I had to change the market stats to work out which months actually had data.
- **Small bugs from the shell.** A budget of "$1.2M" turned into "$200K" because zsh read `$1` as a variable. Using single quotes in the skill command fixed it.
- **The embedding index.** My first index only had 316 Pasadena listings from a test run, so recommendations looked strange until I rebuilt it for all listings.

## What I would change

- Use zip code and year built for price checks, not just city, so new or premium homes aren't marked as overpriced.
- Keep the data in one place and refresh the indexes automatically when the tables change.
- Add login to the web chat so it could run somewhere other than my own computer.
- Track cost per message so I can see which agent uses the most API credit.