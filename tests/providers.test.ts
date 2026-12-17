import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { describe, expect, it } from "vitest";
import { ModelError, type ModelMessage, type ModelRequest } from "../src/core/llm.js";
import { searchProducts } from "../src/core/tools.js";
import { AnthropicModel } from "../src/server/providers/anthropic.js";
import { OpenAICompatibleModel } from "../src/server/providers/openai.js";
import { type RecordedRequest, recordingFetch } from "./helpers.js";

const request = (messages: ModelMessage[]): ModelRequest => ({
  system: "You are a shop assistant.",
  messages,
  tools: [searchProducts.spec],
});

function claudeMessage(content: unknown[], stop_reason = "end_turn", model = "claude-opus-5-5") {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

function claude(handler: (r: RecordedRequest) => Response | unknown, fallbacks = true) {
  const { fetchImpl, requests } = recordingFetch(handler);
  const client = new Anthropic({ apiKey: "test-key", maxRetries: 0, fetch: fetchImpl });
  const model = new AnthropicModel({
    model: "claude-opus-5-5",
    effort: "medium",
    maxTokens: 16000,
    fallbacks,
    client,
  });
  return { model, requests };
}

describe("Claude (Anthropic SDK)", () => {
  it("sends strict tools, effort, caching and the fallback beta", async () => {
    const { model, requests } = claude(() => claudeMessage([{ type: "text", text: "Hi!" }]));
    const reply = await model.reply(request([{ role: "user", text: "Hi" }]));
    expect(reply).toMatchObject({ text: "Hi!", toolCalls: [], stop: "end", model: "claude-opus-5-5" });

    const sent = requests[0] as RecordedRequest;
    expect(sent.url).toContain("/v1/messages");
    expect(sent.headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
    expect(sent.body).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      system: "You are a shop assistant.",
      fallbacks: "default",
      output_config: { effort: "medium" },
      cache_control: { type: "ephemeral" },
      messages: [{ role: "user", content: "Hi" }],
      tools: [{ name: "search_products", strict: true, input_schema: { additionalProperties: false } }],
    });
    expect(sent.body).not.toHaveProperty("thinking");
    expect(sent.body).not.toHaveProperty("temperature");
  });

  it("reports token usage, cached prompt tokens included", async () => {
    const { model } = claude(() => ({
      ...claudeMessage([{ type: "text", text: "Hi!" }]),
      usage: {
        input_tokens: 12,
        cache_read_input_tokens: 1500,
        cache_creation_input_tokens: 300,
        output_tokens: 7,
      },
    }));
    const reply = await model.reply(request([{ role: "user", text: "Hi" }]));
    expect(reply.usage).toEqual({ inputTokens: 1812, outputTokens: 7 });
  });

  it("can run without the fallback beta", async () => {
    const { model, requests } = claude(() => claudeMessage([{ type: "text", text: "ok" }]), false);
    await model.reply(request([{ role: "user", text: "Hi" }]));
    expect(requests[0]?.headers.get("anthropic-beta") ?? "").not.toContain("server-side-fallback");
    expect(requests[0]?.body).not.toHaveProperty("fallbacks");
  });

  it("returns tool calls and replays Claude's turn unchanged, thinking included", async () => {
    const content = [
      { type: "thinking", thinking: "", signature: "sig-abc" },
      { type: "text", text: "Let me check.", citations: null },
      {
        type: "tool_use",
        id: "toolu_1",
        name: "search_products",
        input: { query: "headphones" },
        caller: { type: "direct" },
      },
    ];
    const { model, requests } = claude(() => claudeMessage(content, "tool_use"));
    const first = await model.reply(request([{ role: "user", text: "Do you have headphones?" }]));
    expect(first).toMatchObject({
      stop: "tool_use",
      text: "Let me check.",
      toolCalls: [{ id: "toolu_1", name: "search_products", input: { query: "headphones" } }],
    });

    await model.reply(
      request([
        { role: "user", text: "Do you have headphones?" },
        { role: "assistant", text: first.text, toolCalls: first.toolCalls, native: first.native },
        {
          role: "tool",
          results: [{ callId: "toolu_1", name: "search_products", content: '{"count":0}', isError: false }],
        },
      ]),
    );
    expect((requests[1]?.body as { messages: unknown[] } | undefined)?.messages).toEqual([
      { role: "user", content: "Do you have headphones?" },
      { role: "assistant", content },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_1", content: '{"count":0}', is_error: false }],
      },
    ]);
  });

  it("after a mid-output fallback, keeps only what may be echoed and runs only the new tool calls", async () => {
    const content = [
      { type: "thinking", thinking: "", signature: "declined" },
      { type: "tool_use", id: "toolu_old", name: "search_products", input: { query: "x" } },
      {
        type: "fallback",
        from: { model: "claude-opus-5-5" },
        to: { model: "claude-opus-5" },
        trigger: { type: "refusal", category: null },
      },
      { type: "text", text: "Happy to help." },
      { type: "tool_use", id: "toolu_new", name: "search_products", input: { query: "headphones" } },
    ];
    const { model } = claude(() => claudeMessage(content, "tool_use", "claude-opus-5"));
    const reply = await model.reply(request([{ role: "user", text: "headphones" }]));
    expect(reply.toolCalls.map((c) => c.id)).toEqual(["toolu_new"]);
    expect(reply.model).toBe("claude-opus-5");
    expect((reply.native?.data as Array<{ type: string }> | undefined)?.map((b) => b.type)).toEqual([
      "fallback",
      "text",
      "tool_use",
    ]);
  });

  it("maps refusals and API errors", async () => {
    const refused = claude(() => claudeMessage([], "refusal")).model;
    expect((await refused.reply(request([{ role: "user", text: "..." }]))).stop).toBe("refusal");

    const error = (status: number, type: string) =>
      claude(
        () =>
          new Response(JSON.stringify({ type: "error", error: { type, message: type } }), {
            status,
            headers: { "content-type": "application/json", "request-id": "req_1" },
          }),
      ).model;
    await expect(
      error(401, "authentication_error").reply(request([{ role: "user", text: "x" }])),
    ).rejects.toMatchObject({
      kind: "auth",
    });
    await expect(
      error(429, "rate_limit_error").reply(request([{ role: "user", text: "x" }])),
    ).rejects.toMatchObject({
      kind: "rate_limit",
    });
    await expect(
      error(500, "api_error").reply(request([{ role: "user", text: "x" }])),
    ).rejects.toBeInstanceOf(ModelError);
  });
});

