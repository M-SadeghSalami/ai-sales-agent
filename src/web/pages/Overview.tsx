import { LEAD_STATUSES } from "../../core/types.js";
import { ChannelBadge, Empty, StatusBadge } from "../components/bits.js";
import {
  DELIVERY_LABELS,
  EVENT_LABELS,
  formatNumber,
  formatPercent,
  LEAD_LABELS,
  plural,
  TOOL_LABELS,
  timeAgo,
} from "../format.js";
import { useApi, usePolling } from "../hooks.js";

export function Overview() {
  const api = useApi();
  const { data } = usePolling(async () => {
    const [stats, conversations, events] = await Promise.all([
      api.stats(),
      api.conversations(),
      api.events(),
    ]);
    return { stats, conversations, events };
  }, "overview");
  if (!data) return <div className="loading">Loading…</div>;
  const { stats, conversations, events } = data;
  const toolEntries = Object.entries(stats.toolCalls).sort((a, b) => b[1] - a[1]);
  const maxTool = Math.max(1, ...toolEntries.map(([, n]) => n));
  const maxLead = Math.max(1, ...LEAD_STATUSES.map((s) => stats.leadsByStatus[s]));

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Overview</h1>
          <p>The agent's work across every channel: website, Telegram and Bale.</p>
        </div>
      </header>

      <section className="kpis">
        <div className="kpi">
          <span className="kpi-label">Conversations</span>
          <strong>{formatNumber(stats.conversations)}</strong>
          <span className="kpi-note">{formatNumber(stats.openConversations)} open</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Handled without a teammate</span>
          <strong>{formatPercent(stats.automationRate)}</strong>
          <span className="kpi-note">{plural(stats.agentReplies, "agent reply", "agent replies")}</span>
        </div>
        <div className={`kpi${stats.waitingForHuman > 0 ? " attention" : ""}`}>
          <span className="kpi-label">Waiting for a teammate</span>
          <strong>{formatNumber(stats.waitingForHuman)}</strong>
          <span className="kpi-note">{plural(stats.humanReplies, "teammate reply", "teammate replies")}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Sales leads</span>
          <strong>{formatNumber(stats.leads)}</strong>
          <span className="kpi-note">{formatNumber(stats.leadsByStatus.new)} new</span>
        </div>
      </section>

      <div className="grid-2">
        <section className="card">
          <h2>Tools the agent used</h2>
          {toolEntries.length === 0 ? (
            <Empty>No tools used yet.</Empty>
          ) : (
            <ul className="bars">
              {toolEntries.map(([name, n]) => (
                <li key={name}>
                  <span className="bar-label">{TOOL_LABELS[name] ?? name}</span>
                  <span className="bar-track">
                    <span className="bar-fill" style={{ width: `${(n / maxTool) * 100}%` }} />
                  </span>
                  <span className="bar-value">{formatNumber(n)}</span>
                </li>
              ))}
            </ul>
          )}
          {stats.failedToolCalls > 0 && (
            <p className="muted small">
              {plural(stats.failedToolCalls, "call")} returned an error, and the agent corrected its input.
            </p>
          )}
        </section>

        <section className="card">
          <h2>Sales funnel</h2>
          <ul className="bars funnel">
            {LEAD_STATUSES.map((s) => (
              <li key={s}>
                <span className="bar-label">{LEAD_LABELS[s]}</span>
                <span className="bar-track">
                  {stats.leadsByStatus[s] > 0 && (
                    <span
                      className={`bar-fill lead-${s}`}
                      style={{ width: `${(stats.leadsByStatus[s] / maxLead) * 100}%` }}
                    />
                  )}
                </span>
                <span className="bar-value">{formatNumber(stats.leadsByStatus[s])}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <div className="grid-2">
        <section className="card">
          <h2>Latest conversations</h2>
          {conversations.length === 0 ? (
            <Empty>No conversations yet. Start one in the Agent playground.</Empty>
          ) : (
            <ul className="rows">
              {conversations.slice(0, 6).map((c) => (
                <li key={c.id}>
                  <a href={`#/conversations/${c.id}`} className="row-link">
                    <span className="row-main">
                      <bdi className="row-title">{c.customerName ?? "Unnamed customer"}</bdi>
                      <span className="row-sub">{c.lastMessage}</span>
                    </span>
                    <span className="row-side">
                      <ChannelBadge channel={c.channel} />
                      <StatusBadge status={c.status} />
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card">
          <h2>Events and webhooks</h2>
          <p className="muted small">Every event goes to n8n or your CRM with an HMAC signature.</p>
          {events.length === 0 ? (
            <Empty>No events yet.</Empty>
          ) : (
            <ul className="rows events">
              {events.slice(0, 7).map((r) => (
                <li key={r.event.id}>
                  <span className="event-type">{EVENT_LABELS[r.event.type] ?? r.event.type}</span>
                  <code>{r.event.type}</code>
                  <span className={`delivery delivery-${r.delivery}`}>{DELIVERY_LABELS[r.delivery]}</span>
                  <time>{timeAgo(r.event.createdAt)}</time>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
