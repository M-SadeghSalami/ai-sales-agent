import OpenAI from "openai";
import {
  type ChatModel,
  ModelError,
  type ModelMessage,
  type ModelReply,
  type ModelRequest,
  type StopReason,
  type ToolCall,
} from "../../core/llm.js";

type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;
type AssistantMessage = OpenAI.Chat.Completions.ChatCompletionAssistantMessageParam;

export interface OpenAICompatibleOptions {
  model: string;
  client?: OpenAI;
}

export function toOpenAIMessages(system: string, messages: ModelMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: m.text });
    } else if (m.role === "tool") {
      for (const r of m.results) out.push({ role: "tool", tool_call_id: r.callId, content: r.content });
    } else if (m.native?.provider === "openai") {
      out.push(m.native.data as AssistantMessage);
    } else {
      out.push(assistantMessage(m.text, m.toolCalls));
    }
  }
  return out;
}

function assistantMessage(text: string, calls: ToolCall[]): AssistantMessage {
  const message: AssistantMessage = { role: "assistant", content: text || null };
  if (calls.length > 0) {
    message.tool_calls = calls.map((c) => ({
      id: c.id,
      type: "function" as const,
      function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) },
    }));
  }
  return message;
}

function parseArguments(raw: string): unknown {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return { _unparsed: raw }; // fails the tool's schema check; the model gets the error and retries
  }
}

function stopReason(reason: string | null | undefined, hasToolCalls: boolean): StopReason {
  if (reason === "content_filter") return "refusal";
  if (reason === "length") return "max_tokens";
  return hasToolCalls ? "tool_use" : "end";
}

export function toModelError(error: unknown): ModelError {
  if (error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.PermissionDeniedError) {
    return new ModelError("The model endpoint rejected the API key", "auth", { cause: error });
  }
  if (error instanceof OpenAI.RateLimitError) {
    return new ModelError("The model endpoint's rate limit was reached", "rate_limit", { cause: error });
  }
  if (error instanceof OpenAI.APIConnectionError) {
    return new ModelError("Could not reach the model endpoint", "connection", { cause: error });
  }
  if (error instanceof OpenAI.BadRequestError) {
    return new ModelError(`The model endpoint rejected the request: ${error.message}`, "bad_request", {
      cause: error,
    });
  }
  if (error instanceof OpenAI.APIError) {
    return new ModelError(`Model endpoint error ${error.status}`, "server", { cause: error });
  }
  return new ModelError(String(error), "unknown", { cause: error });
}

/**
 * Any OpenAI-compatible chat endpoint with function calling: OpenAI itself, API gateways,
 * Ollama, vLLM, LM Studio... The SDK reads OPENAI_BASE_URL and OPENAI_API_KEY.
 */
export class OpenAICompatibleModel implements ChatModel {
  readonly provider = "openai";
  readonly label: string;
  private readonly client: OpenAI;

  constructor(private readonly options: OpenAICompatibleOptions) {
    this.client = options.client ?? new OpenAI({ apiKey: process.env.OPENAI_API_KEY ?? "not-needed" });
    this.label = options.model;
  }

  async reply(request: ModelRequest): Promise<ModelReply> {
    let completion: OpenAI.Chat.Completions.ChatCompletion;
    try {
      completion = await this.client.chat.completions.create({
        model: this.options.model,
        messages: toOpenAIMessages(request.system, request.messages),
        tools: request.tools.map((t) => ({
          type: "function" as const,
          function: { name: t.name, description: t.description, parameters: { ...t.parameters } },
        })),
        tool_choice: "auto",
      });
    } catch (error) {
      throw toModelError(error);
    }
    const choice = completion.choices[0];
    const message = choice?.message;
    const toolCalls: ToolCall[] = (message?.tool_calls ?? []).flatMap((c) =>
      c.type === "function"
        ? [{ id: c.id, name: c.function.name, input: parseArguments(c.function.arguments) }]
        : [],
    );
    const text = (message?.content ?? "").trim();
    return {
      text,
      toolCalls,
      stop: stopReason(choice?.finish_reason, toolCalls.length > 0),
      model: completion.model || this.options.model,
      // Replay a clean assistant message: some servers reject extra fields such as `refusal: null`.
      native: { provider: "openai", data: assistantMessage(message?.content ?? "", toolCalls) },
      usage: completion.usage
        ? { inputTokens: completion.usage.prompt_tokens, outputTokens: completion.usage.completion_tokens }
        : undefined,
    };
  }
}
