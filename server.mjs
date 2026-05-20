import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

const CLIENT_ASSETS = new Set(["index.html", "styles.css", "game.js", "voice.js"]);

function loadDotEnv() {
  const p = path.join(ROOT, ".env");
  if (!fs.existsSync(p)) return;
  const raw = fs.readFileSync(p, "utf8");
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq <= 0) continue;
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (!process.env[k]) process.env[k] = v;
  }
}

loadDotEnv();

const PORT = Number(process.env.PORT || 3333);
const effectiveKey = process.env.ELEVEN_LABS_API_KEY || "";
const VOICE_ID = process.env.ELEVEN_LABS_VOICE_ID || "JBFqnCBsd6RMkjVDRZzb";
const TTS_MODEL = process.env.ELEVEN_LABS_TTS_MODEL || "eleven_multilingual_v2";
const STT_MODEL = process.env.ELEVEN_LABS_STT_MODEL || "scribe_v2";

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(data);
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error("payload_too_large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("invalid_json"));
      }
    });
    req.on("error", reject);
  });
}

function safeStaticPath(urlPath) {
  const rel = urlPath === "/" ? "index.html" : urlPath.slice(1);
  const norm = path.posix.normalize(`/${rel}`).slice(1);

  // Runtime config and server files live beside the browser assets, so static
  // routing is intentionally explicit about what may be served.
  if (!CLIENT_ASSETS.has(norm)) return null;
  return path.join(ROOT, norm);
}

async function elevenSpeak(text) {
  const trimmed = String(text ?? "").slice(0, 500);
  if (!trimmed) {
    throw new Error("missing_text");
  }

  const url = new URL(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}`);
  url.searchParams.set("output_format", "mp3_22050_32");
  url.searchParams.set("optimize_streaming_latency", "3");

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "xi-api-key": effectiveKey,
      Accept: "application/octet-stream",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      text: trimmed,
      model_id: TTS_MODEL,
      voice_settings: {
        stability: 0.55,
        similarity_boost: 0.82,
        style: 0.15,
        speed: 1.05,
        use_speaker_boost: true,
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    const err = new Error(`eleven_tts_${res.status}`);
    err.details = errText.slice(0, 400);
    throw err;
  }

  const buf = Buffer.from(await res.arrayBuffer());
  return buf;
}

async function elevenTranscribe(buffer, mimeType, filename) {
  const fd = new FormData();
  fd.append("model_id", STT_MODEL);
  fd.append("tag_audio_events", "false");

  const safeName =
    /^[\w.]+\.(webm|mp4|m4a|wav|mp3|ogg)$/i.test(filename) ? filename : "clip.webm";
  const blob = new Blob([buffer], { type: mimeType || "application/octet-stream" });
  fd.append("file", blob, safeName);

  const res = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
    method: "POST",
    headers: {
      "xi-api-key": effectiveKey,
      Accept: "application/json",
    },
    body: fd,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    const err = new Error(`eleven_stt_${res.status}`);
    err.details = errText.slice(0, 400);
    throw err;
  }

  const json = await res.json();
  let text = typeof json.text === "string" ? json.text : "";
  if (!text && Array.isArray(json.transcripts) && json.transcripts[0]?.text) {
    text = String(json.transcripts[0].text);
  }
  return { text, raw: json };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/api/voice/status") {
    return sendJson(res, 200, {
      elevenlabs: Boolean(effectiveKey),
      voiceId: Boolean(effectiveKey) ? VOICE_ID : "",
      hints: Boolean(effectiveKey)
        ? "Hold Talk, say something cheerful, release to transcribe."
        : "Export ELEVEN_LABS_API_KEY and run npm start (see .env.example).",
    });
  }

  if (req.method === "POST" && url.pathname === "/api/voice/speak") {
    if (!effectiveKey) {
      return sendJson(res, 503, { error: "ElevenLabs key not configured on server." });
    }
    try {
      const payload = await readJsonBody(req, 12_000);
      const mp3 = await elevenSpeak(payload?.text ?? "");
      res.writeHead(200, {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "no-store",
      });
      res.end(mp3);
    } catch (e) {
      const msg =
        typeof e.details === "string" && e.details
          ? e.message + ": " + e.details.slice(0, 200)
          : e.message || String(e);
      sendJson(res, e.message === "payload_too_large" ? 413 : 502, {
        error: "tts_failed",
        message: msg,
      });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/voice/transcribe") {
    if (!effectiveKey) {
      return sendJson(res, 503, { error: "ElevenLabs key not configured on server." });
    }
    try {
      const payload = await readJsonBody(req, 12_000_000);
      if (!payload?.audio_base64) {
        return sendJson(res, 400, { error: "missing_audio_base64" });
      }
      const mime = typeof payload.mime_type === "string" ? payload.mime_type : "audio/webm";
      const fname = typeof payload.filename === "string" ? payload.filename : "clip.webm";
      let buf = Buffer.from(String(payload.audio_base64), "base64");
      if (buf.byteLength > 8_500_000) {
        return sendJson(res, 413, { error: "audio_too_large" });
      }
      if (buf.byteLength < 320) {
        return sendJson(res, 400, { error: "audio_too_short" });
      }
      const result = await elevenTranscribe(buf, mime, fname);
      sendJson(res, 200, { text: result.text });
    } catch (e) {
      const msg =
        typeof e.details === "string" && e.details
          ? e.message + ": " + e.details.slice(0, 200)
          : e.message || String(e);
      sendJson(res, e.message === "payload_too_large" ? 413 : 502, {
        error: "stt_failed",
        message: msg,
      });
    }
    return;
  }

  if (req.method !== "GET") {
    res.writeHead(405).end();
    return;
  }

  const filepath = safeStaticPath(url.pathname);
  if (!filepath || !fs.existsSync(filepath) || !fs.statSync(filepath).isFile()) {
    res.writeHead(404).end();
    return;
  }

  const ext = path.extname(filepath).toLowerCase();
  fs.readFile(filepath, (err, data) => {
    if (err) {
      res.writeHead(500).end();
      return;
    }
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    res.end(data);
  });
});

server.listen(PORT, () => {
  const base = `http://localhost:${PORT}`;
  console.log(`Zoom Loop at ${base}`);
  if (effectiveKey) {
    console.log("ElevenLabs voice proxy enabled.");
  } else {
    const envPath = path.join(ROOT, ".env");
    console.log("ElevenLabs key missing — sparkles work, voice is off.");
    console.log(`Add ELEVEN_LABS_API_KEY to ${envPath} (see .env.example) or run: export ELEVEN_LABS_API_KEY=your_key`);
  }
});
