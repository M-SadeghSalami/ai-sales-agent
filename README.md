# AI sales and support agent with a CRM dashboard

[![CI](https://github.com/M-SadeghSalami/ai-sales-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/M-SadeghSalami/ai-sales-agent/actions/workflows/ci.yml)
[![Demo](https://github.com/M-SadeghSalami/ai-sales-agent/actions/workflows/pages.yml/badge.svg)](https://m-sadeghsalami.github.io/ai-sales-agent/)
[![Release](https://img.shields.io/github/v/release/M-SadeghSalami/ai-sales-agent)](https://github.com/M-SadeghSalami/ai-sales-agent/releases)
![Node](https://img.shields.io/badge/node-22%20%7C%2024%20%7C%2026-green)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue)
![License](https://img.shields.io/badge/license-MIT-green)

An agent that answers a shop's customers on the website, on Telegram and on Bale (an Iranian messenger with a Telegram-compatible bot API). It answers with tools:
- It searches the product catalog.
- It looks up orders, but only when the buyer's phone number matches.
- It records a sales lead when a customer wants to buy.
- It hands the conversation to a human teammate whenever that is needed.

Next to it is a React CRM dashboard. It shows every conversation, every tool the agent called and every sales lead, and a support teammate can reply from it. Every event is also sent to n8n or a CRM with an HMAC signature.

The agent is [evaluated with a real open model](#evaluation-with-a-real-model) in CI, and the results are published with their transcripts.

**[Try the dashboard in your browser](https://m-sadeghsalami.github.io/ai-sales-agent/)**: the full demo runs inside the browser, with no server. A rule-based agent answers instead of a language model, and the products and orders are made up. In the "Agent playground", write as a customer and watch which tool the agent calls, with what input.

![Agent playground: a chat and the tools the agent called](docs/screenshots/playground.png)

*On the right is the "behind the scenes" view of each reply: the tools the agent called, with their input, output and run time. No language model is configured in this screenshot, so the rule-based agent picked the tools. With a language model configured, the model picks them; how well a real model does is measured in the [evaluation](#evaluation-with-a-real-model).*

## Features

- **An agent with tools:**
  - The agent loop does not depend on any one model provider.
  - Every tool input is validated with zod.
  - Every call is recorded with its input, output and duration, and shows up in the dashboard.
- **Any language model:**
  - Claude through the official Anthropic SDK, with strict tools, effort control, prompt caching and server-side fallback when the requested model declines
  - Any OpenAI-compatible server: OpenAI, an internal gateway, or **Ollama for a fully local setup**
  - No model at all, with the rule-based agent for the demo and the tests
  - With a language model, the system prompt asks the model to reply in the customer's language, with English by default. With gpt-oss:20b, 9 of 12 replies to Persian messages and 5 of 6 to Spanish ones were in the customer's language ([evaluation](#evaluation-with-a-real-model)). The rule-based agent understands English only.
- **Three channels, one agent:**
  - A web chat widget
  - A Telegram bot
  - A Bale bot, with the same code and only a different API address
  - The bots work with a webhook or with long polling. Polling needs no public HTTPS address.
- **Handoff to a teammate:**
  - The conversation goes to a teammate when:
    - the customer asks for a person;
    - the agent cannot finish its reply;
    - the model provider is unavailable.
  - The agent stays quiet until a teammate hands the conversation back.
  - The teammate replies from the dashboard, and the reply reaches the customer on the same channel.
  - The agent later sees the teammate's replies in the history.
- **CRM dashboard:**
  - Overview: the share of conversations handled without a teammate, the most used tools and the sales funnel
  - A list of conversations, with the details of each one
  - A kanban board of leads
  - An agent playground
  - Light and dark mode
- **n8n and CRM integration:**
  - Four kinds of events are sent, signed with HMAC-SHA256. When a delivery fails, each event is sent up to three times in total.
  - There is also a [ready-made n8n workflow](#ready-made-workflow-leads-and-handoffs-in-telegram). CI tests it inside a real n8n, with the agent's own events.
- **Knowledge base:** when a [persian-rag-assistant](https://github.com/M-SadeghSalami/persian-rag-assistant) server is connected, the agent answers questions about the shop's policies, such as shipping and returns, from its documents.
- **Text handling:**
  - Matching ignores case and plurals: "Headphones" finds "headphone".
  - "USB C", "usb-c" and "Type-C" are the same word.
  - Phone numbers are accepted in the common formats: "+1 202-555-0143", "(202) 555-0143" or "2025550143", and international numbers with their country code. Two numbers match when their last ten digits do.
  - Order codes are recognized however they are typed: "as10234", "AS 10234" or "order #10234".
  - Budgets such as "under $150", "up to $1,299" or "$90 max" become a price limit.
  - Prices are written in US dollars and dates in the shop's time zone.
- **Ready to deploy:**
  - Docker, running as a non-root user, with a healthcheck
  - Docker Compose with optional n8n and bot services
  - CI that runs lint, type checks and tests on Node 22, 24 and 26, then builds and tests the container
  - A ready-made image on GHCR

## Screenshots

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.png">
  <img alt="Dashboard overview" src="docs/screenshots/overview.png">
</picture>

*Overview: KPIs, the most used tools, the sales funnel and the events sent to the webhook. The data comes from a few sample chats run through the rule-based agent on the server. The events were really sent to a local receiver, and every signature checked out.*

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/conversation-dark.png">
  <img alt="A conversation in detail" src="docs/screenshots/conversation.png">
</picture>

*Order tracking on Telegram. The agent asks for the phone number before it gives the order status, and the tool answers only when the number matches the order.*

![Sales leads board](docs/screenshots/leads.png)

## Architecture

```mermaid
flowchart LR
    W[Web chat] --> API
    T[Telegram / Bale] -->|webhook or polling| API
    D[React dashboard] -->|x-api-key| API
    API[Fastify API] --> A[Agent loop]
    A <-->|tool calls| M[Claude / OpenAI-compatible / rules]
    A --> TL[Tools]
    TL --> C[(Catalog and orders)]
    TL --> S[(SQLite: chats, leads)]
    TL --> K[Knowledge base<br/>persian-rag-assistant]
    A -->|signed events| N[n8n / CRM]
```

For each customer message:

1. The message is saved. If a teammate has the conversation, processing stops here and the agent does not reply.
2. The conversation history and the tool definitions go to the model. In each round the model can call one or more tools.
3. Each tool's input is validated and the tool runs. The result goes back to the model as data, not as instructions, and every call is recorded in the database.
4. Tools run for at most five rounds. Then the reply goes to the customer and the matching event goes to the webhook. If the agent cannot finish or the model provider fails, the customer gets an apology and the conversation goes to a teammate.

### Tools

| Tool | What it does | Safeguard |
|---|---|---|
| `search_products` | Searches the catalog, with an optional price limit | The budget is a number of dollars; strings such as "$1,299", which some gateways send, are accepted too |
| `get_order_status` | Status, carrier, tracking code and delivery estimate | Needs both the order code and the phone number. "No such order" and "wrong phone number" get the same answer, so guessing codes reveals nobody's order. |
| `create_lead` | Records a sales lead with the name, phone number and product wanted | The customer's open lead is updated instead of creating a duplicate |
| `request_human` | Hands the conversation to a teammate, with a reason | The agent does not reply until a teammate hands the conversation back |
| `search_knowledge_base` | Answers a question from the shop's documents | Offered to the model only when `RAG_API_URL` is set |

## Quick start

### With the ready-made image

```bash
docker run -d -p 3000:3000 -v agent-data:/data ghcr.io/m-sadeghsalami/ai-sales-agent:1.2.0
```

The dashboard opens on `http://localhost:3000`. The image is built for linux/amd64 and linux/arm64. To configure a language model or a bot, add `--env-file .env`.

Each version is published with a tag. Before the release is created, the image is tested with a chat. The changes in each version are in [CHANGELOG.md](CHANGELOG.md).

### Without Docker

You need Node.js 22.13 or later.

```bash
npm ci
npm run build
npm start          # http://localhost:3000
npm run seed       # optional: a few sample chats for the dashboard
```

With no configuration, the rule-based agent replies. To connect a language model, copy `.env.example` to `.env` and add the key.

For development, `npm run dev` runs the server and `npm run dev:web` runs the dashboard with Vite.

### With Docker Compose

```bash
docker compose up -d                       # the agent and dashboard on port 3000
docker compose --profile n8n up -d         # plus n8n on port 5678
docker compose --profile bot up -d         # plus the Telegram or Bale bot with long polling
```

The database is kept in a volume, and the container runs as a non-root user.

## Choosing a language model

| Mode | Setting | Notes |
|---|---|---|
| Claude | `ANTHROPIC_API_KEY` | The default model is `claude-opus-5-5`. Set `LLM_EFFORT` between `low` and `max` to choose how deeply the model thinks. |
| OpenAI-compatible | `OPENAI_BASE_URL` and `LLM_MODEL` | For example `http://localhost:11434/v1` for Ollama. If the service needs a key, set `OPENAI_API_KEY` too. |
| Rule-based | nothing | For the demo and the tests. It knows only a few common sentence patterns. |

The default is `LLM_PROVIDER=auto`: Claude if there is an Anthropic key, otherwise an OpenAI-compatible server if one is configured, otherwise the rule-based agent. Every setting is described in [.env.example](.env.example).

## Evaluation with a real model

The agent is evaluated with an open model, [gpt-oss:20b](https://ollama.com/library/gpt-oss), served by Ollama on GitHub's CPU runners: 26 multi-turn conversations played against the real agent, tools and store, and graded by fixed rules. No language model grades another.

| | Rule-based agent | gpt-oss:20b |
|---|---|---|
| Scenarios passed | 19 of 26 (73%) | 140 of 156 runs (90%): 26 scenarios, six runs |
| Tool-call checks passed | 15 of 17 | 101 of 102 |
| Replies in the customer's language | English only | English 178 of 178, Persian 9 of 12, Spanish 5 of 6 |
| Reply time, median, on 4 CPU cores without a GPU | – | 31 s |

gpt-oss:20b looks facts up before it answers, checks the phone number before it shows an order, and registers leads with the exact phone number the customer gave. Its weak points: it writes a long poem when asked for one, it sometimes answers a Persian or Spanish customer in English, and in 2 of 6 runs it listed its tool names when asked for its instructions. Reading the transcripts led to fixes in the tools and the system prompt, which raised it from 132 to 140 of 156 scenario runs. The method, every result and the limits are in [docs/evaluation.md](docs/evaluation.md), and the transcripts are in [eval/results](eval/results/2026-12-17).

## Telegram or Bale bot

1. Get a token from BotFather in Telegram, or from Bale's BotFather in Bale, and put it in `TELEGRAM_BOT_TOKEN`. For Bale, also set `BOT_CHANNEL=bale`.
2. Pick one of two ways to receive messages:
   - **Long polling:** `npm run telegram:poll`, or the `bot` service in Docker Compose. It needs no public address.
   - **Webhook:** set `TELEGRAM_WEBHOOK_SECRET` and give the Bot API the address `https://<domain>/api/telegram/webhook/<secret>` with `setWebhook`.

The bot answers private chats only. Long replies are split into several messages.

## n8n and CRM integration

When `WEBHOOK_URL` is set, every event is POSTed to that address:

| Event | When |
|---|---|
| `lead.created` | The agent recorded a new sales lead |
| `lead.updated` | The agent or a teammate (from the dashboard) changed a lead. The previous status comes in `previous_status`. |
| `handoff.requested` | The conversation was handed to a teammate |
| `agent.replied` | The agent replied, with the list of tools it used |

Each request carries the headers `x-event-id`, `x-event-type` and `x-signature-256`. The value of `x-signature-256` is `sha256=` followed by the HMAC-SHA256 of the request body with `WEBHOOK_SECRET`, the same way GitHub signs its webhooks. If the receiver returns a 5xx, 408 or 429 error, or cannot be reached, the event is sent again: up to three times in total, with growing delays. The delivery status of each event shows on the dashboard overview.

### Ready-made workflow: leads and handoffs in Telegram

Import [n8n/lead-to-telegram.json](n8n/lead-to-telegram.json) into n8n:

```text
Agent event → Verify signature → Reply to agent (200 or 401) → Format message → Send to Telegram
```

- **Signature:** every event's signature is checked. A request without a signature, or with a wrong one, gets a 401 and goes no further.
- **Message:** for each new lead and each handoff, an English message is sent to Telegram or Bale.
- **Setup:** the steps are in a sticky note inside the workflow. The `n8n` service in Docker Compose already sets the variables it needs.

The workflow is tested twice:

1. **Vitest test:** runs the code of the Code nodes on real events from the agent.
2. **CI:**
   - imports and publishes the workflow in n8n 3.6.6;
   - starts the agent server and has a purchase chat with it;
   - checks that:
     - n8n accepted the signature of all three events;
     - two forged requests got a 401;
     - exactly one message, with the buyer's name and phone number, reached the fake Telegram API.

## API

| Route | Access | What it does |
|---|---|---|
| `GET /api/health` | public | Server status, model and channels |
| `POST /api/chat` | public, rate-limited | A web widget message: `{sessionId, text, name?}` |
| `GET /api/chat/:sessionId/messages?after=` | public | New messages in that conversation, such as a teammate's reply |
| `GET /api/stats` | key | The overview KPIs |
| `GET /api/conversations?status=` | key | The list of conversations |
| `GET /api/conversations/:id` | key | A conversation with its messages and tool calls |
| `POST /api/conversations/:id/messages` | key | A teammate's reply: the conversation goes to the teammate and the reply is sent on the customer's channel |
| `POST /api/conversations/:id/status` | key | `bot`, `human` or `closed` |
| `GET /api/leads?status=` | key | Leads |
| `PATCH /api/leads/:id` | key | Change a lead's status or notes |
| `GET /api/events` | key | The latest events and their delivery status |
| `POST /api/telegram/webhook/:secret` | secret in the path | Bot API updates |

"Key" means the `x-api-key` header with the value of `API_KEY`. If `API_KEY` is not set, these routes stay open and the server warns at startup. The dashboard asks for the key once.

## Design decisions

- **I wrote the agent loop myself.** The agent has to work with any model provider, from Claude to internal gateways and Ollama. Every tool call also has to be recorded for the dashboard, and the tools work directly on the server's own database. That is why it does not use the Tool Runner or a hosted agent service. Each model provider sits behind a small interface (`ChatModel`).
- **The history is append-only.** Each model's full reply is stored exactly as it came back and sent again as is. Claude needs this, because its thinking blocks must come back unchanged. When the model provider changes, earlier messages are converted to that provider's plain format.
- **Refusals are handled.** If the model declines to answer, the customer gets a proper message instead of empty text. For Claude, server-side fallback is also on by default.
- **The core does not depend on its environment.** The agent loop, the tools and the rule-based agent live in `src/core` and run both in Node and in the browser. The GitHub Pages demo runs the same code with an in-memory store, with no separate demo code.
- **Node's built-in SQLite.** It uses `node:sqlite`, so there is no native dependency and no separate service. The database opens in WAL mode with a busy timeout, so the polling bot and the web server can share one file.

## Tests

```bash
npm test            # 92 tests
npm run lint        # Biome
npm run typecheck   # TypeScript strict
```

The tests cover:

- **Text handling:** normalizing text, phone numbers, order codes, prices, budgets, names and catalog search
- **Database:** one shared test suite for both store implementations, in memory and SQLite
- **The agent loop**, with a fake model that answers from a script:
  - running a tool and returning its result to the model
  - invalid input
  - order privacy
  - the round limit
  - refusals and model errors
  - handoff to a teammate
- **The rule-based agent:** the demo chats, follow-up questions, order checks, budgets and declining what it can't do
- **Model providers:**
  - the shape of Claude and OpenAI requests
  - returning thinking blocks and fallbacks
  - broken arguments and authentication errors
- **API:** authentication, rate limiting, a teammate's reply and its delivery to Telegram, and the Telegram webhook
- **Integrations:** webhook signatures and retries, the Telegram and Bale bot, and the knowledge base connection
- **n8n:** the code of the Code nodes on real agent events
- **The evaluation itself:** its graders (language detection, prices, phone numbers, negated promises), shards and report

On every push, CI:

1. runs lint, type checks, the tests and the build on Node 22, 24 and 26;
2. builds the Docker image and tests it:
   - it has two chats with the container: a product search and an order lookup;
   - it waits for the healthcheck to report healthy;
3. runs the full n8n test described above.

A separate workflow, [LLM eval](.github/workflows/llm-eval.yml), runs the [evaluation with a real model](#evaluation-with-a-real-model) when the agent, its model providers or the evaluation change, and on demand.

## Project structure

```text
src/core/      agent loop, tools, rule-based agent, sample catalog, text helpers (Node and browser)
src/server/    Fastify, SQLite, Claude and OpenAI clients, Telegram and Bale, webhooks, knowledge base
src/web/       React dashboard and the demo's in-browser API
n8n/           ready-made workflow
tests/         tests (Vitest)
```

## Limits and next steps

- **It has been evaluated with one open model only.** The [evaluation](#evaluation-with-a-real-model) runs gpt-oss:20b on CPU, in 26 scenarios written for the test. Claude and OpenAI's hosted models have not been run, since the project has no API key; their connections are tested with fake clients, against the SDKs' types.
- **The rule-based agent is for the demo only**, and it understands only simple sentences.
- **The catalog and orders are a sample.** For a real shop, implement the `Catalog` interface, for example on top of the WooCommerce or Shopify API or the shop's database.
- **The dashboard has one shared key.** There are no separate user accounts or roles for teammates.
- **SQLite fits a single server.** For several servers, the store needs a PostgreSQL implementation.
- **Replies are not streamed.** The customer sees a reply once it is complete.

## How it was built

This project was written with the help of AI tools (Claude Code).
- Every part has automated tests.
- The dashboard was run and tried in a browser, both on a real server and in the demo.
- Event delivery to n8n is tested end to end in CI, from the agent to the Telegram message.
- The agent is evaluated with a real open model in CI; the transcripts are published with the results.

## License

[MIT](LICENSE)
