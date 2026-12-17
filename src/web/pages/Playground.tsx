import { useEffect, useRef, useState } from "react";
import type { Message } from "../../core/types.js";
import { Empty, RichText, ToolCard } from "../components/bits.js";
import { BotIcon, ResetIcon, SendIcon } from "../components/icons.js";
import { useApi } from "../hooks.js";

const SUGGESTIONS = [
  "هدفون بی‌سیم زیر ۴ میلیون دارید؟",
  "سفارش AS-10235 کجاست؟ شماره‌ام ۰۹۱۲۱۲۳۴۵۶۷ است",
  "می‌خوام ساعت هوشمند W3 رو بخرم. اسمم رضا کریمی است، ۰۹۱۲۰۰۰۱۱۲۲",
  "می‌خواهم با یک کارشناس صحبت کنم",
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

  // While a colleague has the chat, the widget polls for their replies.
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
          text: `خطا: ${error instanceof Error ? error.message : String(error)}`,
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
          <h1>آزمایش ایجنت</h1>
          <p>جای مشتری بنویسید. سمت چپ می‌بینید ایجنت برای هر پاسخ کدام ابزار را با چه ورودی‌ای صدا زد.</p>
        </div>
        <button type="button" className="btn ghost" onClick={restart}>
          <ResetIcon /> گفت‌وگوی تازه
        </button>
      </header>
      <div className="playground">
        <section className="phone">
          <div className="phone-head">
            <span className="avatar bot">
              <BotIcon />
            </span>
            <div>
              <strong>دستیار فروشگاه</strong>
              <span className="muted small">
                {status === "human" ? "همکار پشتیبانی پاسخ می‌دهد" : "آنلاین"}
              </span>
            </div>
          </div>
          <div className="phone-body">
            {lines.length === 0 && (
              <div className="suggestions">
                <p className="muted">یکی از این‌ها را امتحان کنید:</p>
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" className="suggestion" onClick={() => send(s)}>
                    {s}
                  </button>
                ))}
              </div>
            )}
            {lines.map((line) => (
              <div key={line.id} className={`msg msg-${line.role}`}>
                {line.role === "human" && <span className="msg-who">همکار پشتیبانی</span>}
                <RichText text={line.text} />
              </div>
            ))}
            {busy && (
              <div className="msg msg-agent typing" role="status" aria-label="در حال نوشتن">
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
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="پیام خود را بنویسید…"
            />
            <button
              type="submit"
              className="btn primary icon"
              disabled={busy || !draft.trim()}
              aria-label="ارسال"
            >
              <SendIcon />
            </button>
          </form>
        </section>
        <section className="card backstage">
          <h2>پشت صحنه</h2>
          <p className="muted small">
            ابزارها داده‌ی واقعی برمی‌گردانند (قیمت، موجودی، وضعیت سفارش) و ایجنت فقط از روی همین‌ها جواب می‌دهد.
            روی هر کارت بزنید تا ورودی و خروجی را ببینید.
          </p>
          {tools.length === 0 ? (
            <Empty>هنوز ابزاری صدا زده نشده است.</Empty>
          ) : (
            <div className="transcript">
              {tools.map((m) => (
                <ToolCard key={m.id} message={m} />
              ))}
            </div>
          )}
          {conversationId && (
            <a className="link" href={`#/conversations/${conversationId}`}>
              دیدن کل گفت‌وگو در پنل ←
            </a>
          )}
        </section>
      </div>
    </div>
  );
}
