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
  { path: "", label: "Overview", icon: <OverviewIcon /> },
  { path: "conversations", label: "Conversations", icon: <ChatIcon /> },
  { path: "leads", label: "Sales leads", icon: <FunnelIcon /> },
  { path: "playground", label: "Agent playground", icon: <SparkIcon /> },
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
              <strong>AI Sales Agent</strong>
              <span>CRM &amp; support desk</span>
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
                <span className="muted small">Language model</span>
                <strong>{health.model}</strong>
                <span className="channels">
                  Website{health.channels.telegram ? " · Telegram" : ""}
                  {health.channels.bale ? " · Bale" : ""}
                </span>
              </div>
            )}
            <button type="button" className="theme-toggle" onClick={toggleTheme}>
              {theme === "dark" ? <SunIcon /> : <MoonIcon />}
              {theme === "dark" ? "Light mode" : "Dark mode"}
            </button>
            <a className="repo" href={REPO} target="_blank" rel="noreferrer">
              <GithubIcon /> Source code on GitHub
            </a>
          </div>
        </aside>

        <main className="main" key={generation}>
          {api.demo && (
            <div className="demo-banner">
              <span>
                <strong>Demo:</strong> everything runs in your browser, with the rule-based agent (no language
                model) and sample data. The full version runs on a server with Claude or any OpenAI-compatible
                model.
              </span>
              <button type="button" className="btn ghost small" onClick={resetDemo}>
                <ResetIcon /> Reset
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
        <h2>Dashboard key</h2>
        <p className="muted">
          This server is protected with API_KEY. Enter the key; it is saved in this browser.
        </p>
        <input value={key} onChange={(e) => setKey(e.target.value)} placeholder="API_KEY" />
        <button type="submit" className="btn primary" disabled={!key.trim()}>
          Sign in
        </button>
      </form>
    </div>
  );
}
