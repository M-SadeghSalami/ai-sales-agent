import type { SalesAgent } from "./agent.js";
import type { Channel } from "./types.js";

// Sample chats for the demo and for screenshots. They are fictional customers; the replies,
// tool calls, leads and handoffs come from actually running each message through the agent.
export const DEMO_CHATS: Array<{ channel: Channel; externalId: string; name: string; messages: string[] }> = [
  {
    channel: "web",
    externalId: "demo-web-1",
    name: "سارا رضایی",
    messages: [
      "سلام، هدفون بی‌سیم زیر ۴ میلیون دارید؟",
      "می‌خوام H7 رو بخرم. اسمم سارا رضایی است، شماره‌ام ۰۹۱۲۱۲۳۴۵۶۷",
    ],
  },
  {
    channel: "telegram",
    externalId: "demo-tg-1",
    name: "علی محمدی",
    messages: ["سلام، سفارش AS-10234 من کجاست؟", "۰۹۳۵۱۲۳۴۵۶۷"],
  },
  {
    channel: "bale",
    externalId: "demo-bale-1",
    name: "مریم احمدی",
    messages: ["کابل شارژ تایپ‌سی دارید؟", "می‌خوام با یک کارشناس صحبت کنم"],
  },
];

export async function seedDemoChats(agent: SalesAgent): Promise<void> {
  for (const chat of DEMO_CHATS) {
    for (const text of chat.messages) {
      await agent.handle({
        channel: chat.channel,
        externalId: chat.externalId,
        customerName: chat.name,
        text,
      });
    }
  }
}
