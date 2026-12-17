// Runs the Code nodes of n8n/lead-to-telegram.json the way n8n does (an async function body with
// $input, $env and require), against events the agent really emits, signed the way the server signs them.
// CI also imports the workflow into a real n8n and sends it events from the running server.
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/core/events.js";
import { RulesModel } from "../src/core/rules-model.js";
import { sign } from "../src/server/webhooks.js";
import { setup, web } from "./helpers.js";

interface N8nNode {
  name: string;
  type: string;
  parameters: Record<string, unknown>;
}
interface Workflow {
  nodes: N8nNode[];
  connections: Record<string, { main: Array<Array<{ node: string }>> }>;
}
interface Item {
  json: Record<string, unknown>;
}

const workflow: Workflow = JSON.parse(
  readFileSync(new URL("../n8n/lead-to-telegram.json", import.meta.url), "utf8"),
);
const node = (name: string) => {
  const found = workflow.nodes.find((n) => n.name === name);
  if (!found) throw new Error(`no node named ${name}`);
  return found;
};

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const onlyCrypto = (name: string) => {
  // n8n allows only the built-in modules listed in NODE_FUNCTION_ALLOW_BUILTIN (here: crypto).
  if (name !== "crypto") throw new Error(`Cannot find module '${name}'`);
  return { createHmac };
};

async function runCode(name: string, items: Item[], env: Record<string, string> = {}): Promise<Item[]> {
  const code = node(name).parameters.jsCode as string;
  const run = new AsyncFunction("$input", "$env", "require", code);
  return run({ all: () => items, first: () => items[0] }, env, onlyCrypto);
}

const SECRET = "test-secret";

/** What n8n's webhook node hands on: parsed body and lower-case headers. */
function received(event: AgentEvent, signature: string | null): Item {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (signature !== null) headers["x-signature-256"] = signature;
  return { json: { headers, body: JSON.parse(JSON.stringify(event)) } };
}

const signed = (event: AgentEvent, secret = SECRET) => received(event, sign(secret, JSON.stringify(event)));

let events: AgentEvent[];

beforeAll(async () => {
  const { agent, events: log } = setup(new RulesModel());
  await agent.handle(web("Do you have wireless headphones under $150?", "lead-chat-01"));
  await agent.handle(
    web("I'd like to buy the H7. I'm Sarah Miller, my number is (202) 555-0187.", "lead-chat-01"),
  );
  await agent.handle(web("Can I talk to a real person?", "help-chat-01"));
  events = log
    .recent()
    .map((r) => r.event)
    .reverse();
});

const ofType = (type: string) => {
  const event = events.find((e) => e.type === type);
  if (!event) throw new Error(`the agent emitted no ${type}`);
  return event;
};

describe("n8n workflow", () => {
  it("is wired webhook → verify → respond → format → Telegram", () => {
    const next = (name: string) => workflow.connections[name]?.main[0]?.[0]?.node;
    expect(next("Agent event")).toBe("Verify signature");
    expect(next("Verify signature")).toBe("Reply to agent");
    expect(next("Reply to agent")).toBe("Format message");
    expect(next("Format message")).toBe("Send to Telegram");
    expect(node("Agent event").parameters).toMatchObject({
      httpMethod: "POST",
      path: "ai-sales-agent",
      responseMode: "responseNode",
    });
    expect(node("Reply to agent").parameters).toMatchObject({
      options: { responseCode: "={{ $json.valid ? 200 : 401 }}" },
    });
  });

  it("accepts only events signed with the shared secret", async () => {
    const lead = ofType("lead.created");
    const env = { AGENT_WEBHOOK_SECRET: SECRET };
    const tampered = signed(lead);
    (tampered.json.body as { data: { lead: { phone: string } } }).data.lead.phone = "+1 202-555-0100";

    const results = await runCode(
      "Verify signature",
      [signed(lead), signed(lead, "another-secret"), received(lead, null), tampered],
      env,
    );
    expect(results.map((r) => r.json.valid)).toEqual([true, false, false, false]);
    expect(results[0]?.json.event).toEqual(JSON.parse(JSON.stringify(lead)));
    expect(results[1]?.json.event).toBeNull();
  });

  it("rejects everything while the secret is not set", async () => {
    const lead = ofType("lead.created");
    const unsigned = received(lead, sign("", JSON.stringify(lead)));
    const [result] = await runCode("Verify signature", [unsigned], {});
    expect(result?.json.valid).toBe(false);
  });

  it("writes one message per new lead and per handoff, and none for other events", async () => {
    const verified = (event: AgentEvent) => ({ json: { valid: true, event } });
    const types = events.map((e) => e.type);
    expect(types).toContain("agent.replied");

    const out = await runCode("Format message", [
      ...events.map(verified),
      { json: { valid: false, event: null } },
    ]);
    expect(out).toHaveLength(2);
    const [lead, handoff] = out.map((o) => String(o.json.text));
    expect(lead).toContain("New sales lead");
    expect(lead).toContain("Sarah Miller (website)");
    expect(lead).toContain("+1 202-555-0187");
    expect(lead).toContain("Buy H7 Wireless Noise-Cancelling Headphones");
    expect(handoff).toContain("waiting for a teammate");
    expect(handoff).toContain("Test Customer (website)");
    expect(handoff).toContain("The customer asked to talk to a person");
  });

  it("sends the formatted text to the chat set in the Telegram node", () => {
    expect(node("Send to Telegram").parameters).toMatchObject({
      operation: "sendMessage",
      text: "={{ $json.text }}",
    });
    // The signature check depends on the body being exactly what the agent signed.
    const lead = ofType("lead.created");
    const body = JSON.stringify(lead);
    expect(JSON.stringify(JSON.parse(body))).toBe(body);
    expect(sign(SECRET, body)).toBe(`sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`);
  });
});
