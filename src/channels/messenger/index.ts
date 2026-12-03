import path from "node:path";
import type { MessengerId } from "../../core/types.js";
import type { Store } from "../../store/db.js";
import { DiscordTransport } from "./discord.js";
import { SlackTransport } from "./slack.js";
import { TelegramTransport } from "./telegram.js";
import type { MessengerTransport } from "./transport.js";
import { WhatsAppTransport, type WhatsAppOptions } from "./whatsapp.js";

/** 每个平台要填的凭据（界面的输入框也按这个来）。WhatsApp 不填凭据：扫码关联，登录态在本机的目录里 */
export const MESSENGER_FIELDS: Readonly<Record<MessengerId, readonly string[]>> = {
  telegram: ["token"],
  slack: ["botToken", "appToken"],
  discord: ["token"],
  whatsapp: [],
};

/** Telegram 长轮询收到哪了：存在 KV 里，重启后接着收；换了机器人要清掉 */
export const telegramOffsetKey = (botId: string) => `telegram-offset:${botId}`;

/** WhatsApp 的登录态目录：<dataDir>/whatsapp/<账号 key>/ */
export const whatsappAuthDir = (dataDir: string, key: string) => path.join(dataDir, "whatsapp", key);

export function createTransport(id: MessengerId, botId: string, credentials: Record<string, string>, store: Store, whatsapp?: WhatsAppOptions): MessengerTransport {
  switch (id) {
    case "whatsapp":
      if (!whatsapp) throw new Error("whatsapp: missing the login state directory");
      return new WhatsAppTransport(whatsapp);
    case "telegram":
      return new TelegramTransport(credentials.token, {
        offset: {
          get: () => Number(store.getKV(telegramOffsetKey(botId)) ?? 0) || 0,
          set: (n) => store.setKV(telegramOffsetKey(botId), String(n)),
        },
      });
    case "slack":
      return new SlackTransport(credentials.botToken, credentials.appToken);
    case "discord":
      return new DiscordTransport(credentials.token);
  }
}
