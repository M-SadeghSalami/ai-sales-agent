import Anthropic from "@anthropic-ai/sdk";
import {
  type ChatModel,
  ModelError,
  type ModelMessage,
  type ModelReply,
  type ModelRequest,
  type StopReason,
} from "../../core/llm.js";

type Block = Anthropic.Beta.BetaContentBlock;
type BlockParam = Anthropic.Beta.BetaContentBlockParam;
type MessageParam = Anthropic.Beta.BetaMessageParam;

export interface AnthropicModelOptions {
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  maxTokens: number;
  /** Server-side refusal fallbacks: on a policy decline the API reruns the turn on a fallback model. */
  fallbacks: boolean;
  client?: Anthropic;
}

export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** Turns the provider-neutral history into Messages API turns. Assistant turns Claude wrote are replayed unchanged. */
export function toAnthropicMessages(messages: ModelMessage[]): MessageParam[] {
  const out: MessageParam[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: m.text });
    } else if (m.role === "tool") {
      out.push({
        role: "user",
        content: m.results.map((r) => ({
          type: "tool_result" as const,
          tool_use_id: r.callId,
          content: r.content,
          is_error: r.isError,
        })),
      });
    } else if (m.native?.provider === "anthropic") {
      out.push({ role: "assistant", content: m.native.data as BlockParam[] });
    } else {
      const content: BlockParam[] = [];
      if (m.text) content.push({ type: "text", text: m.text });
      for (const call of m.toolCalls) {
        content.push({ type: "tool_use", id: call.id, name: call.name, input: call.input });
      }
      if (content.length > 0) out.push({ role: "assistant", content });
    }
  }
  return out;
}

/**
 * What to keep of an assistant turn when sending it back. After a mid-output fallback, thinking
 * and tool_use blocks before the last `fallback` block are left out (and their tools aren't run);
 * text and the fallback blocks themselves stay where they were.
 */
export function replayableContent(content: Block[]): Block[] {
  const boundary = content.findLastIndex((b) => b.type === "fallback");
  return content.filter(
    (b, i) =>
      i > boundary || !["thinking", "redacted_thinking", "tool_use", "server_tool_use"].includes(b.type),
  );
}

function stopReason(reason: string | null, hasToolCalls: boolean): StopReason {
  if (reason === "refusal") return "refusal";
  if (reason === "max_tokens" || reason === "model_context_window_exceeded") return "max_tokens";
  return hasToolCalls ? "tool_use" : "end";
}

export function toModelError(error: unknown): ModelError {
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return new ModelError("Claude rejected the API key", "auth", { cause: error });
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new ModelError("Claude rate limit reached", "rate_limit", { cause: error });
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new ModelError("Could not reach the Claude API", "connection", { cause: error });
  }
  if (error instanceof Anthropic.BadRequestError) {
    return new ModelError(`Claude rejected the request: ${error.message}`, "bad_request", { cause: error });
  }
  if (error instanceof Anthropic.APIError) {
    return new ModelError(`Claude API error ${error.status} (request ${error.requestID ?? "?"})`, "server", {
      cause: error,
    });
  }
  return new ModelError(String(error), "unknown", { cause: error });
}

export class AnthropicModel implements ChatModel {
  readonly provider = "anthropic";
  readonly label: string;
  private readonly client: Anthropic;

  constructor(private readonly options: AnthropicModelOptions) {
    // With no client given, the SDK reads ANTHROPIC_API_KEY (or ANTHROPIC_AUTH_TOKEN) itself.
    this.client = options.client ?? new Anthropic();
    this.label = `Claude (${options.model})`;
  }

  async reply(request: ModelRequest): Promise<ModelReply> {
    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await this.client.beta.messages.create({
        model: this.options.model,
        max_tokens: this.options.maxTokens,
        system: request.system,
        messages: toAnthropicMessages(request.messages),
        tools: request.tools.map((t) => ({
          name: t.name,
          description: t.description,
          input_schema: t.parameters,
          strict: true,
        })),
        output_config: { effort: this.options.effort },
        // The system prompt and tools repeat on every call of a conversation; cache them.
        cache_control: { type: "ephemeral" },
        ...(this.options.fallbacks ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
      });
    } catch (error) {
      throw toModelError(error);
    }
    const content = replayableContent(response.content);
    const text = content
      .flatMap((b) => (b.type === "text" ? [b.text] : []))
      .join("")
      .trim();
    const toolCalls = content.flatMap((b) =>
      b.type === "tool_use" ? [{ id: b.id, name: b.name, input: b.input }] : [],
    );
    return {
      text,
      toolCalls,
      stop: stopReason(response.stop_reason, toolCalls.length > 0),
      model: response.model,
      native: { provider: "anthropic", data: content },
      usage: {
        // input_tokens counts only the uncached part of the prompt.
        inputTokens:
          response.usage.input_tokens +
          (response.usage.cache_read_input_tokens ?? 0) +
          (response.usage.cache_creation_input_tokens ?? 0),
        outputTokens: response.usage.output_tokens,
      },
    };
  }
}
