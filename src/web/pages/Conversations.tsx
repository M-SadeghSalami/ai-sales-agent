import { useEffect, useRef, useState } from "react";
import type { ConversationStatus } from "../../core/types.js";
import { ChannelBadge, Empty, StatusBadge, Transcript } from "../components/bits.js";
import { SendIcon } from "../components/icons.js";
import { initials, LEAD_LABELS, timeAgo } from "../format.js";
import { useApi, usePolling } from "../hooks.js";

const FILTERS: Array<{ value: ConversationStatus | "all"; label: string }> = [
  { value: "all", label: "All" },
  { value: "human", label: "Waiting" },
  { value: "bot", label: "With agent" },
  { value: "closed", label: "Closed" },
];

export function Conversations({ selectedId }: { selectedId: number | null }) {
  const api = useApi();
  const [filter, setFilter] = useState<ConversationStatus | "all">("all");
  const list = usePolling(() => api.conversations(filter === "all" ? undefined : filter), `list-${filter}`);
  const listRef = useRef<HTMLUListElement>(null);
  const loaded = Boolean(list.data);

  // Opened from a link (a lead card, the overview): bring the selected chat into view in the list.
  useEffect(() => {
    if (loaded && selectedId) {
      listRef.current?.querySelector(`[data-id="${selectedId}"]`)?.scrollIntoView({ block: "nearest" });
    }
  }, [loaded, selectedId]);

  return (
    <div className="page conversations-page">
      <header className="page-head">
        <div>
          <h1>Conversations</h1>
          <p>Every customer message, every tool the agent called and every teammate reply, in order.</p>
        </div>
      </header>
      <div className="split">
        <aside className="card list-pane">
          <div className="chips">
            {FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                className={`chip${filter === f.value ? " active" : ""}`}
                onClick={() => setFilter(f.value)}
              >
                {f.label}
              </button>
            ))}
          </div>
          {list.data?.length === 0 && <Empty>No conversations with this status.</Empty>}
          <ul className="conversation-list" ref={listRef}>
            {list.data?.map((c) => (
              <li key={c.id} data-id={c.id}>
                <a
                  href={`#/conversations/${c.id}`}
                  className={`conversation-item${c.id === selectedId ? " selected" : ""}`}
                >
                  <span className="avatar">{initials(c.customerName)}</span>
                  <span className="item-main">
                    <span className="item-top">
                      <bdi className="item-name">{c.customerName ?? "Unnamed customer"}</bdi>
                      <time>{timeAgo(c.lastMessageAt ?? c.updatedAt)}</time>
                    </span>
                    <span className="item-last" dir="auto">
                      {c.lastMessage}
                    </span>
                    <span className="item-badges">
                      <ChannelBadge channel={c.channel} />
                      <StatusBadge status={c.status} />
                    </span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </aside>
        <section className="card detail-pane">
          {selectedId ? (
            <ConversationDetail id={selectedId} onChange={list.refresh} />
          ) : (
            <Empty>Select a conversation from the list.</Empty>
          )}
        </section>
      </div>
    </div>
  );
}

function ConversationDetail({ id, onChange }: { id: number; onChange: () => void }) {
  const api = useApi();
  const { data, error, refresh } = usePolling(() => api.conversation(id), `conversation-${id}`, 3000);
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const count = data?.messages.length ?? 0;

  useEffect(() => {
    if (count > 0) bottom.current?.scrollIntoView({ block: "end" });
  }, [count]);

  if (error) return <Empty>{error}</Empty>;
  if (!data) return <div className="loading">Loading…</div>;
  const { conversation, customer, lead } = data;

  async function changeStatus(status: ConversationStatus) {
    await api.setStatus(id, status);
    await refresh();
    onChange();
  }

  async function send(event: React.FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setBusy(true);
    try {
      const result = await api.reply(id, text);
      setDraft("");
      setNotice(result.delivered ? null : result.deliveryError);
      await refresh();
      onChange();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="detail">
      <div className="detail-head">
        <span className="avatar large">{initials(conversation.customerName)}</span>
        <div className="detail-who">
          <bdi className="detail-name">{conversation.customerName ?? "Unnamed customer"}</bdi>
          <span className="detail-sub">
            <ChannelBadge channel={conversation.channel} />
            <StatusBadge status={conversation.status} />
            {customer?.phone && <span className="tel">{customer.phone}</span>}
          </span>
        </div>
        <div className="detail-actions">
          {conversation.status === "bot" && (
            <button type="button" className="btn" onClick={() => changeStatus("human")}>
              Hand to a teammate
            </button>
          )}
          {conversation.status === "human" && (
            <button type="button" className="btn" onClick={() => changeStatus("bot")}>
              Hand back to the agent
            </button>
          )}
          {conversation.status !== "closed" && (
            <button type="button" className="btn ghost" onClick={() => changeStatus("closed")}>
              Close
            </button>
          )}
        </div>
      </div>

      {conversation.status === "human" && conversation.handoffReason && (
        <div className="handoff-note">
          <strong>Waiting for a teammate:</strong> {conversation.handoffReason}
        </div>
      )}
      {lead && (
        <div className="lead-strip">
          <span>Sales lead #{lead.id}</span>
          <bdi>{lead.interest}</bdi>
          <span className={`badge lead-${lead.status}`}>{LEAD_LABELS[lead.status]}</span>
        </div>
      )}

      <div className="transcript-scroll">
        <Transcript messages={data.messages} />
        <div ref={bottom} />
      </div>

      {conversation.status !== "closed" && (
        <form className="composer" onSubmit={send}>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Reply as a teammate… (once you send, the agent stays quiet in this chat)"
            rows={2}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) send(e);
            }}
          />
          <button
            type="submit"
            className="btn primary icon"
            disabled={busy || !draft.trim()}
            aria-label="Send"
          >
            <SendIcon />
          </button>
        </form>
      )}
      {notice && <p className="notice">{notice}</p>}
    </div>
  );
}
