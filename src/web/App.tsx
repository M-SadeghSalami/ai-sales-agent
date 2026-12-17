import { useEffect, useState } from "react";
import { type Api, type Health, saveApiKey } from "./api.js";
import {
  ChatIcon,
  FunnelIcon,
  GithubIcon,
  MoonIcon,
  OverviewIcon,
  ResetIcon,
  SparkIcon,
  SunIcon,
} from "./components/icons.js";
import { ApiContext, useHashRoute } from "./hooks.js";
import { Conversations } from "./pages/Conversations.js";
import { Leads } from "./pages/Leads.js";
import { Overview } from "./pages/Overview.js";
import { Playground } from "./pages/Playground.js";
import { savedTheme, saveTheme, systemTheme, type Theme } from "./theme.js";

const NAV = [
  { path: "", label: "نمای کلی", icon: <OverviewIcon /> },
  { path: "conversations", label: "گفت‌وگوها", icon: <ChatIcon /> },
  { path: "leads", label: "سرنخ‌های فروش", icon: <FunnelIcon /> },
  { path: "playground", label: "آزمایش ایجنت", icon: <SparkIcon /> },
];

const REPO = "https://github.com/M-SadeghSalami/ai-sales-agent";

export function App({ api }: { api: Api }) {
  const route = useHashRoute();
  const [health, setHealth] = useState<Health | null>(null);
  const [needsKey, setNeedsKey] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [theme, setTheme] = useState<Theme>(() => savedTheme() ?? systemTheme());

  useEffect(() => {
    api.onAuthRequired = () => setNeedsKey(true);
    api.health().then(setHealth, () => setHealth(null));
  }, [api]);

  const page = route[0] ?? "";
  const selected = route[0] === "conversations" && route[1] ? Number(route[1]) : null;

  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    saveTheme(next);
    setTheme(next);
  }

  async function resetDemo() {
    await api.reset?.();
    setGeneration((g) => g + 1);
    window.location.hash = "#/";
  }

  return (
    <ApiContext.Provider value={api}>
      <div className="shell">
        <aside className="sidebar">
          <div className="brand">
            <span className="logo">AI</span>
            <div>
              <strong>ایجنت فروش</strong>
              <span>پنل CRM و پشتیبانی</span>
            </div>
          </div>
          <nav>
            {NAV.map((item) => (
              <a key={item.path} href={`#/${item.path}`} className={page === item.path ? "active" : ""}>
                {item.icon}
                {item.label}
              </a>
            ))}
          </nav>
          <div className="sidebar-foot">
            {health && (
              <div className="model">
                <span className="muted small">مدل زبانی</span>
                <bdi>{health.model}</bdi>
                <span className="channels">
                  وب‌سایت{health.channels.telegram ? " · تلگرام" : ""}
                  {health.channels.bale ? " · بله" : ""}
                </span>
              </div>
            )}
            <button type="button" className="theme-toggle" onClick={toggleTheme}>
              {theme === "dark" ? <SunIcon /> : <MoonIcon />}
              {theme === "dark" ? "حالت روشن" : "حالت تیره"}
            </button>
            <a className="repo" href={REPO} target="_blank" rel="noreferrer">
              <GithubIcon /> کد پروژه در GitHub
            </a>
          </div>
        </aside>

        <main className="main" key={generation}>
          {api.demo && (
            <div className="demo-banner">
              <span>
                <strong>نسخه‌ی نمایشی:</strong> همه‌چیز داخل مرورگر شما اجرا می‌شود، با ایجنت قاعده‌محور (بدون مدل
                زبانی) و داده‌ی ساختگی. نسخه‌ی کامل با Claude یا هر مدل سازگار با OpenAI روی سرور اجرا می‌شود.
              </span>
              <button type="button" className="btn ghost small" onClick={resetDemo}>
                <ResetIcon /> از نو
              </button>
            </div>
          )}
          {page === "conversations" ? (
            <Conversations selectedId={selected} />
          ) : page === "leads" ? (
            <Leads />
          ) : page === "playground" ? (
            <Playground />
          ) : (
            <Overview />
          )}
        </main>
      </div>
      {needsKey && <KeyDialog onDone={() => window.location.reload()} />}
    </ApiContext.Provider>
  );
}

function KeyDialog({ onDone }: { onDone: () => void }) {
  const [key, setKey] = useState("");
  return (
    <div className="overlay">
      <form
        className="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          saveApiKey(key.trim());
          onDone();
        }}
      >
        <h2>کلید دسترسی پنل</h2>
        <p className="muted">
          این سرور با API_KEY محافظت می‌شود. کلید را وارد کنید؛ در همین مرورگر ذخیره می‌شود.
        </p>
        <input value={key} onChange={(e) => setKey(e.target.value)} dir="ltr" placeholder="API_KEY" />
        <button type="submit" className="btn primary" disabled={!key.trim()}>
          ورود
        </button>
      </form>
    </div>
  );
}
