import { useState } from "react";
import type { Channel, ConversationStatus, Message } from "../../core/types.js";
import {
  CHANNEL_LABELS,
  formatNumber,
  formatTime,
  STATUS_LABELS,
  TOOL_LABELS,
  toolSummary,
} from "../format.js";
import { BotIcon, BubbleIcon, GlobeIcon, HeadsetIcon, PlaneIcon, ToolIcon } from "./icons.js";

export function ChannelBadge({ channel }: { channel: Channel }) {
  const icon = channel === "web" ? <GlobeIcon /> : channel === "telegram" ? <PlaneIcon /> : <BubbleIcon />;
  return (
    <span className={`badge channel-${channel}`}>
      {icon}
      {CHANNEL_LABELS[channel]}
    </span>
  );
}

export function StatusBadge({ status }: { status: ConversationStatus }) {
  return <span className={`badge status-${status}`}>{STATUS_LABELS[status]}</span>;
}

function Json({ value }: { value: unknown }) {
  return <pre className="json">{JSON.stringify(value, null, 2)}</pre>;
}

/** One tool call in the transcript: what the agent asked for, what came back, how long it took. */
export function ToolCard({ message }: { message: Message }) {
  const [open, setOpen] = useState(false);
  const tool = message.tool;
  if (!tool) return null;
  return (
    <div className={`tool-card${tool.isError ? " error" : ""}`}>
      <button type="button" className="tool-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ToolIcon />
        <span className="tool-name">{TOOL_LABELS[tool.name] ?? tool.name}</span>
        <code>{tool.name}</code>
        <span className="tool-summary">{toolSummary(tool.name, tool.output, tool.isError)}</span>
        <span className="tool-time">{formatNumber(tool.durationMs)} ms</span>
      </button>
      {open && (
        <div className="tool-body">
          <div>
            <span className="label">Input</span>
            <Json value={tool.input} />
          </div>
          <div>
            <span className="label">Output</span>
            <Json value={tool.output} />
          </div>
        </div>
      )}
    </div>
  );
}

const CODE = /([A-Za-z]{2,5}-\d{3,})/;

/** Message text with order and tracking codes (AS-10234, TRK-58213) kept on one line. */
export function RichText({ text }: { text: string }) {
  return text.split(CODE).map((part, i) =>
    i % 2 === 1 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one string never reorder
      <span key={i} className="code">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

export function Bubble({ message }: { message: Message }) {
  const who = message.role === "customer" ? "Customer" : message.role === "agent" ? "Agent" : "Teammate";
  return (
    <div className={`bubble from-${message.role}`}>
      <div className="bubble-meta">
        {message.role === "agent" && <BotIcon />}
        {message.role === "human" && <HeadsetIcon />}
        <span>{who}</span>
        <span className="dot">·</span>
        <time>{formatTime(message.createdAt)}</time>
      </div>
      {/* dir="auto": a customer may write in a right-to-left language. */}
      <div className="bubble-text" dir="auto">
        <RichText text={message.text} />
      </div>
    </div>
  );
}

export function Transcript({ messages }: { messages: Message[] }) {
  return (
    <div className="transcript">
      {messages.map((m) =>
        m.role === "tool" ? <ToolCard key={m.id} message={m} /> : <Bubble key={m.id} message={m} />,
      )}
    </div>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="empty">{children}</div>;
}
