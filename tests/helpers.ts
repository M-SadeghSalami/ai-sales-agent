import { SalesAgent } from "../src/core/agent.js";
import { SampleCatalog } from "../src/core/catalog.js";
import { EventLog } from "../src/core/events.js";
import type { ChatModel, ModelReply, ModelRequest, ToolCall } from "../src/core/llm.js";
import { MemoryStore } from "../src/core/store.js";
import type { KnowledgeBase } from "../src/core/tools.js";

type Step = Partial<ModelReply> | ((request: ModelRequest) => Partial<ModelReply>) | Error;

/** A fake model that plays back a script and records every request it gets. */
export class ScriptedModel implements ChatModel {
  readonly provider = "scripted";
  readonly label = "scripted";
  readonly requests: ModelRequest[] = [];

  constructor(private readonly steps: Step[]) {}

  async reply(request: ModelRequest): Promise<ModelReply> {
    this.requests.push(structuredClone(request));
    const step = this.steps.shift();
    if (!step) throw new Error("the script has no reply left");
    if (step instanceof Error) throw step;
    const reply = typeof step === "function" ? step(request) : step;
    return {
      text: "",
      toolCalls: [],
      stop: reply.toolCalls?.length ? "tool_use" : "end",
      model: "scripted-1",
      ...reply,
    };
  }
}

let callCounter = 0;
export function call(name: string, input: unknown): ToolCall {
  callCounter += 1;
  return { id: `call_${callCounter}`, name, input };
}

export function setup(
  model: ChatModel,
  options: { knowledgeBase?: KnowledgeBase; maxToolRounds?: number } = {},
) {
  const store = new MemoryStore();
  const events = new EventLog("demo");
  const agent = new SalesAgent({
    store,
    catalog: new SampleCatalog(),
    model,
    events,
    knowledgeBase: options.knowledgeBase,
    ...(options.maxToolRounds !== undefined ? { maxToolRounds: options.maxToolRounds } : {}),
  });
  return { store, events, agent };
}

export const web = (text: string, externalId = "session-0001") => ({
  channel: "web" as const,
  externalId,
  customerName: "مشتری آزمایشی",
  text,
});

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

/** A fetch stand-in: records requests and answers with the handler's result. */
export function recordingFetch(handler: (request: RecordedRequest) => Response | unknown) {
  const requests: RecordedRequest[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const raw = init?.body;
    const request: RecordedRequest = {
      url: String(input instanceof Request ? input.url : input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof raw === "string" && raw ? JSON.parse(raw) : raw,
    };
    requests.push(request);
    const result = handler(request);
    return result instanceof Response ? result : Response.json(result);
  }) as typeof fetch;
  return { fetchImpl, requests };
}
