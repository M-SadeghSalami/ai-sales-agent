import { LEAD_STATUSES, type LeadStatus } from "../../core/types.js";
import { ChannelBadge, Empty } from "../components/bits.js";
import { formatNumber, LEAD_LABELS, timeAgo } from "../format.js";
import { useApi, usePolling } from "../hooks.js";

export function Leads() {
  const api = useApi();
  const { data, refresh } = usePolling(() => api.leads(), "leads");

  async function move(id: number, status: LeadStatus) {
    await api.updateLead(id, { status });
    await refresh();
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Sales leads</h1>
          <p>
            When a customer wants to buy, the agent takes their name and phone number and records the lead
            here. Every status change also goes to the webhook (n8n or your CRM).
          </p>
        </div>
      </header>
      {data && data.length === 0 && (
        <Empty>
          No leads yet. In the Agent playground, write "I'd like to buy the H7" and give a name and number.
        </Empty>
      )}
      <div className="board">
        {LEAD_STATUSES.map((status) => {
          const leads = data?.filter((l) => l.status === status) ?? [];
          return (
            <section key={status} className={`column lead-col-${status}`}>
              <header>
                <span>{LEAD_LABELS[status]}</span>
                <span className="count">{formatNumber(leads.length)}</span>
              </header>
              {leads.map((lead) => (
                <article key={lead.id} className="lead-card">
                  <div className="lead-top">
                    <bdi className="lead-name">{lead.name}</bdi>
                    <ChannelBadge channel={lead.channel} />
                  </div>
                  <p className="lead-interest" dir="auto">
                    {lead.interest}
                  </p>
                  {lead.notes && (
                    <p className="lead-notes" dir="auto">
                      {lead.notes}
                    </p>
                  )}
                  <div className="lead-phone">{lead.phone}</div>
                  <div className="lead-foot">
                    <time>{timeAgo(lead.createdAt)}</time>
                    {lead.conversationId && (
                      <a href={`#/conversations/${lead.conversationId}`}>Conversation</a>
                    )}
                  </div>
                  <select
                    value={lead.status}
                    onChange={(e) => move(lead.id, e.target.value as LeadStatus)}
                    aria-label="Change status"
                  >
                    {LEAD_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {LEAD_LABELS[s]}
                      </option>
                    ))}
                  </select>
                </article>
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}
