import { useEffect, useRef, useState } from "react";
import type { Message } from "../../core/types.js";
import { Empty, RichText, ToolCard } from "../components/bits.js";
import { BotIcon, ResetIcon, SendIcon } from "../components/icons.js";
import { useApi } from "../hooks.js";

const SUGGESTIONS = [
  "Do you have wireless headphones under $150?",
  "Where is order AS-10235? My number is (202) 555-0162",
  "I'd like to buy the W3 smartwatch. I'm Rob Carter, 202-555-0176",
  "Can I talk to a real person?",
];

interface ChatLine {
  id: number;
  role: "customer" | "agent" | "human";
  text: string;
}

const newSession = () => `play-${globalThis.crypto.randomUUID().slice(0, 18)}`;

export function Playground() {
  const api = useApi();
  const [session, setSession] = useState(newSession);
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [conversationId, setConversationId] = useState<number | null>(null);
  const [status, setStatus] = useState<string>("bot");
  const [tools, setTools] = useState<Message[]>([]);
  const bottom = useRef<HTMLDivElement>(null);
  const lastId = useRef(0);
  const lineCount = lines.length;

  useEffect(() => {
    if (lineCount > 0) bottom.current?.scrollIntoView({ block: "end" });
  }, [lineCount]);

  // While a teammate has the chat, the widget polls for their replies.
  useEffect(() => {
    if (status !== "human") return;
    const timer = setInterval(async () => {
      const poll = await api.chatMessages(session, lastId.current);
      setStatus(poll.status);
      const fresh = poll.messages.filter((m) => m.role === "human");
      if (poll.messages.length) lastId.current = Math.max(...poll.messages.map((m) => m.id));
      if (fresh.length)
        setLines((l) => [...l, ...fresh.map((m) => ({ id: m.id, role: "human" as const, text: m.text }))]);
    }, 3000);
    return () => clearInterval(timer);
  }, [api, session, status]);

  async function send(text: string) {
    const clean = text.trim();
    if (!clean || busy) return;
    setDraft("");
    setBusy(true);
    setLines((l) => [...l, { id: Date.now(), role: "customer", text: clean }]);
    try {
      const result = await api.chat(session, clean);
      setConversationId(result.conversationId);
      setStatus(result.status);
      const reply = result.reply;
      if (reply) setLines((l) => [...l, { id: Date.now() + 1, role: "agent", text: reply }]);
      const detail = await api.conversation(result.conversationId).catch(() => null);
      if (detail) {
        setTools(detail.messages.filter((m) => m.role === "tool"));
        lastId.current = Math.max(0, ...detail.messages.map((m) => m.id));
      }
    } catch (error) {
      setLines((l) => [
        ...l,
        {
          id: Date.now() + 2,
          role: "agent",
          text: `Error: ${error instanceof Error ? error.message : String(error)}`,
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  function restart() {
    setSession(newSession());
    setLines([]);
    setTools([]);
    setConversationId(null);
    setStatus("bot");
    lastId.current = 0;
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Agent playground</h1>
          <p>
            Write as a customer. On the right you can see which tools the agent called for each reply, and
            with what input.
          </p>
        </div>
        <button type="button" className="btn ghost" onClick={restart}>
          <ResetIcon /> New conversation
        </button>
      </header>
      <div className="playground">
        <section className="phone">
          <div className="phone-head">
            <span className="avatar bot">
              <BotIcon />
            </span>
            <div>
              <strong>Shop assistant</strong>
              <span className="muted small">{status === "human" ? "A teammate is replying" : "Online"}</span>
            </div>
          </div>
          <div className="phone-body">
            {lines.length === 0 && (
              <div className="suggestions">
                <p className="muted">Try one of these:</p>
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" className="suggestion" onClick={() => send(s)}>
                    {s}
                  </button>
                ))}
              </div>
            )}
            {lines.map((line) => (
              <div key={line.id} className={`msg msg-${line.role}`} dir="auto">
                {line.role === "human" && <span className="msg-who">Support teammate</span>}
                <RichText text={line.text} />
              </div>
            ))}
            {busy && (
              <div className="msg msg-agent typing" role="status" aria-label="Typing">
                <span />
                <span />
                <span />
              </div>
            )}
            <div ref={bottom} />
          </div>
          <form
            className="phone-input"
            onSubmit={(e) => {
              e.preventDefault();
              void send(draft);
            }}
          >
            <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Type a message…" />
            <button
              type="submit"
              className="btn primary icon"
              disabled={busy || !draft.trim()}
              aria-label="Send"
            >
              <SendIcon />
            </button>
          </form>
        </section>
        <section className="card backstage">
          <h2>Behind the scenes</h2>
          <p className="muted small">
            The tools return real data (prices, stock, order status), and the agent answers only from it.
            Click a card to see its input and output.
          </p>
          {tools.length === 0 ? (
            <Empty>No tools called yet.</Empty>
          ) : (
            <div className="transcript">
              {tools.map((m) => (
                <ToolCard key={m.id} message={m} />
              ))}
            </div>
          )}
          {conversationId && (
            <a className="link" href={`#/conversations/${conversationId}`}>
              See the whole conversation in the dashboard →
            </a>
          )}
        </section>
      </div>
    </div>
  );
}
