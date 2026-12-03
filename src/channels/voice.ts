/**
 * 语音消息转文字：渠道收到语音（Telegram、WhatsApp 的语音消息）后下载下来，宿主调转写接口（OpenAI 的
 * /v1/audio/transcriptions 那一套），转出来的文字当成对方说的话交给机器人；转不了时把原因写进消息，机器人才能告诉对方。
 * 微信的语音平台自己带转写，不走这里。
 *
 * - 去哪里转：连了 Modelflare 就用这个机器人的 Key 发给 Modelflare；没连但填了 OpenAI 的官方 Key，直接发给 OpenAI。
 *   两个都没有就转不了。自己指定了 OpenAI 兼容模型地址的部署（没有内置网关）发给那个地址。
 *   代理子进程拿不到任何密钥，转写由宿主做。
 * - 用哪个模型：Modelflare 上取这把 Key 真正能用的模型（GET /v1/models?scope=authorized），按准确度挑；
 *   挑中的模型被拒了换下一个。OpenAI 直连用固定的几个。
 * - 语言不指定，由模型自己认（同一个人可能葡语、英语混着说）。
 */
import { logger } from "../log.js";
import { t } from "../i18n/index.js";

const log = logger("voice");

/** 转写接口的文件上限是 25 MB */
export const MAX_VOICE_BYTES = 25 * 1024 * 1024;
const MODELS_CACHE_MS = 10 * 60_000;
/** 一条语音最多试几个模型 */
const MAX_TRIES = 3;
/** OpenAI 直连时依次试的模型 */
const OPENAI_MODELS = ["gpt-4o-transcribe", "gpt-4o-mini-transcribe", "whisper-1"];

/** 一个能转写的去处 */
export interface VoiceSource {
  /** /v1 基址 */
  baseUrl: string;
  key: string;
  headers?: Record<string, string>;
  /** true：先列出这把 Key 能用的模型再挑（Modelflare）；false：用固定的几个（OpenAI 直连） */
  discover: boolean;
}

