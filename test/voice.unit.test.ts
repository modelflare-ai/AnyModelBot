/**
 * 语音消息转文字：挑模型、请求的样子、各种转不了的情况，以及转好的文字怎么进消息。
 * 转写服务是假的 fetch；没有调过真实接口。
 */
import { describe, expect, it } from "vitest";
import { messengerParts } from "../src/channels/messenger/channel.js";
import { discordMessage } from "../src/channels/messenger/discord.js";
import { slackMessage } from "../src/channels/messenger/slack.js";
import { telegramMessage } from "../src/channels/messenger/telegram.js";
import { MAX_VOICE_BYTES, VoiceError, VoiceTranscriber, isTranscriptionModel, pickTranscriptionModels, voiceFileName, type VoiceSource } from "../src/channels/voice.js";
import { eventText } from "../src/core/types.js";
import { messengerEvent } from "./helpers.js";

const MF: VoiceSource = { baseUrl: "https://mf.test/v1", key: "sk-bot", headers: { "x-app": "amb" }, discover: true };
const OPENAI: VoiceSource = { baseUrl: "https://api.openai.test/v1", key: "sk-openai", discover: false };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** 假的转写服务：记下每次请求，按模型名决定怎么答 */
function service(opts: { models?: string[]; answer?: (model: string, url: string) => Response } = {}) {
  const calls: Array<{ url: string; auth: string; model?: string; file?: { name: string; type: string; size: number }; format?: string; headers: Record<string, string> }> = [];
  const fetchImpl = (async (input: any, init: any = {}) => {
    const url = String(input);
    const headers = (init.headers ?? {}) as Record<string, string>;
    if (url.includes("/models")) {
      calls.push({ url, auth: headers.Authorization, headers });
      return json(200, { data: (opts.models ?? []).map((id) => ({ id })) });
    }
    const form = init.body as FormData;
    const file = form.get("file") as File;
    const model = String(form.get("model"));
    calls.push({ url, auth: headers.Authorization, model, file: { name: file.name, type: file.type, size: file.size }, format: String(form.get("response_format")), headers });
    return opts.answer ? opts.answer(model, url) : json(200, { text: " olá, tudo bem? " });
  }) as typeof fetch;
  return { calls, fetchImpl };
}
const audio = Buffer.from("OggS-fake-audio");

describe("挑转写模型", () => {
  it("只要转写模型；说话人分离的不要；准确的在前，同一档里不带日期的在前", () => {
    expect(isTranscriptionModel("whisper-1")).toBe(true);
    expect(isTranscriptionModel("gpt-4o-transcribe")).toBe(true);
    expect(isTranscriptionModel("gpt-4o-transcribe-diarize")).toBe(false);
    expect(isTranscriptionModel("gpt-4o")).toBe(false);
    expect(isTranscriptionModel("tts-1")).toBe(false);
    expect(pickTranscriptionModels(["gpt-5", "whisper-1", "gpt-4o-mini-transcribe", "gpt-4o-transcribe-2025-03-20", "gpt-4o-transcribe", "groq/whisper-large-v3-turbo", "groq/whisper-large-v3", "gpt-4o-transcribe-diarize"])).toEqual([
      "gpt-4o-transcribe",
      "gpt-4o-transcribe-2025-03-20",
      "gpt-4o-mini-transcribe",
      "groq/whisper-large-v3",
      "groq/whisper-large-v3-turbo",
      "whisper-1",
    ]);
  });

  it("上传用的文件名跟着格式走；认不出来的按 OGG（Telegram 和 WhatsApp 的语音）", () => {
    expect(voiceFileName("audio/ogg; codecs=opus")).toEqual({ name: "voice.ogg", type: "audio/ogg" });
    expect(voiceFileName("audio/mp4")).toEqual({ name: "voice.m4a", type: "audio/mp4" });
    expect(voiceFileName("audio/mpeg")).toEqual({ name: "voice.mp3", type: "audio/mpeg" });
    expect(voiceFileName(undefined)).toEqual({ name: "voice.ogg", type: "audio/ogg" });
    expect(voiceFileName("application/x-unknown")).toEqual({ name: "voice.ogg", type: "audio/ogg" });
  });
});

