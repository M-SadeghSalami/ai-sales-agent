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
          <h1>سرنخ‌های فروش</h1>
          <p>
            ایجنت وقتی مشتری قصد خرید دارد، نام و شماره را می‌گیرد و این‌جا ثبت می‌کند. هر تغییر وضعیت به وبهوک
            (n8n یا CRM) هم می‌رود.
          </p>
        </div>
      </header>
      {data && data.length === 0 && (
        <Empty>هنوز سرنخی ثبت نشده است. در «آزمایش ایجنت» بنویسید «می‌خواهم بخرم» و نام و شماره بدهید.</Empty>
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
                  <p className="lead-interest">{lead.interest}</p>
                  {lead.notes && <p className="lead-notes">{lead.notes}</p>}
                  <div className="lead-phone" dir="ltr">
                    {lead.phone}
                  </div>
                  <div className="lead-foot">
                    <time>{timeAgo(lead.createdAt)}</time>
                    {lead.conversationId && <a href={`#/conversations/${lead.conversationId}`}>گفت‌وگو</a>}
                  </div>
                  <select
                    value={lead.status}
                    onChange={(e) => move(lead.id, e.target.value as LeadStatus)}
                    aria-label="تغییر وضعیت"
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