export interface VoiceOptions {
  /** 这个机器人能用的去处，按优先顺序；一个都没有时返回空数组 */
  sources: (botId: string) => VoiceSource[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** 写进消息里给机器人看的原因（已经是用户的语言） */
export class VoiceError extends Error {}

/** 是不是转写模型（说话人分离的那种输出不是纯文字，不用） */
export function isTranscriptionModel(id: string): boolean {
  return /(^|[-_./])(whisper|transcribe|transcription|asr|stt)([-_./\d]|$)/i.test(id) && !/diariz/i.test(id);
}

/** 准确度排序：数字小的先用。同一档里名字短的在前（不带日期的那个是最新的别名） */
export function transcriptionRank(id: string): number {
  const s = id.toLowerCase();
  if (/gpt-4o-transcribe/.test(s)) return 0;
  if (/gpt-4o-mini-transcribe/.test(s)) return 1;
  if (/whisper-large-v3/.test(s)) return /turbo/.test(s) ? 3 : 2;
  if (/whisper/.test(s)) return 4;
  return 5;
}

export function pickTranscriptionModels(ids: readonly string[]): string[] {
  return ids.filter(isTranscriptionModel).sort((a, b) => transcriptionRank(a) - transcriptionRank(b) || a.length - b.length || a.localeCompare(b));
}

/** 语音的格式 → 上传时的文件名（转写接口按扩展名认格式）。认不出来的按 OGG/Opus：Telegram 和 WhatsApp 的语音消息都是它 */
export function voiceFileName(mime?: string): { name: string; type: string } {
  const m = String(mime ?? "").toLowerCase().split(";")[0].trim();
  const ext: Record<string, string> = {
    "audio/ogg": "ogg",
    "audio/opus": "ogg",
    "application/ogg": "ogg",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/mp4": "m4a",
    "audio/m4a": "m4a",
    "audio/x-m4a": "m4a",
    "audio/aac": "m4a",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/webm": "webm",
    "video/webm": "webm",
    "video/mp4": "mp4",
    "audio/flac": "flac",
  };
  const e = ext[m];
  return e ? { name: `voice.${e}`, type: m } : { name: "voice.ogg", type: "audio/ogg" };
}

export class VoiceTranscriber {
  private models = new Map<string, { at: number; ids: string[] }>();

  constructor(private o: VoiceOptions) {}

  private get fetch(): typeof fetch {
    return this.o.fetchImpl ?? fetch;
  }

  /** 有没有地方能转（界面和日志用；真正转的时候还会再查） */
  available(botId: string): boolean {
    return this.o.sources(botId).length > 0;
  }

  /** 语音 → 文字。转不了抛 VoiceError，message 是给用户看的原因 */
  async transcribe(botId: string, audio: Buffer, mime?: string): Promise<string> {
    if (!audio.length) throw new VoiceError(t("channel.voice_empty"));
    if (audio.length > MAX_VOICE_BYTES) throw new VoiceError(t("channel.too_large", { size: (audio.length / 1048576).toFixed(1), max: Math.round(MAX_VOICE_BYTES / 1048576) }));
    const sources = this.o.sources(botId);
    if (!sources.length) throw new VoiceError(t("channel.voice_no_service"));
    let last: Error | undefined;
    let tried = 0;
    for (const source of sources) {
      let candidates: string[];
      try {
        candidates = source.discover ? await this.modelsOf(source) : OPENAI_MODELS;
      } catch (e) {
        last = e as Error;
        log.warn("listing transcription models failed", { message: last.message.slice(0, 200) });
        continue;
      }
      for (const model of candidates) {
        if (tried >= MAX_TRIES) break;
        tried++;
        try {
          const text = await this.call(source, model, audio, mime);
          // 没说话、只有杂音：模型给空的
          if (!text) throw new VoiceError(t("channel.voice_empty"));
          log.info("voice transcribed", { model, bytes: audio.length, chars: text.length });
          return text;
        } catch (e) {
          if (e instanceof VoiceError) throw e;
          last = e as Error;
          log.warn("transcription failed", { model, message: last.message.slice(0, 200) });
          // 平台明确拒绝这个模型（没开通、不认这个格式）才换下一个；网络问题、限流换模型也没用
          if (!(e as { rejected?: boolean }).rejected) throw new VoiceError(t("channel.voice_failed", { message: last.message.slice(0, 160) }));
        }
      }
    }
    if (!tried && !last) throw new VoiceError(t("channel.voice_no_model"));
    throw new VoiceError(t("channel.voice_failed", { message: (last?.message ?? "").slice(0, 160) }));
  }

  /** 这把 Key 能用的转写模型，按准确度排好（缓存十分钟） */
  private async modelsOf(source: VoiceSource): Promise<string[]> {
    const cacheKey = `${source.baseUrl}\n${source.key}`;
    const hit = this.models.get(cacheKey);
    if (hit && Date.now() - hit.at < MODELS_CACHE_MS) return hit.ids;
    const res = await this.fetch(`${source.baseUrl}/models?scope=authorized`, {
      headers: { Authorization: `Bearer ${source.key}`, ...source.headers },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: unknown }> };
    const ids = pickTranscriptionModels((body.data ?? []).map((m) => String(m?.id ?? "")).filter(Boolean));
    this.models.set(cacheKey, { at: Date.now(), ids });
    return ids;
  }

  private async call(source: VoiceSource, model: string, audio: Buffer, mime?: string): Promise<string> {
    const file = voiceFileName(mime);
    const form = new FormData();
    form.set("model", model);
    form.set("response_format", "json");
    form.set("file", new Blob([new Uint8Array(audio)], { type: file.type }), file.name);
    const res = await this.fetch(`${source.baseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${source.key}`, ...source.headers },
      body: form,
      signal: AbortSignal.timeout(this.o.timeoutMs ?? 120_000),
    });
    if (!res.ok) {
      const detail = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      const err = new Error(detail.error?.message || `HTTP ${res.status}`) as Error & { rejected?: boolean };
      err.rejected = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
      throw err;
    }
    const body = (await res.json().catch(() => ({}))) as { text?: unknown };
    return String(body.text ?? "").trim();
  }
}