describe("转写", () => {
  it("Modelflare：先看这把 Key 能用哪些模型，用最准的那个；带上机器人的 Key 和应用的请求头；结果去掉首尾空白", async () => {
    const s = service({ models: ["gpt-5", "whisper-1", "gpt-4o-transcribe"] });
    const v = new VoiceTranscriber({ sources: () => [MF], fetchImpl: s.fetchImpl });
    expect(v.available("b")).toBe(true);
    expect(await v.transcribe("b", audio, "audio/ogg; codecs=opus")).toBe("olá, tudo bem?");
    expect(s.calls[0]).toMatchObject({ url: "https://mf.test/v1/models?scope=authorized", auth: "Bearer sk-bot" });
    expect(s.calls[1]).toMatchObject({ url: "https://mf.test/v1/audio/transcriptions", auth: "Bearer sk-bot", model: "gpt-4o-transcribe", format: "json", file: { name: "voice.ogg", type: "audio/ogg", size: audio.length } });
    expect(s.calls[1].headers["x-app"]).toBe("amb");
    // 模型列表记十分钟：第二条语音不再列
    await v.transcribe("b", audio);
    expect(s.calls.filter((c) => c.url.includes("/models"))).toHaveLength(1);
  });

  it("挑中的模型被平台拒绝（没开通）：换下一个", async () => {
    const s = service({ models: ["whisper-1", "gpt-4o-transcribe"], answer: (model) => (model === "gpt-4o-transcribe" ? json(403, { error: { message: "model not enabled" } }) : json(200, { text: "oi" })) });
    const v = new VoiceTranscriber({ sources: () => [MF], fetchImpl: s.fetchImpl });
    expect(await v.transcribe("b", audio)).toBe("oi");
    expect(s.calls.filter((c) => c.model).map((c) => c.model)).toEqual(["gpt-4o-transcribe", "whisper-1"]);
  });

  it("服务出错、限流：换模型也没用，直接说原因", async () => {
    for (const status of [500, 429]) {
      const s = service({ models: ["whisper-1", "gpt-4o-transcribe"], answer: () => json(status, { error: { message: "upstream busy" } }) });
      const v = new VoiceTranscriber({ sources: () => [MF], fetchImpl: s.fetchImpl });
      await expect(v.transcribe("b", audio)).rejects.toThrow(/upstream busy/);
      expect(s.calls.filter((c) => c.model)).toHaveLength(1);
    }
  });

  it("没连 Modelflare、也没填 OpenAI 的 Key：说明要怎么办；这把 Key 没有转写模型：也说清楚", async () => {
    const none = new VoiceTranscriber({ sources: () => [], fetchImpl: service().fetchImpl });
    expect(none.available("b")).toBe(false);
    await expect(none.transcribe("b", audio)).rejects.toThrow(VoiceError);
    await expect(none.transcribe("b", audio)).rejects.toThrow(/Modelflare/);
    const s = service({ models: ["gpt-5", "claude-opus"] });
    const noModel = new VoiceTranscriber({ sources: () => [MF], fetchImpl: s.fetchImpl });
    await expect(noModel.transcribe("b", audio)).rejects.toThrow(VoiceError);
    expect(s.calls.filter((c) => c.model)).toHaveLength(0);
  });

  it("OpenAI 直连：不列模型，用固定的几个；Modelflare 列不出模型时接着用它", async () => {
    const s = service({ answer: (_m, url) => (url.startsWith("https://mf.test") ? json(500, {}) : json(200, { text: "hello" })) });
    const failingList = (async (input: any, init: any) => (String(input).startsWith("https://mf.test") && String(input).includes("/models") ? json(502, {}) : s.fetchImpl(input, init))) as typeof fetch;
    const v = new VoiceTranscriber({ sources: () => [MF, OPENAI], fetchImpl: failingList });
    expect(await v.transcribe("b", audio)).toBe("hello");
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]).toMatchObject({ url: "https://api.openai.test/v1/audio/transcriptions", auth: "Bearer sk-openai", model: "gpt-4o-transcribe" });
  });

  it("没人说话（模型给空的）、空文件、超过 25 MB：都不算转成功", async () => {
    const s = service({ models: ["whisper-1"], answer: () => json(200, { text: "  " }) });
    const v = new VoiceTranscriber({ sources: () => [MF], fetchImpl: s.fetchImpl });
    await expect(v.transcribe("b", audio)).rejects.toThrow(VoiceError);
    await expect(v.transcribe("b", Buffer.alloc(0))).rejects.toThrow(VoiceError);
    const before = s.calls.length;
    await expect(v.transcribe("b", Buffer.alloc(MAX_VOICE_BYTES + 1))).rejects.toThrow(/25/);
    expect(s.calls.length).toBe(before);
  });
});

