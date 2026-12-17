import type { KnowledgeBase } from "../core/tools.js";

/**
 * Uses a persian-rag-assistant deployment (https://github.com/M-SadeghSalami/persian-rag-assistant)
 * as the agent's knowledge base: policy questions go to its /api/ask and come back with sources.
 */
export class RagKnowledgeBase implements KnowledgeBase {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey?: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async ask(question: string): Promise<{ answer: string; sources: Array<{ title: string; text: string }> }> {
    const res = await this.fetchImpl(`${this.baseUrl.replace(/\/+$/, "")}/api/ask`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(this.apiKey ? { "x-api-key": this.apiKey } : {}) },
      body: JSON.stringify({ question }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`knowledge base answered HTTP ${res.status}`);
    const data = (await res.json()) as {
      answer?: string;
      sources?: Array<{ title?: string; text?: string }>;
    };
    return {
      answer: data.answer ?? "",
      sources: (data.sources ?? []).map((s) => ({ title: s.title ?? "", text: s.text ?? "" })),
    };
  }
}
