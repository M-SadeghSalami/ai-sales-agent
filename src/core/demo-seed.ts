import type { SalesAgent } from "./agent.js";
import type { Channel } from "./types.js";

// Sample chats for the demo and for screenshots. They are fictional customers; the replies,
// tool calls, leads and handoffs come from actually running each message through the agent.
export const DEMO_CHATS: Array<{ channel: Channel; externalId: string; name: string; messages: string[] }> = [
  {
    channel: "web",
    externalId: "demo-web-1",
    name: "Sarah Miller",
    messages: [
      "Hi, do you have wireless headphones under $150?",
      "I'd like to buy the H7. I'm Sarah Miller, my number is (202) 555-0187.",
    ],
  },
  {
    channel: "telegram",
    externalId: "demo-tg-1",
    name: "Alex Chen",
    messages: ["Hi, where is my order AS-10234?", "202-555-0143"],
  },
  {
    channel: "bale",
    externalId: "demo-bale-1",
    name: "Maria Lopez",
    messages: ["Do you have a USB-C charging cable?", "Can I talk to a real person?"],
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
