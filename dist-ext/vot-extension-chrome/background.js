// Фоновий сервіс-воркер розширення VOT (MV3) з підтримкою чоловічих та жіночих голосів для 3+ людей
const EDGE_VOICES_BY_GENDER = {
  uk: { male: ["uk-UA-OstapNeural"], female: ["uk-UA-PolinaNeural"] },
  en: { male: ["en-US-GuyNeural", "en-US-ChristopherNeural", "en-US-EricNeural"], female: ["en-US-AriaNeural", "en-US-JennyNeural", "en-US-MichelleNeural"] },
  pl: { male: ["pl-PL-MarekNeural"], female: ["pl-PL-ZofiaNeural"] },
  de: { male: ["de-DE-ConradNeural", "de-DE-KillianNeural"], female: ["de-DE-KatjaNeural", "de-DE-AmalaNeural"] },
  fr: { male: ["fr-FR-HenriNeural", "fr-FR-AlainNeural"], female: ["fr-FR-DeniseNeural", "fr-FR-EloiseNeural"] },
  es: { male: ["es-ES-AlvaroNeural"], female: ["es-ES-ElviraNeural"] },
  it: { male: ["it-IT-DiegoNeural"], female: ["it-IT-ElsaNeural", "it-IT-IsabellaNeural"] },
  pt: { male: ["pt-BR-AntonioNeural"], female: ["pt-BR-FranciscaNeural"] },
  cs: { male: ["cs-CZ-AntoninNeural"], female: ["cs-CZ-VlastaNeural"] },
  sk: { male: ["sk-SK-LukasNeural"], female: ["sk-SK-ViktoriaNeural"] },
  bg: { male: ["bg-BG-BorislavNeural"], female: ["bg-BG-KalinaNeural"] },
  ro: { male: ["ro-RO-EmilNeural"], female: ["ro-RO-AlinaNeural"] },
  hu: { male: ["hu-HU-TamasNeural"], female: ["hu-HU-NoemiNeural"] },
  nl: { male: ["nl-NL-MaartenNeural"], female: ["nl-NL-ColetteNeural"] },
  sv: { male: ["sv-SE-MattiasNeural"], female: ["sv-SE-SofieNeural"] },
  da: { male: ["da-DK-JeppeNeural"], female: ["da-DK-ChristelNeural"] },
  fi: { male: ["fi-FI-HarriNeural"], female: ["fi-FI-NooraNeural"] },
  no: { male: ["nb-NO-FinnNeural"], female: ["nb-NO-PernilleNeural"] },
  el: { male: ["el-GR-NestorasNeural"], female: ["el-GR-AthinaNeural"] },
  tr: { male: ["tr-TR-AhmetNeural"], female: ["tr-TR-EmelNeural"] },
  zh: { male: ["zh-CN-YunxiNeural"], female: ["zh-CN-XiaoxiaoNeural"] },
  ja: { male: ["ja-JP-KeitaNeural"], female: ["ja-JP-NanamiNeural"] },
  ko: { male: ["ko-KR-InJoonNeural"], female: ["ko-KR-SunHiNeural"] },
  ar: { male: ["ar-SA-HamedNeural"], female: ["ar-SA-ZariyahNeural"] },
  kk: { male: ["kk-KZ-DauletNeural"], female: ["kk-KZ-AigulNeural"] },
  hi: { male: ["hi-IN-MadhurNeural"], female: ["hi-IN-SwaraNeural"] },
  id: { male: ["id-ID-ArdiNeural"], female: ["id-ID-GadisNeural"] },
  vi: { male: ["vi-VN-NamMinhNeural"], female: ["vi-VN-HoaiMyNeural"] },
  th: { male: ["th-TH-NiwatNeural"], female: ["th-TH-PremwadeeNeural"] },
  he: { male: ["he-IL-AvriNeural"], female: ["he-IL-HilaNeural"] }
};

