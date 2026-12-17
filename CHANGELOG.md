# Changelog

## [1.1.0] - 2026-12-17

The whole product is now in English.

- **Interface:** the dashboard, the browser demo and the bots' fixed messages are in English and read left to right. The Inter font replaces Vazirmatn.
- **Agent replies:**
  - The system prompt asks the model to reply in the customer's language, with English by default.
  - The tool descriptions, the fixed replies and the handoff reasons are in English.
  - The rule-based agent understands English: greetings, product searches with a budget ("under $150"), order lookups, purchase requests with a name and phone number, handoffs and thanks.
  - It also says when nothing fits a budget, declines what it can't help with, and offers to bring in a teammate.
- **Sample catalog in US dollars:**
  - English product names and descriptions, with prices in US dollars.
  - Fictional 555-01XX phone numbers.
  - Numbers, prices and dates are formatted for en-US.
- **Text handling:**
  - Common US phone formats, compared by their last ten digits, and international numbers with a country code.
  - Order codes, budgets and names ("I'm Sarah Miller") written in English.
- **n8n workflow:** the Telegram message for a new lead or a handoff is in English.
- **Documentation:** the README and this changelog are in English, with new screenshots.

## [1.0.0] - 2026-12-17

The first release. It shipped with a Persian interface: the dashboard, the agent's replies and the sample catalog, priced in Toman, were in Persian.

- **Sales and support agent with tools:**
  - product search
  - order lookup with phone number verification
  - sales lead capture
  - handoff to a teammate
- **Language models:**
  - Claude, with strict tools, effort, prompt caching and server-side fallback
  - any OpenAI-compatible server, including Ollama
  - no model, with the rule-based agent
- **Channels:** a web widget, and Telegram and Bale bots with a webhook or long polling.
- **React CRM dashboard:**
  - overview
  - conversations, with tool details and teammate replies
  - a kanban board of leads
  - an agent playground
  - light and dark mode
- **n8n and CRM integration:** events are signed with HMAC-SHA256 and sent again after an error. A ready-made n8n workflow is tested in CI inside n8n 3.6.6.
- **Demo** on GitHub Pages, built from the same code.
- **Deployment:**
  - Docker image for linux/amd64 and linux/arm64
  - Docker Compose with n8n and bot services
  - CI on Node 22, 24 and 26
