// The agent talks to every model through this small, provider-neutral interface:
// Claude (Anthropic SDK), any OpenAI-compatible endpoint (gateways, Ollama, vLLM) and the
// rule-based model used for demos and tests all implement ChatModel.

// A type alias (not an interface) so it is assignable to the SDKs' indexed schema types.
export type JsonSchemaObject = {
  type: "object";
  properties: Record<string, unknown>;
  required: string[];
  additionalProperties: false;
};

export interface ToolSpec {
  name: string;
  description: string;
  parameters: JsonSchemaObject;
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResult {
  callId: string;
  name: string;
  /** JSON text sent back to the model. */
  content: string;
  isError: boolean;
}

/**
 * The provider's own form of an assistant turn. It is replayed unchanged on the next request,
 * so provider-specific blocks (Claude's thinking blocks, for example) survive the round trip.
 */
export interface NativeTurn {
  provider: string;
  data: unknown;
}

export type ModelMessage =
  | { role: "user"; text: string }
  | { role: "assistant"; text: string; toolCalls: ToolCall[]; native?: NativeTurn | undefined }
  | { role: "tool"; results: ToolResult[] };

export interface ModelRequest {
  system: string;
  messages: ModelMessage[];
  tools: ToolSpec[];
}

export type StopReason = "end" | "tool_use" | "max_tokens" | "refusal";

export interface TokenUsage {
  /** Every prompt token the model read, cached or not. */
  inputTokens: number;
  outputTokens: number;
}

export interface ModelReply {
  text: string;
  toolCalls: ToolCall[];
  stop: StopReason;
  /** The model that actually answered (can differ from the requested one after a fallback). */
  model: string;
  native?: NativeTurn | undefined;
  /** Token counts, when the provider reports them. */
  usage?: TokenUsage | undefined;
}

export interface ChatModel {
  readonly provider: string;
  /** Shown in the dashboard. */
  readonly label: string;
  reply(request: ModelRequest): Promise<ModelReply>;
}

/** A model call failed in a way the agent cannot recover from in this turn. */
export class ModelError extends Error {
  constructor(
    message: string,
    readonly kind: "auth" | "rate_limit" | "connection" | "bad_request" | "server" | "unknown",
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "ModelError";
  }
}