// Сервер голосів Edge відповідає лише браузеру Edge, а Chrome отримує відмову 403
const IS_EDGE_BROWSER = /Edg\//u.test(navigator.userAgent);
const EDGE_WS_RETRY_DELAY_MS = 30_000;
const EDGE_WS_CONNECT_TIMEOUT_MS = 1500;
// Сторінка чекає на відповідь 4,5 с, тож лишаємо час на запасний голос Google
const EDGE_WS_TOTAL_TIMEOUT_MS = 3600;
let edgeWsBlockedUntil = 0;
let edgeWsLastOpenAt = 0;

// Браузер відкриває з'єднання з одним сервером по черзі, тож зайві лише чекали б і не встигали
const EDGE_WS_MAX_PARALLEL = 2;
let edgeWsActive = 0;
const edgeWsQueue = [];

async function withEdgeWsSlot(task) {
  if (edgeWsActive >= EDGE_WS_MAX_PARALLEL) {
    await new Promise((resolve) => edgeWsQueue.push(resolve));
  } else {
    edgeWsActive++;
  }
  try {
    return await task();
  } finally {
    const next = edgeWsQueue.shift();
    if (next) next();
    else edgeWsActive--;
  }
}

function parseSpeakerDesc(raw) {
  if (typeof raw === "string" && raw.includes(":")) {
    const parts = raw.split(":");
    return {
      gender: parts[0] === "female" || parts[0] === "f" ? "female" : "male",
      genderIndex: Math.max(0, parseInt(parts[1] || "0", 10) || 0)
    };
  }
  const num = Math.max(0, parseInt(String(raw || "0"), 10) || 0);
  return { gender: num % 2 === 1 ? "female" : "male", genderIndex: Math.floor(num / 2) };
}

function uint8ToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8(base64) {
  try {
    const cleaned = String(base64 || "").replace(/[\r\n\s]/g, "");
    const binary = atob(cleaned);
    if (binary.length <= 64) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function extractMp3FromBatchExecute(rawText) {
  if (!rawText || !rawText.includes("jQ1olc")) return null;
  for (const line of String(rawText).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("[[")) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) continue;
      for (const entry of parsed) {
        if (Array.isArray(entry) && entry[0] === "wrb.fr" && entry[1] === "jQ1olc" && typeof entry[2] === "string") {
          const inner = JSON.parse(entry[2]);
          if (Array.isArray(inner) && typeof inner[0] === "string" && inner[0]) {
            const decoded = base64ToUint8(inner[0]);
            if (decoded) return decoded;
          }
        }
      }
    } catch {}
  }
  const regexMatch = /"jQ1olc"\s*,\s*"\[\s*\\"([A-Za-z0-9+/=_\\-]+)\\"/u.exec(rawText);
  if (regexMatch?.[1]) {
    return base64ToUint8(regexMatch[1].replaceAll("\\u003d", "="));
  }
  return null;
}

async function synthGoogleBatchExecuteInWorker(text, targetLang) {
  const rpcUrl = "https://translate.google.com/_/TranslateWebserverUi/data/batchexecute?rpcids=jQ1olc&bl=boq_translate-webserver_20240115.08_p0&hl=uk&soc-app=1&soc-platform=1&soc-device=1&_reqid=106543&rt=c";
  const rpcPayload = [[["jQ1olc", JSON.stringify([text, targetLang, null, "null"]), null, "generic"]]];
  const body = "f.req=" + encodeURIComponent(JSON.stringify(rpcPayload)) + "&";
  const res = await fetch(rpcUrl, {
    method: "POST",
    credentials: "omit",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body
  });
  if (!res.ok) throw new Error("batchexecute status " + res.status);
  const rawText = await res.text();
  const bytes = extractMp3FromBatchExecute(rawText);
  if (!bytes || bytes.byteLength <= 64) throw new Error("empty batchexecute audio");
  return bytes;
}

async function synthGoogleDirectUrlInWorker(url) {
  const res = await fetch(url, { credentials: "omit" });
  if (!res.ok) throw new Error("status " + res.status);
  const buf = await res.arrayBuffer();
  if (buf.byteLength <= 64) throw new Error("too small");
  return new Uint8Array(buf);
}

