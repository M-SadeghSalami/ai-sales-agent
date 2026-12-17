import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";
import { z } from "zod";
import type { SalesAgent } from "../core/agent.js";
import type { EventSink } from "../core/events.js";
import { NotFoundError, type Store } from "../core/store.js";
import { LEAD_STATUSES } from "../core/types.js";
import { type BotApi, handleUpdate, type TelegramUpdate } from "./telegram.js";

export interface AppOptions {
  agent: SalesAgent;
  store: Store;
  events: EventSink;
  bot?: BotApi | null;
  apiKey?: string | undefined;
  telegramWebhookSecret?: string | undefined;
  webhooksConfigured?: boolean;
  chatRateLimit?: number;
  trustProxy?: boolean;
  /** Built dashboard (dist/web); null in development and tests. */
  staticDir?: string | null;
  log?: FastifyBaseLogger;
  /** Receives background work (Telegram updates) so tests can wait for it. */
  onBackgroundTask?: (task: Promise<void>) => void;
}

const ChatBody = z.object({
  sessionId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, "sessionId: 8-64 letters, digits, - or _"),
  text: z.string().trim().min(1).max(2000),
  name: z.string().trim().min(1).max(80).optional(),
});
const SessionParams = z.object({ sessionId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/) });
const AfterQuery = z.object({ after: z.coerce.number().int().min(0).default(0) });
const IdParams = z.object({ id: z.coerce.number().int().positive() });
const ReplyBody = z.object({ text: z.string().trim().min(1).max(4000) });
const StatusBody = z.object({ status: z.enum(["bot", "human", "closed"]) });
const ConversationQuery = z.object({ status: z.enum(["bot", "human", "closed"]).optional() });
const LeadQuery = z.object({ status: z.enum(LEAD_STATUSES).optional() });
const LeadPatchBody = z
  .object({
    status: z.enum(LEAD_STATUSES).optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .refine((v) => v.status !== undefined || v.notes !== undefined, "nothing to change");

class BadRequest extends Error {
  readonly statusCode = 400;
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequest(z.prettifyError(result.error));
  return result.data;
}

function sameSecret(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const VISIBLE = new Set(["customer", "agent", "human"]);

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { agent, store, events, bot = null } = options;
  const app = Fastify({
    ...(options.log ? { loggerInstance: options.log } : { logger: false }),
    trustProxy: options.trustProxy ?? false,
    bodyLimit: 64 * 1024,
  });

  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    if (error instanceof NotFoundError) return reply.code(404).send({ error: error.message });
    if (error.statusCode && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: error.message });
    }
    request.log.error({ err: error }, "request failed");
    return reply.code(500).send({ error: "internal error" });
  });

  await app.register(rateLimit, { global: false });

  app.get("/api/health", async () => ({
    status: "ok",
    model: agent.modelLabel,
    channels: { web: true, telegram: bot?.channel === "telegram", bale: bot?.channel === "bale" },
    webhooks: Boolean(options.webhooksConfigured),
    knowledgeBase: agent.hasKnowledgeBase,
    authRequired: Boolean(options.apiKey),
  }));

  // --- Website chat widget (public, rate-limited per IP) ---

  app.post(
    "/api/chat",
    { config: { rateLimit: { max: options.chatRateLimit ?? 20, timeWindow: "1 minute" } } },
    async (request) => {
      const body = parse(ChatBody, request.body);
      const result = await agent.handle({
        channel: "web",
        externalId: body.sessionId,
        customerName: body.name ?? null,
        text: body.text,
      });
      return {
        conversationId: result.conversation.id,
        status: result.conversation.status,
        reply: result.reply,
        handledBy: result.handledBy,
        toolsUsed: result.toolCalls.map((t) => t.name),
      };
    },
  );

  // The widget polls this while a teammate is answering.
  app.get(
    "/api/chat/:sessionId/messages",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (request) => {
      const { sessionId } = parse(SessionParams, request.params);
      const { after } = parse(AfterQuery, request.query);
      const customer = await store.findCustomer("web", sessionId);
      const conversation = customer ? await store.latestConversation(customer.id, "web") : null;
      if (!conversation) return { conversationId: null, status: "bot", messages: [] };
      const messages = (await store.listMessages(conversation.id, { afterId: after }))
        .filter((m) => VISIBLE.has(m.role))
        .map(({ id, role, text, createdAt }) => ({ id, role, text, createdAt }));
      return { conversationId: conversation.id, status: conversation.status, messages };
    },
  );

  // --- Dashboard API (X-API-Key when API_KEY is set) ---

  await app.register(async (admin) => {
    admin.addHook("onRequest", async (request, reply) => {
      if (options.apiKey && !sameSecret(request.headers["x-api-key"], options.apiKey)) {
        return reply.code(401).send({ error: "invalid or missing API key" });
      }
    });

    admin.get("/api/stats", async () => store.stats());

    admin.get("/api/events", async () => events.recent());

    admin.get("/api/conversations", async (request) => {
      const { status } = parse(ConversationQuery, request.query);
      return store.listConversations(status ? { status } : {});
    });

    admin.get("/api/conversations/:id", async (request) => {
      const { id } = parse(IdParams, request.params);
      const conversation = await store.getConversation(id);
      if (!conversation) throw new NotFoundError("conversation", id);
      return {
        conversation,
        customer: await store.getCustomer(conversation.customerId),
        messages: await store.listMessages(id),
        lead: await store.findOpenLead(conversation.customerId),
      };
    });

    // A teammate answers: the agent stays quiet in this chat until it is handed back.
    admin.post("/api/conversations/:id/messages", async (request, reply) => {
      const { id } = parse(IdParams, request.params);
      const { text } = parse(ReplyBody, request.body);
      const conversation = await store.getConversation(id);
      if (!conversation) throw new NotFoundError("conversation", id);
      if (conversation.status === "closed") return reply.code(409).send({ error: "conversation is closed" });
      if (conversation.status !== "human")
        await store.setConversationStatus(id, "human", "A teammate is replying");
      const message = await store.addMessage({ conversationId: id, role: "human", text });
      await agent.recordHumanReply(id, text);

      let delivered = conversation.channel === "web"; // the widget picks it up by polling
      let deliveryError: string | null = null;
      if (conversation.channel !== "web") {
        const customer = await store.getCustomer(conversation.customerId);
        if (!bot || bot.channel !== conversation.channel || !customer) {
          deliveryError = `no ${conversation.channel} bot is configured`;
        } else {
          try {
            await bot.sendMessage(customer.externalId, text);
            delivered = true;
          } catch (error) {
            deliveryError = error instanceof Error ? error.message : String(error);
          }
        }
      }
      return { message, delivered, deliveryError };
    });

    admin.post("/api/conversations/:id/status", async (request) => {
      const { id } = parse(IdParams, request.params);
      const { status } = parse(StatusBody, request.body);
      return store.setConversationStatus(
        id,
        status,
        status === "human" ? "Handed over from the dashboard" : null,
      );
    });

    admin.get("/api/leads", async (request) => {
      const { status } = parse(LeadQuery, request.query);
      return store.listLeads(status ? { status } : {});
    });

    admin.patch("/api/leads/:id", async (request) => {
      const { id } = parse(IdParams, request.params);
      const patch = parse(LeadPatchBody, request.body);
      const before = await store.getLead(id);
      if (!before) throw new NotFoundError("lead", id);
      const lead = await store.updateLead(id, {
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
      });
      events.emit("lead.updated", {
        lead,
        previous_status: before.status,
        customer: await store.getCustomer(lead.customerId),
        changed_by: "dashboard",
      });
      return lead;
    });
  });

  // --- Telegram / Bale webhook: https://<host>/api/telegram/webhook/<TELEGRAM_WEBHOOK_SECRET> ---

  app.post("/api/telegram/webhook/:secret", async (request, reply) => {
    const { secret } = request.params as { secret: string };
    if (!bot || !options.telegramWebhookSecret || !sameSecret(secret, options.telegramWebhookSecret)) {
      return reply.code(404).send({ error: "not found" });
    }
    // Answer the platform at once; the agent replies through the Bot API when it's done.
    const task = handleUpdate(request.body as TelegramUpdate, { agent, bot, log: request.log }).catch(
      (error) => request.log.error({ err: error }, "telegram update failed"),
    );
    options.onBackgroundTask?.(task);
    return { ok: true };
  });

  if (options.staticDir && existsSync(join(options.staticDir, "index.html"))) {
    await app.register(fastifyStatic, { root: options.staticDir });
  }

  return app;
}