describe("语音进消息", () => {
  it("转好的文字就是对方说的话；没转成的写明原因；没有转写时还是 [语音]", () => {
    const ok = { type: "voice" as const, download: async () => audio };
    const bad = { type: "voice" as const, download: async () => audio };
    const plain = { type: "voice" as const, download: async () => audio };
    const m = messengerEvent("", { files: [ok, bad, plain] });
    const parts = messengerParts(m, new Map<any, any>([[ok, { transcript: "me lembra de pagar o boleto amanhã" }], [bad, new Error("upstream busy")]]));
    expect(parts).toEqual([{ type: "voice", transcript: "me lembra de pagar o boleto amanhã" }, { type: "voice", error: "upstream busy" }, { type: "voice" }]);
    const text = eventText({ parts } as never);
    expect(text).toContain("me lembra de pagar o boleto amanhã");
    expect(text).toContain("upstream busy");
  });
});

describe("各平台的语音消息", () => {
  const noDownload = async () => Buffer.alloc(0);

  it("Telegram 的语音带格式；发来的音频文件还是文件", () => {
    const base = { message_id: 1, chat: { id: 42, type: "private" }, from: { id: 1, first_name: "Ana" } };
    expect(telegramMessage({ message: { ...base, voice: { file_id: "v1", mime_type: "audio/ogg" } } }, noDownload)!.files).toMatchObject([{ type: "voice", mime: "audio/ogg" }]);
    expect(telegramMessage({ message: { ...base, audio: { file_id: "a1", file_name: "musica.mp3" } } }, noDownload)!.files).toMatchObject([{ type: "file", name: "musica.mp3" }]);
  });

  it("Discord 的语音消息（带波形的音频）认成语音；普通音频附件还是文件", () => {
    const base = { id: "1", channel_id: "c", author: { id: "u", username: "ana" } };
    const voice = discordMessage({ ...base, flags: 8192, attachments: [{ url: "https://cdn.test/voice-message.ogg", filename: "voice-message.ogg", content_type: "audio/ogg", waveform: "AAAA", duration_secs: 3 }] }, noDownload)!;
    expect(voice.files).toMatchObject([{ type: "voice", mime: "audio/ogg" }]);
    const song = discordMessage({ ...base, attachments: [{ url: "https://cdn.test/a.mp3", filename: "a.mp3", content_type: "audio/mpeg" }] }, noDownload)!;
    expect(song.files).toMatchObject([{ type: "file", name: "a.mp3" }]);
  });

  it("Slack 的语音片段认成语音；上传的音频文件还是文件", () => {
    const base = { type: "message", subtype: "file_share", user: "U1", channel: "D1", channel_type: "im", ts: "1.2" };
    const clip = slackMessage({ ...base, files: [{ url_private: "https://files.test/clip.webm", subtype: "slack_audio", mimetype: "audio/webm", name: "audio_message.webm" }] }, noDownload)!;
    expect(clip.files).toMatchObject([{ type: "voice", mime: "audio/webm" }]);
    const song = slackMessage({ ...base, files: [{ url_private: "https://files.test/a.mp3", mimetype: "audio/mpeg", name: "a.mp3" }] }, noDownload)!;
    expect(song.files).toMatchObject([{ type: "file", name: "a.mp3" }]);
  });
});