async function synthChromeGtxInWorker(text, targetLang) {
  const candidates = [
    synthGoogleBatchExecuteInWorker(text, targetLang),
    synthGoogleDirectUrlInWorker(`https://translate.google.com/translate_tts?${new URLSearchParams({ ie: "UTF-8", q: text, tl: targetLang, total: "1", idx: "0", textlen: String(text.length), client: "tw-ob", prev: "input", ttsspeed: "1" }).toString()}`),
    synthGoogleDirectUrlInWorker(`https://clients5.google.com/translate_tts?${new URLSearchParams({ ie: "UTF-8", client: "dict-chrome-ex", tl: targetLang, q: text }).toString()}`),
    synthGoogleDirectUrlInWorker(`https://translate.google.com/translate_tts?${new URLSearchParams({ ie: "UTF-8", tl: targetLang, client: "gtx", q: text }).toString()}`)
  ];
  try {
    return await Promise.any(candidates);
  } catch {
    return null;
  }
}

async function synthEdgeInWorker(text, targetLang, speakerId = 0, speechRate = 1.0) {
  const requestedAt = Date.now();
  return await withEdgeWsSlot(() => requestEdgeVoice(text, targetLang, speakerId, speechRate, requestedAt));
}

async function requestEdgeVoice(text, targetLang, speakerId, speechRate, requestedAt) {
  const timeLeftMs = () => EDGE_WS_TOTAL_TIMEOUT_MS - (Date.now() - requestedAt);
  if (Date.now() < edgeWsBlockedUntil || timeLeftMs() <= 0) return null;
  const langVoices = EDGE_VOICES_BY_GENDER[targetLang] || EDGE_VOICES_BY_GENDER.uk;
  const desc = parseSpeakerDesc(speakerId);
  const pool = desc.gender === "female" ? langVoices.female : langVoices.male;
  const voiceName = pool[desc.genderIndex % pool.length];
  const bcp47 = voiceName.split("-").slice(0, 2).join("-");
  const pitchOffsetsHz = ["+0Hz", "+14Hz", "-14Hz", "+7Hz"];
  const pitchStr = pitchOffsetsHz[desc.genderIndex % pitchOffsetsHz.length];
  const ratePercent = Math.round((Math.min(1.5, Math.max(0.75, speechRate)) - 1) * 100);
  const rateStr = ratePercent >= 0 ? `+${ratePercent}%` : `${ratePercent}%`;
  const requestId = crypto.randomUUID().replaceAll("-", "");

  let ticks = Math.floor(Date.now() / 1000) + 11644473600;
  ticks -= ticks % 300;
  const strToHash = `${(ticks * 1e7).toFixed(0)}6A5AA1D4EAFF4E9FB37E23D68491D6F4`;
  const hashBuffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(strToHash));
  const secMsGec = Array.from(new Uint8Array(hashBuffer)).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  const wsUrl = `wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1?Ocp-Apim-Subscription-Key=6A5AA1D4EAFF4E9FB37E23D68491D6F4&Sec-MS-GEC=${secMsGec}&Sec-MS-GEC-Version=1-155.0.4283.45&ConnectionId=${requestId}`;

  return await new Promise((resolve) => {
    const audioChunks = [];
    let settled = false;
    const ws = new WebSocket(wsUrl);
    ws.binaryType = "arraybuffer";
    const finish = (res, markBlocked = false) => {
      if (settled) return;
      settled = true;
      if (markBlocked && !res) edgeWsBlockedUntil = Date.now() + EDGE_WS_RETRY_DELAY_MS;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      resolve(res);
    };
    // Якщо сервер щойно відповідав, запізнилася лише ця фраза
    const isServerSilent = () => Date.now() - edgeWsLastOpenAt > EDGE_WS_RETRY_DELAY_MS;
    let timer = setTimeout(() => finish(null, isServerSilent()), Math.min(EDGE_WS_CONNECT_TIMEOUT_MS, timeLeftMs()));
    ws.onopen = () => {
      edgeWsLastOpenAt = Date.now();
      if (settled) return;
      // Сервер відповідає: довга фраза може синтезуватися довше, і це не привід блокувати його
      clearTimeout(timer);
      timer = setTimeout(() => finish(null), Math.max(0, timeLeftMs()));
      ws.send(`X-Timestamp:${new Date().toUTCString()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` + JSON.stringify({ context: { synthesis: { audio: { metadataoptions: { sentenceBoundaryEnabled: "false", wordBoundaryEnabled: "false" }, outputFormat: "audio-24khz-48kbitrate-mono-mp3" } } } }));
      const escaped = String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
      const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${bcp47}'><voice name='${voiceName}'><prosody pitch='${pitchStr}' rate='${rateStr}' volume='+0%'>${escaped}</prosody></voice></speak>`;
      ws.send(`X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${new Date().toUTCString()}Z\r\nPath:ssml\r\n\r\n${ssml}`);
    };
    ws.onmessage = (event) => {
      if (typeof event.data === "string") {
        if (event.data.includes("Path:turn.end")) {
          if (!audioChunks.length) return finish(null, true);
          const totalLen = audioChunks.reduce((acc, c) => acc + c.byteLength, 0);
          const merged = new Uint8Array(totalLen);
          let offset = 0;
          for (const chunk of audioChunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
          finish(merged, false);
        }
      } else if (event.data instanceof ArrayBuffer && event.data.byteLength > 2) {
        const view = new DataView(event.data);
        const headerLen = view.getUint16(0, false);
        const audioOffset = 2 + headerLen;
        if (event.data.byteLength > audioOffset) {
          const headerText = new TextDecoder().decode(new Uint8Array(event.data, 2, headerLen));
          if (headerText.includes("Path:audio")) audioChunks.push(new Uint8Array(event.data.slice(audioOffset)));
        }
      }
    };
    ws.onerror = () => finish(null, true);
    ws.onclose = () => { if (!settled) finish(audioChunks.length ? audioChunks[0] : null, !audioChunks.length); };
  });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "VOT_BG_TTS") {
    (async () => {
      try {
        const { engine, text, targetLang = "uk", speakerId = 0, speechRate = 1.0 } = msg.payload || {};
        const voices = {
          edge: () => synthEdgeInWorker(text, targetLang, speakerId, speechRate),
          chrome: () => synthChromeGtxInWorker(text, targetLang)
        };
        let order = ["chrome"];
        if (engine === "edge") order = IS_EDGE_BROWSER ? ["edge", "chrome"] : ["chrome", "edge"];
        for (const usedEngine of order) {
          const bytes = await voices[usedEngine]();
          if (!bytes || bytes.byteLength <= 64) continue;
          sendResponse({ ok: true, engine: usedEngine, base64: uint8ToBase64(bytes) });
          return;
        }
        sendResponse({ ok: false });
      } catch (e) {
        sendResponse({ ok: false, error: String(e) });
      }
    })();
    return true;
  }

  if (msg?.type === "VOT_BG_BROWSER") {
    sendResponse({ edge: IS_EDGE_BROWSER });
    return false;
  }

  if (msg?.type === "VOT_BG_XHR") {
    (async () => {
      try {
        const { url, method = "GET", headers = {}, body } = msg.payload || {};
        const fetchOpts = { method, headers, credentials: "omit" };
        if (body !== undefined && body !== null && method !== "GET" && method !== "HEAD") {
          fetchOpts.body = body;
        }
        const resp = await fetch(url, fetchOpts);
        const buf = await resp.arrayBuffer();
        const rawHeaders = Array.from(resp.headers.entries()).map(([k, v]) => `${k}: ${v}`).join("\r\n");
        sendResponse({
          ok: true,
          status: resp.status,
          statusText: resp.statusText,
          finalUrl: resp.url || url,
          responseHeaders: rawHeaders,
          contentType: resp.headers.get("content-type") || "application/octet-stream",
          base64: uint8ToBase64(new Uint8Array(buf))
        });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }
});