function completion(message: Record<string, unknown>, finish_reason: string) {
  return {
    id: "chatcmpl-1",
    object: "chat.completion",
    created: 0,
    model: "qwen3",
    choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason }],
  };
}

function compatible(handler: (r: RecordedRequest) => Response | unknown) {
  const { fetchImpl, requests } = recordingFetch(handler);
  const client = new OpenAI({
    apiKey: "test",
    baseURL: "http://gateway.test/v1",
    maxRetries: 0,
    fetch: fetchImpl,
  });
  return { model: new OpenAICompatibleModel({ model: "qwen3", client }), requests };
}

describe("OpenAI-compatible endpoint", () => {
  it("sends function tools and parses tool calls", async () => {
    const { model, requests } = compatible(() =>
      completion(
        {
          content: null,
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "search_products", arguments: '{"query":"headphones"}' },
            },
          ],
        },
        "tool_calls",
      ),
    );
    const reply = await model.reply(request([{ role: "user", text: "Do you have headphones?" }]));
    expect(reply).toMatchObject({
      stop: "tool_use",
      toolCalls: [{ id: "call_1", name: "search_products", input: { query: "headphones" } }],
    });
    const sent = requests[0] as RecordedRequest;
    expect(sent.url).toBe("http://gateway.test/v1/chat/completions");
    expect(sent.body).toMatchObject({
      model: "qwen3",
      tool_choice: "auto",
      messages: [
        { role: "system", content: "You are a shop assistant." },
        { role: "user", content: "Do you have headphones?" },
      ],
      tools: [{ type: "function", function: { name: "search_products" } }],
    });
    expect(sent.body).not.toHaveProperty("max_tokens");
  });

  it("reports token usage when the server sends it", async () => {
    const counted = compatible(() => ({
      ...completion({ content: "Hi!" }, "stop"),
      usage: { prompt_tokens: 1234, completion_tokens: 56, total_tokens: 1290 },
    })).model;
    expect((await counted.reply(request([{ role: "user", text: "Hi" }]))).usage).toEqual({
      inputTokens: 1234,
      outputTokens: 56,
    });

    const uncounted = compatible(() => completion({ content: "Hi!" }, "stop")).model;
    expect((await uncounted.reply(request([{ role: "user", text: "Hi" }]))).usage).toBeUndefined();
  });

  it("replays tool turns in OpenAI's shape", async () => {
    const { model, requests } = compatible(() => completion({ content: "We have the H7" }, "stop"));
    await model.reply(
      request([
        { role: "user", text: "Headphones?" },
        {
          role: "assistant",
          text: "",
          toolCalls: [{ id: "call_1", name: "search_products", input: { query: "headphones" } }],
        },
        {
          role: "tool",
          results: [{ callId: "call_1", name: "search_products", content: "{}", isError: false }],
        },
      ]),
    );
    expect((requests[0]?.body as { messages: unknown[] } | undefined)?.messages.slice(2)).toEqual([
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "search_products", arguments: '{"query":"headphones"}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: "{}" },
    ]);
  });

  it("survives malformed arguments and maps finish reasons and errors", async () => {
    const broken = compatible(() =>
      completion(
        {
          content: "",
          tool_calls: [
            { id: "c", type: "function", function: { name: "search_products", arguments: "{oops" } },
          ],
        },
        "tool_calls",
      ),
    ).model;
    expect((await broken.reply(request([{ role: "user", text: "x" }]))).toolCalls[0]?.input).toEqual({
      _unparsed: "{oops",
    });

    const filtered = compatible(() => completion({ content: "" }, "content_filter")).model;
    expect((await filtered.reply(request([{ role: "user", text: "x" }]))).stop).toBe("refusal");

    const unauthorized = compatible(
      () => new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 }),
    ).model;
    await expect(unauthorized.reply(request([{ role: "user", text: "x" }]))).rejects.toMatchObject({
      kind: "auth",
    });
  });
});
