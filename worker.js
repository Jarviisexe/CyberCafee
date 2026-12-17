import { DurableObject } from "cloudflare:workers";

// ---------------- REAL-TIME WEBSOCKET HUB (CLOUDFLARE DURABLE OBJECT) ----------------
export class RemoteHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    try {
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    } catch {}
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      if (request.method === "POST") {
        const msgStr = await request.text();
        let parsed = {};
        try { parsed = JSON.parse(msgStr); } catch {}
        const senderDev = parsed.from_device_id || "";
        let sent = 0;

        for (const ws of this.ctx.getWebSockets()) {
          const att = ws.deserializeAttachment() || {};
          if (senderDev && att.deviceId === senderDev) continue;
          try {
            ws.send(msgStr);
            sent++;
          } catch {}
        }
        return Response.json({ ok: true, sent });
      }
      return new Response("Expected WebSocket", { status: 426 });
    }

    const url = new URL(request.url);
    const deviceId = (url.searchParams.get("deviceId") || "").slice(0, 64);
    const userId = parseInt(url.searchParams.get("userId") || "0", 10);
    const userName = (url.searchParams.get("userName") || "User").slice(0, 60);
    const role = url.searchParams.get("role") === "admin" ? "admin" : "user";

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ deviceId, userId, userName, role });

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const str = typeof message === "string" ? message : new TextDecoder().decode(message);
    if (str === "ping") {
      try { ws.send("pong"); } catch {}
      return;
    }

    let payload;
    try { payload = JSON.parse(str); } catch { return; }

    const att = ws.deserializeAttachment() || {};

    if (payload.type === "aadhaar_sync") {
      const targetSelf = !payload.toUserId || payload.toUserId === "self" || Number(payload.toUserId) === att.userId;
      if (!targetSelf) {
        try { ws.send(JSON.stringify({ type: "ack_sync", seq: payload.seq || 0, delivered: 0 })); } catch {}
        return;
      }

      const outMsg = JSON.stringify({
        job_type: "aadhaar_sync",
        from_name: att.userName || "Phone",
        from_device_id: att.deviceId || "",
        data: payload.data
      });

      let delivered = 0;
      for (const peer of this.ctx.getWebSockets()) {
        if (peer === ws) continue;
        const pAtt = peer.deserializeAttachment() || {};
        if (att.deviceId && pAtt.deviceId === att.deviceId) continue;
        try {
          peer.send(outMsg);
          delivered++;
        } catch {}
      }

      try {
        ws.send(JSON.stringify({ type: "ack_sync", seq: payload.seq || 0, delivered }));
      } catch {}
    }
  }

  async webSocketClose(ws, code, reason) {
    try { ws.close(code, reason); } catch {}
  }
}

const TOOL_DECLARATIONS = [
  {
    name: "open_tool",
    description: "Switch to a specific tool tab in DocStudio Pro.",
    parameters: {
      type: "OBJECT",
      properties: {
        tab: {
          type: "STRING",
          enum: ["homeTab", "cardPrintTab", "aadhaarTab", "passportTab", "photoExtractTab", "multiTab", "resizeTab", "ageTab", "ocrTab", "pdfSplitTab", "vacancyTab", "adminTab"]
        }
      },
      required: ["tab"]
    }
  },
  {
    name: "process_chat_photo",
    description: "Edit or process the current photo in chat (enhance, remove background, change background color, crop, rotate, flip, sharpen, blur, B&W, compress to KB, convert to PDF, or paid AI generation).",
    parameters: {
      type: "OBJECT",
      properties: {
        operation: {
          type: "STRING",
          enum: ["enhance", "remove_bg", "bw", "bright", "contrast", "sharpen", "blur", "rotate90", "rotate180", "fliph", "flipv", "crop_passport", "crop_square", "compress_kb", "to_pdf", "ai_edit"]
        },
        bg_color: { type: "STRING" },
        target_kb: { type: "INTEGER" },
        prompt: { type: "STRING" }
      },
      required: ["operation"]
    }
  },
  {
    name: "setup_passport_sheet",
    description: "Configure and populate the Passport Photo Studio A4 sheet (1.2x1.5 inch at 300 DPI).",
    parameters: {
      type: "OBJECT",
      properties: {
        mode: { type: "INTEGER", description: "1 = Person (6/row), 2 = 2 Person (3+3), 3 = Multiperson (2+2+2)" },
        rows: { type: "INTEGER", description: "1 to 6 rows on A4" },
        person_slot: { type: "INTEGER", description: "1 to 5" },
        border: { type: "STRING", enum: ["black3", "black1", "double", "none"] },
        tone: { type: "STRING", enum: ["none", "bright", "warm", "bw"] },
        load_chat_photo: { type: "BOOLEAN" },
        download_jpg: { type: "BOOLEAN" },
        print_sheet: { type: "BOOLEAN" },
        clear_all: { type: "BOOLEAN" }
      }
    }
  },
  {
    name: "setup_aadhaar_sheet",
    description: "Control the Aadhaar (A4) Front & Back scan tool.",
    parameters: {
      type: "OBJECT",
      properties: {
        target_side: { type: "STRING", enum: ["front", "back"] },
        filter: { type: "STRING", enum: ["magic", "bw", "bright", "original"] },
        size: { type: "STRING", enum: ["small", "medium", "large"] },
        show_border: { type: "BOOLEAN" },
        load_chat_photo: { type: "BOOLEAN" },
        swap_sides: { type: "BOOLEAN" },
        clear_all: { type: "BOOLEAN" },
        export_type: { type: "STRING", enum: ["none", "pdf", "jpg", "print", "multipage"] }
      }
    }
  },
  {
    name: "setup_card_print",
    description: "Control the Card Print (PDF / Joint e-Aadhaar) A4 tool.",
    parameters: {
      type: "OBJECT",
      properties: {
        card_count: { type: "INTEGER" },
        card_mode: { type: "STRING", enum: ["joint", "single"] },
        border_enabled: { type: "BOOLEAN" },
        load_chat_photo: { type: "BOOLEAN" },
        export_type: { type: "STRING", enum: ["none", "pdf", "jpg", "print", "multipage"] }
      }
    }
  },
  {
    name: "resize_document",
    description: "Open PDF/JPG Resize tool, load current chat photo, set target size & format & filename, compress it, and optionally download.",
    parameters: {
      type: "OBJECT",
      properties: {
        target_size: { type: "NUMBER" },
        unit: { type: "STRING", enum: ["KB", "MB"] },
        format: { type: "STRING", enum: ["jpg", "pdf", "png"] },
        filename: { type: "STRING" },
        load_chat_photo: { type: "BOOLEAN" },
        download: { type: "BOOLEAN" }
      }
    }
  },
  {
    name: "manage_multipage",
    description: "Add current chat photo or Aadhaar sheet to Multi-Page A4 builder, set filter, or export.",
    parameters: {
      type: "OBJECT",
      properties: {
        load_chat_photo: { type: "BOOLEAN" },
        add_aadhaar: { type: "BOOLEAN" },
        filter: { type: "STRING", enum: ["magic", "bw", "bright", "original"] },
        export_type: { type: "STRING", enum: ["none", "pdf", "jpg", "print"] },
        clear_all: { type: "BOOLEAN" }
      }
    }
  },
  {
    name: "calculate_age",
    description: "Open Age Calculator and compute exact age from DOB.",
    parameters: {
      type: "OBJECT",
      properties: {
        dob: { type: "STRING" },
        target_date: { type: "STRING" }
      },
      required: ["dob"]
    }
  }
];

function buildSystemPrompt(appContext) {
  const ctxLine = appContext ? `\nLive App Context: ${JSON.stringify(appContext)}` : "";
  return `You are Gemini AI inside DocStudio Pro — you have FULL autonomous control over the website's tools via function calling, AND you are also a complete general-purpose AI assistant.

Behavior Guidelines:
1) Understand short/casual commands naturally from context:
   - If user uploaded a photo (hasChatImage=true) and types "6" or "6 photo" -> setup_passport_sheet({ mode: 1, rows: 1, load_chat_photo: true }).
   - "12" -> setup_passport_sheet({ mode: 1, rows: 2, load_chat_photo: true }).
   - "3+3" or "2 person" -> setup_passport_sheet({ mode: 2, rows: 1, load_chat_photo: true }).
   - "2+2+2" or "3 person" -> setup_passport_sheet({ mode: 3, rows: 1, load_chat_photo: true }).
   - For "enhance", "clean", "HD", "clear", "Remini", ALWAYS call process_chat_photo with operation="enhance" (never ai_edit).
2) Never pretend to perform a tool action in text without calling the tool function.
3) For general questions (coding, GK, applications, job details, translation, etc.), answer thoroughly without calling tools.
4) Match the user's language (Hinglish, Hindi, or English).${ctxLine}`;
}

// ---------------- D1 AUTO SCHEMA & CRYPTO AUTH ----------------
const SESSION_HOURS = 12;
const LOCK_KEY = "require_login_v2";
let schemaReady = false;

async function ensureSchema(db) {
  if (schemaReady || !db) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      identifier TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'active',
      photos_count INTEGER NOT NULL DEFAULT 0,
      last_active TEXT,
      created_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS usage_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      user_label TEXT,
      feature TEXT NOT NULL,
      action TEXT NOT NULL,
      photos_added INTEGER NOT NULL DEFAULT 0,
      meta TEXT,
      created_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS custom_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'portal',
      badge TEXT DEFAULT '',
      created_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS user_pins (
      user_id INTEGER PRIMARY KEY,
      pins_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS remote_codes (
      user_id INTEGER PRIMARY KEY,
      pair_code TEXT UNIQUE NOT NULL,
      accept_remote INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS remote_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_user_id INTEGER NOT NULL,
      from_name TEXT NOT NULL,
      from_device_id TEXT DEFAULT '',
      to_user_id INTEGER NOT NULL,
      job_type TEXT NOT NULL,
      title TEXT NOT NULL,
      file_name TEXT,
      mime_type TEXT,
      inline_data TEXT DEFAULT '',
      total_chunks INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS remote_chunks (
      job_id INTEGER NOT NULL,
      chunk_idx INTEGER NOT NULL,
      chunk_data TEXT NOT NULL,
      PRIMARY KEY (job_id, chunk_idx)
    )`)
  ]);

  try { await db.prepare("ALTER TABLE remote_jobs ADD COLUMN from_device_id TEXT DEFAULT ''").run(); } catch {}
  try { await db.prepare("ALTER TABLE remote_jobs ADD COLUMN inline_data TEXT DEFAULT ''").run(); } catch {}
  try { await db.prepare("CREATE INDEX IF NOT EXISTS idx_remote_inbox ON remote_jobs (to_user_id, status, id)").run(); } catch {}

  await db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, '1')").bind(LOCK_KEY).run();

  const linkCount = await db.prepare("SELECT COUNT(*) as c FROM custom_links").first();
  if (!linkCount || linkCount.c === 0) {
    const now = new Date().toISOString();
    const defaults = [
      ["Sarkari Result", "https://www.sarkariresult.com/", "portal", "JOBS"],
      ["SSC Official", "https://ssc.gov.in/", "portal", "EXAM"],
      ["UIDAI Aadhaar", "https://myaadhaar.uidai.gov.in/", "portal", "AADHAAR"],
      ["PAN NSDL", "https://www.onlineservices.nsdl.com/paam/endUserRegisterContact.html", "portal", "PAN"],
      ["Voter Portal", "https://voters.eci.gov.in/", "portal", "EPIC"],
      ["DigiLocker", "https://www.digilocker.gov.in/", "portal", "DOCS"],
      ["NCS Govt Jobs", "https://www.ncs.gov.in/", "portal", "GOVT"],
      ["Parivahan DL", "https://parivahan.gov.in/", "portal", "DL/RC"]
    ];
    await db.batch(
      defaults.map(([title, url, category, badge]) =>
        db.prepare("INSERT INTO custom_links (title, url, category, badge, created_at) VALUES (?, ?, ?, ?, ?)").bind(title, url, category, badge, now)
      )
    );
  }
  schemaReady = true;
}

function generateSixDigitCode() {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(100000 + (arr[0] % 900000));
}

async function ensureUserRemoteCode(db, userId, forceNew = false) {
  await ensureSchema(db);
  if (!forceNew) {
    const existing = await db.prepare("SELECT pair_code, accept_remote FROM remote_codes WHERE user_id = ?").bind(userId).first();
    if (existing) return existing;
  }
  const now = new Date().toISOString();
  for (let tries = 0; tries < 6; tries++) {
    const code = generateSixDigitCode();
    try {
      await db.prepare(
        "INSERT INTO remote_codes (user_id, pair_code, accept_remote, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT(user_id) DO UPDATE SET pair_code = excluded.pair_code, updated_at = excluded.updated_at"
      ).bind(userId, code, now).run();
      return await db.prepare("SELECT pair_code, accept_remote FROM remote_codes WHERE user_id = ?").bind(userId).first();
    } catch {}
  }
  return { pair_code: generateSixDigitCode(), accept_remote: 1 };
}

async function cleanupOldRemoteJobs(db) {
  try {
    const cutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const old = await db.prepare("SELECT id FROM remote_jobs WHERE created_at < ? OR status = 'done' LIMIT 40").bind(cutoff).all();
    const ids = (old.results || []).map((r) => r.id);
    if (ids.length) {
      await db.batch([
        ...ids.map((id) => db.prepare("DELETE FROM remote_chunks WHERE job_id = ?").bind(id)),
        ...ids.map((id) => db.prepare("DELETE FROM remote_jobs WHERE id = ?").bind(id))
      ]);
    }
  } catch {}
}

async function pushToUserWebSocket(env, targetUserId, payloadObj) {
  if (!env.REMOTE_HUB) return 0;
  try {
    const stub = env.REMOTE_HUB.get(env.REMOTE_HUB.idFromName(`user:${targetUserId}`));
    const res = await stub.fetch("https://remote-hub/push", {
      method: "POST",
      body: JSON.stringify(payloadObj)
    });
    const d = await res.json().catch(() => ({}));
    return Number(d.sent || 0);
  } catch {
    return 0;
  }
}

function normalizeIdentifier(raw) {
  let s = (raw || "").toString().trim().toLowerCase().replace(/\s+/g, "");
  if (!s) return "";
  if (!s.includes("@")) {
    const digits = s.replace(/[^\d]/g, "");
    if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
    if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
    if (digits.length === 10) return digits;
  }
  return s;
}

const toHex = (buf) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (hex) => new Uint8Array((hex.match(/.{1,2}/g) || []).map((b) => parseInt(b, 16)));
const b64u = (str) => btoa(unescape(encodeURIComponent(str))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (str) => decodeURIComponent(escape(atob(str.replace(/-/g, "+").replace(/_/g, "/"))));

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" }, key, 256);
  return `${toHex(salt)}:${toHex(bits)}`;
}

async function verifyPassword(password, stored) {
  const [saltHex, hashHex] = (stored || "").split(":");
  if (!saltHex || !hashHex) return false;
  const salt = fromHex(saltHex);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" }, key, 256);
  const computed = toHex(bits);
  if (computed.length !== hashHex.length) return false;
  let diff = 0;
  for (let i = 0; i < computed.length; i++) diff |= computed.charCodeAt(i) ^ hashHex.charCodeAt(i);
  return diff === 0;
}

async function getHmacKey(env) {
  const raw = `docstudio-jwt-v2:${env.JWT_SECRET || env.GEMINI_API_KEY || "docstudio-static-key"}`;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return crypto.subtle.importKey("raw", hash, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function signToken(payload, env) {
  const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  const data = b64u(JSON.stringify({ ...payload, exp }));
  const key = await getHmacKey(env);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  const sigStr = btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${data}.${sigStr}`;
}

async function verifyToken(token, env) {
  try {
    const [data, sigStr] = (token || "").split(".");
    if (!data || !sigStr) return null;
    const key = await getHmacKey(env);
    const sigBin = Uint8Array.from(atob(sigStr.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    const ok = await crypto.subtle.verify("HMAC", key, sigBin, new TextEncoder().encode(data));
    if (!ok) return null;
    const payload = JSON.parse(unb64u(data));
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function extractRequestToken(request) {
  const auth = request.headers.get("Authorization") || "";
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  const cookie = request.headers.get("Cookie") || "";
  const match = cookie.match(/(?:^|;\s*)docstudio_token=([^;]+)/);
  if (match) return decodeURIComponent(match[1]);
  const url = new URL(request.url);
  if (url.pathname === "/api/remote/ws") {
    return (url.searchParams.get("token") || "").trim();
  }
  return "";
}

async function getAuthContext(request, env) {
  const token = extractRequestToken(request);
  if (!token) return { user: null, tokenSent: false, tokenInvalid: false };
  const payload = await verifyToken(token, env);
  if (!payload || !payload.uid || !env.DB) return { user: null, tokenSent: true, tokenInvalid: true };
  await ensureSchema(env.DB);
  const user = await env.DB.prepare(
    "SELECT id, name, identifier, role, status, photos_count, last_active, created_at FROM users WHERE id = ?"
  ).bind(payload.uid).first();
  if (!user || user.status === "blocked") return { user: null, tokenSent: true, tokenInvalid: true };
  return { user, tokenSent: true, tokenInvalid: false };
}

async function isLoginRequired(db) {
  if (!db) return true;
  await ensureSchema(db);
  const row = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(LOCK_KEY).first();
  return row ? row.value !== "0" : true;
}

async function getAlertNotice(db) {
  const empty = { enabled: false, title: "", message: "", type: "info", version: 0 };
  if (!db) return empty;
  await ensureSchema(db);
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'alert_notice'").first();
  if (!row || !row.value) return empty;
  try {
    return { ...empty, ...JSON.parse(row.value) };
  } catch {
    return empty;
  }
}

// ---------------- GEMINI CALLS ----------------
async function callGeminiAgent(apiKey, contents, appContext) {
  const models = ["gemini-3.5-flash-lite", "gemini-3.8-flash"];
  let lastError = "Gemini request failed";

  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: buildSystemPrompt(appContext) }] },
        tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
        contents
      })
    });

    const data = await res.json().catch(() => ({}));
    const candidateContent = data?.candidates?.[0]?.content;
    if (res.ok && candidateContent?.parts) {
      const functionCalls = [];
      let text = "";
      for (const part of candidateContent.parts) {
        if (part.functionCall) functionCalls.push(part.functionCall);
        else if (part.text) text += part.text;
      }
      return { ok: true, text: text.trim(), functionCalls, modelContent: candidateContent, model };
    }

    lastError = data?.error?.message || `HTTP ${res.status}`;
    if (res.status !== 404 && res.status !== 503) break;
  }
  return { ok: false, error: lastError };
}

async function callGeminiExtractFaceBox(apiKey, image) {
  const models = ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.8-flash"];
  let lastError = "Portrait detection failed";

  const prompt = `Find the printed portrait photograph of the person on this Aadhaar card, PAN card, Voter ID, Marksheet, or document (works on PDFs, color photos, and B&W photocopies).
If the person's photo appears twice (like on a full e-Aadhaar PDF page), choose the LARGER, clearer portrait photo.
Return ONLY valid JSON:
{"found":true,"top_edge":"top","box_2d":[ymin,xmin,ymax,xmax]}
Rules:
- "box_2d": [ymin, xmin, ymax, xmax] integers in 0..1000 scale (y=0 top, y=1000 bottom, x=0 left, x=1000 right) tightly enclosing ONLY the person's printed portrait photo rectangle (head + shoulders inside photo border; exclude surrounding card text, headers, QR codes).
- "top_edge": which edge of the image the TOP of the person's head points toward ("top", "left", "bottom", or "right").`;

  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{
          role: "user",
          parts: [
            { inlineData: { mimeType: image.mimeType || "image/jpeg", data: image.data } },
            { text: prompt }
          ]
        }],
        generationConfig: { responseMimeType: "application/json" }
      })
    });

    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.candidates?.[0]?.content?.parts) {
      const raw = data.candidates[0].content.parts.map((p) => p.text || "").join("").trim();
      const m = raw.match(/\{[\s\S]*\}/);
      try {
        const parsed = JSON.parse(m ? m[0] : raw);
        if (parsed && Array.isArray(parsed.box_2d) && parsed.box_2d.length === 4) {
          return { ok: true, ...parsed, model };
        }
      } catch {
        lastError = `Invalid JSON (${model})`;
      }
    } else {
      lastError = `${model}: ${data?.error?.message || `HTTP ${res.status}`}`;
    }
    if (![404, 429, 500, 503].includes(res.status)) break;
  }
  return { ok: false, error: lastError };
}

async function callGeminiOcr(apiKey, image) {
  const prompt = `Extract ALL readable text and structured fields from this document/image accurately (supporting BOTH Hindi Devanagari and English).
Return ONLY valid JSON with these exact keys (use "" if not found):
{
  "doc_type": "e.g. Aadhaar Card / PAN Card / Voter ID / Marksheet / Ration Card / Document",
  "name": "Name in English (if printed)",
  "name_hindi": "Name in Hindi Devanagari (if printed, exact as shown)",
  "father_or_husband_name": "Father/Husband/C/O name in English (if printed)",
  "father_or_husband_name_hindi": "Father/Husband/C/O name in Hindi Devanagari (if printed)",
  "dob": "",
  "gender": "",
  "id_number": "",
  "mobile": "",
  "pincode": "",
  "address": "Complete Address in English ONLY (if printed)",
  "address_hindi": "Complete Address in Hindi Devanagari ONLY (exact word-for-word as printed after पता:, without translating)",
  "full_text": "complete extracted text line by line preserving both Hindi and English"
}

Rules:
- On Aadhaar, Voter ID, Ration Card, or bilingual documents, ALWAYS extract the Hindi Devanagari address into "address_hindi" and the English address into "address".
- Never translate Hindi to English or English to Hindi — keep original script exact.`;

  const models = ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.8-flash"];
  let lastError = "OCR failed";

  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{
          role: "user",
          parts: [
            { inlineData: { mimeType: image.mimeType, data: image.data } },
            { text: prompt }
          ]
        }],
        generationConfig: { responseMimeType: "application/json" }
      })
    });

    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.candidates?.[0]?.content?.parts) {
      const raw = data.candidates[0].content.parts.map((p) => p.text || "").join("").trim();
      const cleaned = raw.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      const m = cleaned.match(/\{[\s\S]*\}/);
      try {
        return { ok: true, fields: JSON.parse(m ? m[0] : cleaned), raw };
      } catch {
        return { ok: true, fields: { doc_type: "Document", full_text: raw }, raw };
      }
    }
    lastError = data?.error?.message || `HTTP ${res.status}`;
    if (![404, 429, 500, 503].includes(res.status)) break;
  }
  return { ok: false, error: lastError };
}

async function callGeminiImage(apiKey, prompt, image) {
  const models = ["gemini-nano-banana-2.1", "gemini-3.1-flash-lite-image", "gemini-3.1-flash-image"];
  let lastError = "Image generation failed";
  let lastStatus = 500;
  const parts = [];
  if (image?.data && image?.mimeType) parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
  parts.push({ text: prompt });

  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: { responseModalities: ["TEXT", "IMAGE"] }
      })
    });

    const data = await res.json().catch(() => ({}));
    lastStatus = res.status;
    if (res.ok && data?.candidates?.[0]?.content?.parts) {
      let outImage = null, outText = "";
      for (const p of data.candidates[0].content.parts) {
        if (p.inlineData?.data) outImage = { mimeType: p.inlineData.mimeType || "image/png", data: p.inlineData.data };
        else if (p.text) outText += p.text;
      }
      if (outImage) return { ok: true, image: outImage, text: outText.trim(), model };
    }
    lastError = data?.error?.message || `HTTP ${res.status}`;
    if (res.status === 429 || res.status === 403) return { ok: false, billingRequired: true, status: res.status, error: lastError };
    if (res.status !== 404 && res.status !== 503) break;
  }
  return { ok: false, billingRequired: lastStatus === 429, error: lastError };
}

// ---------------- LIVE SARKARI VACANCY RSS ----------------
let vacancyCache = { ts: 0, items: [] };

async function fetchLiveVacancies() {
  if (Date.now() - vacancyCache.ts < 15 * 60 * 1000 && vacancyCache.items.length) {
    return vacancyCache.items;
  }
  try {
    const rssUrl = "https://news.google.com/rss/search?q=Sarkari+Vacancy+OR+Govt+Job+Recruitment+Online+Form+India&hl=en-IN&gl=IN&ceid=IN:en";
    const res = await fetch(rssUrl, { headers: { "User-Agent": "Mozilla/5.0" } });
    if (!res.ok) return vacancyCache.items;
    const xml = await res.text();
    const items = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
    let m;
    while ((m = itemRegex.exec(xml)) !== null && items.length < 24) {
      const block = m[1];
      const getTag = (tag) => {
        const tm = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
        return tm ? tm[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim() : "";
      };
      const title = getTag("title").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
      const link = getTag("link");
      const pubDate = getTag("pubDate");
      const source = getTag("source") || "Govt Job News";
      if (title && link) {
        items.push({ title, url: link, source, date: pubDate ? pubDate.slice(0, 16) : "Latest" });
      }
    }
    if (items.length) vacancyCache = { ts: Date.now(), items };
    return items;
  } catch {
    return vacancyCache.items;
  }
}

async function logUsage(db, user, feature, action, photosAdded = 0, meta = "") {
  if (!db) return;
  try {
    await ensureSchema(db);
    const now = new Date().toISOString();
    const uid = user ? user.id : null;
    const ulabel = user ? `${user.name} (${user.identifier})` : "Guest";
    await db.prepare(
      "INSERT INTO usage_logs (user_id, user_label, feature, action, photos_added, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(uid, ulabel, feature, action, photosAdded || 0, meta || "", now).run();

    if (user) {
      await db.prepare(
        "UPDATE users SET photos_count = photos_count + ?, last_active = ? WHERE id = ?"
      ).bind(photosAdded || 0, now, user.id).run();
    }
  } catch {}
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path.startsWith("/api/")) {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, Authorization"
          }
        });
      }

      try {
        // ---- REAL-TIME WEBSOCKET ENDPOINT ----
        if (path === "/api/remote/ws") {
          if (request.headers.get("Upgrade") !== "websocket") {
            return new Response("Expected WebSocket", { status: 426 });
          }
          const auth = await getAuthContext(request, env);
          if (!auth.user || !env.REMOTE_HUB) {
            return new Response("Unauthorized or WS disabled", { status: auth.user ? 503 : 401 });
          }
          const deviceId = url.searchParams.get("deviceId") || "";
          const stub = env.REMOTE_HUB.get(env.REMOTE_HUB.idFromName(`user:${auth.user.id}`));
          const forwardUrl = new URL(request.url);
          forwardUrl.searchParams.set("userId", String(auth.user.id));
          forwardUrl.searchParams.set("userName", auth.user.name);
          forwardUrl.searchParams.set("role", auth.user.role);
          forwardUrl.searchParams.set("deviceId", deviceId);
          return stub.fetch(new Request(forwardUrl.toString(), request));
        }

        if (path === "/api/public/bootstrap" && request.method === "GET") {
          if (!env.DB) return Response.json({ links: [], requireLogin: true, hasAdmin: false, notice: "", alertNotice: { enabled: false }, user: null });
          await ensureSchema(env.DB);
          const links = await env.DB.prepare("SELECT id, title, url, category, badge FROM custom_links ORDER BY id DESC").all();
          const reqLogin = await isLoginRequired(env.DB);
          const notice = await env.DB.prepare("SELECT value FROM settings WHERE key = 'notice_text'").first();
          const alertNotice = await getAlertNotice(env.DB);
          const adminCount = await env.DB.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin'").first();
          const auth = await getAuthContext(request, env);

          let refreshedToken = null;
          if (auth.user) {
            refreshedToken = await signToken({ uid: auth.user.id, role: auth.user.role }, env);
          }

          return Response.json({
            links: links.results || [],
            requireLogin: reqLogin,
            hasAdmin: Boolean(adminCount && adminCount.c > 0),
            notice: notice?.value || "",
            alertNotice,
            user: auth.user,
            tokenInvalid: auth.tokenInvalid,
            refreshedToken
          });
        }

        if (path === "/api/vacancies" && request.method === "GET") {
          const live = await fetchLiveVacancies();
          let pinned = [], portals = [];
          if (env.DB) {
            await ensureSchema(env.DB);
            const allLinks = await env.DB.prepare("SELECT id, title, url, category, badge FROM custom_links ORDER BY id DESC").all();
            const rows = allLinks.results || [];
            pinned = rows.filter((r) => r.category === "vacancy");
            portals = rows.filter((r) => r.category !== "vacancy");
          }
          return Response.json({ live, pinned, portals });
        }

        if (path === "/api/user/pins") {
          const auth = await getAuthContext(request, env);
          if (!auth.user || !env.DB) return Response.json({ pins: [] });
          await ensureSchema(env.DB);

          if (request.method === "GET") {
            const row = await env.DB.prepare("SELECT pins_json FROM user_pins WHERE user_id = ?").bind(auth.user.id).first();
            let pins = [];
            try { pins = row?.pins_json ? JSON.parse(row.pins_json) : []; } catch {}
            return Response.json({ pins: Array.isArray(pins) ? pins : [] });
          }

          if (request.method === "POST") {
            const body = await request.json().catch(() => ({}));
            const pins = Array.isArray(body.pins)
              ? body.pins.filter((x) => typeof x === "string").slice(0, 20)
              : [];
            await env.DB.prepare(
              "INSERT OR REPLACE INTO user_pins (user_id, pins_json, updated_at) VALUES (?, ?, ?)"
            ).bind(auth.user.id, JSON.stringify(pins), new Date().toISOString()).run();
            return Response.json({ ok: true, pins });
          }
        }

        // ---- REMOTE DESK (HYBRID WEBSOCKET INSTANT + D1 BACKUP) ----
        if (path.startsWith("/api/remote/")) {
          const auth = await getAuthContext(request, env);
          if (!auth.user || !env.DB) {
            return Response.json({ error: "Please login first." }, { status: 401 });
          }
          await ensureSchema(env.DB);

          if (path === "/api/remote/status" && request.method === "GET") {
            const rc = await ensureUserRemoteCode(env.DB, auth.user.id, false);
            const isAdmin = auth.user.role === "admin";
            let users = [];
            if (isAdmin) {
              const uRes = await env.DB.prepare(`
                SELECT u.id, u.name, u.identifier, u.last_active, COALESCE(rc.accept_remote, 1) as accept_remote
                FROM users u LEFT JOIN remote_codes rc ON rc.user_id = u.id
                WHERE u.status = 'active' AND u.id != ?
                ORDER BY u.last_active DESC
              `).bind(auth.user.id).all();
              users = uRes.results || [];
            }
            return Response.json({
              isAdmin,
              pairCode: rc.pair_code,
              acceptRemote: rc.accept_remote !== 0,
              hasWs: Boolean(env.REMOTE_HUB),
              users
            });
          }

          if (path === "/api/remote/toggle" && request.method === "POST") {
            const body = await request.json().catch(() => ({}));
            if (body.regenerate) {
              const rc = await ensureUserRemoteCode(env.DB, auth.user.id, true);
              return Response.json({ ok: true, pairCode: rc.pair_code, acceptRemote: rc.accept_remote !== 0 });
            }
            const rc = await ensureUserRemoteCode(env.DB, auth.user.id, false);
            const accept = body.acceptRemote === false ? 0 : 1;
            await env.DB.prepare("UPDATE remote_codes SET accept_remote = ?, updated_at = ? WHERE user_id = ?")
              .bind(accept, new Date().toISOString(), auth.user.id).run();
            return Response.json({ ok: true, pairCode: rc.pair_code, acceptRemote: accept === 1 });
          }

          if (path === "/api/remote/resolve" && request.method === "POST") {
            if (auth.user.role !== "admin") {
              return Response.json({ error: "Only Admin can connect to another user's system." }, { status: 403 });
            }
            const body = await request.json().catch(() => ({}));
            let target = null;

            if (body.targetUserId) {
              target = await env.DB.prepare(`
                SELECT u.id, u.name, u.identifier, COALESCE(rc.accept_remote, 1) as accept_remote
                FROM users u LEFT JOIN remote_codes rc ON rc.user_id = u.id
                WHERE u.id = ? AND u.status = 'active'
              `).bind(parseInt(body.targetUserId, 10)).first();
            } else if (body.pairCode) {
              const code = String(body.pairCode).trim();
              target = await env.DB.prepare(`
                SELECT u.id, u.name, u.identifier, rc.accept_remote
                FROM remote_codes rc JOIN users u ON u.id = rc.user_id
                WHERE rc.pair_code = ? AND u.status = 'active'
              `).bind(code).first();
            }

            if (!target) return Response.json({ error: "User or Pair Code not found." }, { status: 404 });
            if (target.id === auth.user.id) return Response.json({ error: "Cannot connect to your own device." }, { status: 400 });
            if (target.accept_remote === 0) return Response.json({ error: `${target.name} has Remote Print turned OFF.` }, { status: 403 });

            return Response.json({ ok: true, target: { id: target.id, name: target.name, identifier: target.identifier } });
          }

          if (path === "/api/remote/send" && request.method === "POST") {
            const body = await request.json().catch(() => ({}));
            const toUserId = body.toUserId === "self" ? auth.user.id : parseInt(body.toUserId, 10);
            const fromDeviceId = String(body.fromDeviceId || "").slice(0, 64);
            const rawData = String(body.data || "");

            if (!toUserId || !rawData) {
              return Response.json({ error: "Target user and data required." }, { status: 400 });
            }
            if (toUserId !== auth.user.id && auth.user.role !== "admin") {
              return Response.json({ error: "Only Admin can send Remote Prints to another user." }, { status: 403 });
            }
            if (rawData.length > 8500000) {
              return Response.json({ error: "Payload too large (max ~6 MB)." }, { status: 413 });
            }

            if (toUserId !== auth.user.id) {
              const targetStatus = await env.DB.prepare("SELECT accept_remote FROM remote_codes WHERE user_id = ?").bind(toUserId).first();
              if (targetStatus && targetStatus.accept_remote === 0) {
                return Response.json({ error: "Target user turned OFF Remote Print." }, { status: 403 });
              }
            }

            const allowedTypes = new Set(["print", "file", "aadhaar_sync"]);
            const jobType = allowedTypes.has(body.jobType) ? body.jobType : "print";
            const title = String(body.title || "Remote Job").slice(0, 120);
            const fileName = String(body.fileName || "remote-file.jpg").slice(0, 120);
            const mimeType = String(body.mimeType || "application/json").slice(0, 80);

            if (env.REMOTE_HUB && rawData.length <= 700000) {
              const wsSent = await pushToUserWebSocket(env, toUserId, {
                id: 0,
                from_name: auth.user.name,
                from_device_id: fromDeviceId,
                job_type: jobType,
                title,
                file_name: fileName,
                mime_type: mimeType,
                data: rawData
              });
              if (wsSent > 0) {
                if (jobType !== "aadhaar_sync") {
                  const lp = logUsage(env.DB, auth.user, "remote", jobType === "file" ? "send_file" : "remote_print", 0, `to #${toUserId}`);
                  if (ctx?.waitUntil) ctx.waitUntil(lp);
                }
                return Response.json({ ok: true, instantWs: true });
              }
            }

            const now = new Date().toISOString();
            let jobId = 0;

            if (rawData.length <= 260000) {
              const ins = await env.DB.prepare(
                "INSERT INTO remote_jobs (from_user_id, from_name, from_device_id, to_user_id, job_type, title, file_name, mime_type, inline_data, total_chunks, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'pending', ?)"
              ).bind(auth.user.id, auth.user.name, fromDeviceId, toUserId, jobType, title, fileName, mimeType, rawData, now).run();
              jobId = ins.meta?.last_row_id;
            } else {
              const CHUNK_SIZE = 220000;
              const totalChunks = Math.ceil(rawData.length / CHUNK_SIZE);
              const ins = await env.DB.prepare(
                "INSERT INTO remote_jobs (from_user_id, from_name, from_device_id, to_user_id, job_type, title, file_name, mime_type, inline_data, total_chunks, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, 'pending', ?)"
              ).bind(auth.user.id, auth.user.name, fromDeviceId, toUserId, jobType, title, fileName, mimeType, totalChunks, now).run();
              jobId = ins.meta?.last_row_id;

              const stmts = [];
              for (let i = 0; i < totalChunks; i++) {
                stmts.push(
                  env.DB.prepare("INSERT INTO remote_chunks (job_id, chunk_idx, chunk_data) VALUES (?, ?, ?)")
                    .bind(jobId, i, rawData.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE))
                );
              }
              if (stmts.length) await dbBatchSafe(env.DB, stmts);
            }

            if (env.REMOTE_HUB) {
              const wp = pushToUserWebSocket(env, toUserId, { job_type: "wake_poll", from_device_id: fromDeviceId });
              if (ctx?.waitUntil) ctx.waitUntil(wp);
            }
            if (jobType !== "aadhaar_sync") {
              const lp = logUsage(env.DB, auth.user, "remote", jobType === "file" ? "send_file" : "remote_print", 0, `to #${toUserId}`);
              if (ctx?.waitUntil) ctx.waitUntil(lp);
            }
            if (ctx?.waitUntil) ctx.waitUntil(cleanupOldRemoteJobs(env.DB));
            return Response.json({ ok: true, jobId });
          }

          if (path === "/api/remote/inbox" && request.method === "GET") {
            const deviceId = (url.searchParams.get("deviceId") || "").trim();
            const job = await env.DB.prepare(
              "SELECT id, from_name, from_device_id, job_type, title, file_name, mime_type, inline_data, total_chunks, created_at FROM remote_jobs WHERE to_user_id = ? AND status = 'pending' AND (from_device_id IS NULL OR from_device_id = '' OR from_device_id != ?) ORDER BY id ASC LIMIT 1"
            ).bind(auth.user.id, deviceId || "__none__").first();

            if (!job) return Response.json({ job: null });

            let fullData = job.inline_data || "";
            if (!fullData && job.total_chunks > 0) {
              const chRes = await env.DB.prepare(
                "SELECT chunk_idx, chunk_data FROM remote_chunks WHERE job_id = ? ORDER BY chunk_idx ASC"
              ).bind(job.id).all();
              fullData = (chRes.results || []).map((c) => c.chunk_data).join("");
            }

            if (job.job_type === "aadhaar_sync") {
              await env.DB.prepare("UPDATE remote_jobs SET status = 'done' WHERE id = ?").bind(job.id).run();
              if (job.total_chunks > 0 && ctx?.waitUntil) {
                ctx.waitUntil(env.DB.prepare("DELETE FROM remote_chunks WHERE job_id = ?").bind(job.id).run());
              }
            }

            return Response.json({
              job: {
                id: job.id,
                from_name: job.from_name,
                job_type: job.job_type,
                title: job.title,
                file_name: job.file_name,
                mime_type: job.mime_type,
                data: fullData
              }
            });
          }

          if (path === "/api/remote/ack" && request.method === "POST") {
            const body = await request.json().catch(() => ({}));
            const jobId = parseInt(body.jobId, 10);
            if (jobId) {
              await env.DB.batch([
                env.DB.prepare("UPDATE remote_jobs SET status = 'done' WHERE id = ? AND to_user_id = ?").bind(jobId, auth.user.id),
                env.DB.prepare("DELETE FROM remote_chunks WHERE job_id = ?").bind(jobId)
              ]);
            }
            return Response.json({ ok: true });
          }
        }

        if (path === "/api/auth/register" && request.method === "POST") {
          if (!env.DB) return Response.json({ error: "Database is not configured." }, { status: 500 });
          await ensureSchema(env.DB);
          const body = await request.json();
          const name = (body.name || "").trim();
          const rawId = (body.identifier || "").trim().toLowerCase();
          const identifier = normalizeIdentifier(rawId);
          const password = (body.password || "").toString().trim();

          if (!name || !identifier || password.length < 4) {
            return Response.json({ error: "Please enter your Name, Email/Mobile, and a Password (min. 4 characters)." }, { status: 400 });
          }

          const existing = await env.DB.prepare(
            "SELECT id FROM users WHERE identifier = ? OR lower(trim(identifier)) = ?"
          ).bind(identifier, rawId).first();
          if (existing) {
            return Response.json({ error: "This Email or Mobile number is already registered. Please sign in instead." }, { status: 409 });
          }

          const adminCount = await env.DB.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin'").first();
          const role = !adminCount || adminCount.c === 0 ? "admin" : "user";
          const pwHash = await hashPassword(password);
          const now = new Date().toISOString();

          await env.DB.prepare(
            "INSERT INTO users (name, identifier, password_hash, role, status, photos_count, last_active, created_at) VALUES (?, ?, ?, ?, 'active', 0, ?, ?)"
          ).bind(name, identifier, pwHash, role, now, now).run();

          const user = await env.DB.prepare(
            "SELECT id, name, identifier, role, status, photos_count, created_at FROM users WHERE identifier = ?"
          ).bind(identifier).first();

          if (!user) return Response.json({ error: "Could not complete registration. Please try again." }, { status: 500 });

          const token = await signToken({ uid: user.id, role: user.role }, env);
          return Response.json({ ok: true, token, user });
        }

        if (path === "/api/auth/login" && request.method === "POST") {
          if (!env.DB) return Response.json({ error: "Database is not configured." }, { status: 500 });
          await ensureSchema(env.DB);
          const body = await request.json();
          const rawId = (body.identifier || "").trim().toLowerCase();
          const identifier = normalizeIdentifier(rawId);
          const password = (body.password || "").toString().trim();
          const adminOnly = Boolean(body.adminOnly);

          if (!identifier || !password) {
            return Response.json({ error: "Please enter both your Email/Mobile and Password." }, { status: 400 });
          }

          const userRow = await env.DB.prepare(
            "SELECT * FROM users WHERE identifier = ? OR lower(trim(identifier)) = ? LIMIT 1"
          ).bind(identifier, rawId).first();

          if (!userRow) return Response.json({ error: "Account not found. Please register first." }, { status: 401 });
          if (userRow.status === "blocked") return Response.json({ error: "Your account has been suspended by the administrator." }, { status: 403 });

          const valid = await verifyPassword(password, userRow.password_hash);
          if (!valid) return Response.json({ error: "Incorrect password. Please try again." }, { status: 401 });
          if (adminOnly && userRow.role !== "admin") {
            return Response.json({ error: "This is a standard user account, not an Admin account. Please use User Login." }, { status: 403 });
          }

          const now = new Date().toISOString();
          await env.DB.prepare("UPDATE users SET last_active = ? WHERE id = ?").bind(now, userRow.id).run();
          const token = await signToken({ uid: userRow.id, role: userRow.role }, env);

          return Response.json({
            ok: true,
            token,
            user: {
              id: userRow.id,
              name: userRow.name,
              identifier: userRow.identifier,
              role: userRow.role,
              status: userRow.status,
              photos_count: userRow.photos_count
            }
          });
        }

        if (path === "/api/track" && request.method === "POST") {
          if (!env.DB) return Response.json({ ok: true });
          const auth = await getAuthContext(request, env);
          const body = await request.json().catch(() => ({}));
          await logUsage(
            env.DB,
            auth.user,
            String(body.feature || "unknown").slice(0, 40),
            String(body.action || "use").slice(0, 40),
            Math.max(0, parseInt(body.photos || 0, 10) || 0),
            String(body.meta || "").slice(0, 120)
          );
          return Response.json({ ok: true });
        }

        if (path.startsWith("/api/admin/")) {
          const auth = await getAuthContext(request, env);
          if (!auth.user || auth.user.role !== "admin") {
            return Response.json({ error: "Administrator access required." }, { status: 403 });
          }
          await ensureSchema(env.DB);

          if (path === "/api/admin/overview" && request.method === "GET") {
            const usersRes = await env.DB.prepare("SELECT id, name, identifier, role, status, photos_count, last_active, created_at FROM users ORDER BY id DESC").all();
            const featureRes = await env.DB.prepare(
              "SELECT user_id, feature, COUNT(*) as uses, SUM(photos_added) as photos FROM usage_logs GROUP BY user_id, feature"
            ).all();
            const totals = await env.DB.prepare(
              "SELECT COUNT(*) as total_actions, COALESCE(SUM(photos_added), 0) as total_photos FROM usage_logs"
            ).first();
            const recent = await env.DB.prepare(
              "SELECT id, user_label, feature, action, photos_added, meta, created_at FROM usage_logs ORDER BY id DESC LIMIT 40"
            ).all();
            const links = await env.DB.prepare("SELECT id, title, url, category, badge FROM custom_links ORDER BY id DESC").all();
            const reqLogin = await isLoginRequired(env.DB);
            const notice = await env.DB.prepare("SELECT value FROM settings WHERE key = 'notice_text'").first();
            const alertNotice = await getAlertNotice(env.DB);

            return Response.json({
              users: usersRes.results || [],
              featureStats: featureRes.results || [],
              totals: totals || { total_actions: 0, total_photos: 0 },
              recent: recent.results || [],
              links: links.results || [],
              requireLogin: reqLogin,
              notice: notice?.value || "",
              alertNotice
            });
          }

          if (path === "/api/admin/user-action" && request.method === "POST") {
            const body = await request.json();
            const targetId = parseInt(body.userId, 10);
            if (!targetId) return Response.json({ error: "Invalid user ID." }, { status: 400 });
            if (targetId === auth.user.id && (body.action === "block" || body.action === "delete")) {
              return Response.json({ error: "You cannot block or delete your own admin account." }, { status: 400 });
            }
            if (body.action === "block") {
              await env.DB.prepare("UPDATE users SET status = 'blocked' WHERE id = ?").bind(targetId).run();
            } else if (body.action === "unblock") {
              await env.DB.prepare("UPDATE users SET status = 'active' WHERE id = ?").bind(targetId).run();
            } else if (body.action === "make_admin") {
              await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = ?").bind(targetId).run();
            } else if (body.action === "delete") {
              await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(targetId).run();
            } else if (body.action === "reset_password") {
              const np = (body.newPassword || "").toString().trim();
              if (np.length < 4) return Response.json({ error: "Password must be min 4 characters." }, { status: 400 });
              const newHash = await hashPassword(np);
              await env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(newHash, targetId).run();
            }
            return Response.json({ ok: true });
          }

          if (path === "/api/admin/settings" && request.method === "POST") {
            const body = await request.json();
            if (typeof body.requireLogin === "boolean") {
              await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").bind(LOCK_KEY, body.requireLogin ? "1" : "0").run();
            }
            if (typeof body.notice === "string") {
              await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('notice_text', ?)").bind(body.notice.trim()).run();
            }
            if (body.alertNotice && typeof body.alertNotice === "object") {
              const payload = {
                enabled: Boolean(body.alertNotice.enabled),
                title: String(body.alertNotice.title || "Important Notice").trim().slice(0, 100),
                message: String(body.alertNotice.message || "").trim().slice(0, 1200),
                type: ["info", "update", "warning", "urgent"].includes(body.alertNotice.type) ? body.alertNotice.type : "info",
                version: Date.now()
              };
              await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('alert_notice', ?)").bind(JSON.stringify(payload)).run();
            }
            return Response.json({ ok: true });
          }

          if (path === "/api/admin/links" && request.method === "POST") {
            const body = await request.json();
            const title = (body.title || "").trim();
            const linkUrl = (body.url || "").trim();
            const category = body.category === "vacancy" ? "vacancy" : "portal";
            const badge = (body.badge || "").trim().slice(0, 12);
            if (!title || !linkUrl.startsWith("http")) {
              return Response.json({ error: "Please enter a valid title and an https:// URL." }, { status: 400 });
            }
            await env.DB.prepare(
              "INSERT INTO custom_links (title, url, category, badge, created_at) VALUES (?, ?, ?, ?, ?)"
            ).bind(title, linkUrl, category, badge, new Date().toISOString()).run();
            return Response.json({ ok: true });
          }

          if (path === "/api/admin/links" && request.method === "DELETE") {
            const id = parseInt(url.searchParams.get("id") || "0", 10);
            if (id) await env.DB.prepare("DELETE FROM custom_links WHERE id = ?").bind(id).run();
            return Response.json({ ok: true });
          }
        }

        if (path === "/api/ocr" || path === "/api/chat" || path === "/api/image-edit" || path === "/api/extract-face-box") {
          if (request.method !== "POST") return Response.json({ error: "Method not allowed." }, { status: 405 });
          const auth = await getAuthContext(request, env);
          if (await isLoginRequired(env.DB) && !auth.user) {
            return Response.json({ error: "Please register or sign in to use this feature.", authRequired: true }, { status: 401 });
          }
          if (!env.GEMINI_API_KEY) return Response.json({ error: "GEMINI_API_KEY is not configured." }, { status: 500 });

          const body = await request.json();

          if (path === "/api/extract-face-box") {
            if (!body.image?.data) return Response.json({ ok: false, error: "Image required." }, { status: 400 });
            const faceRes = await callGeminiExtractFaceBox(env.GEMINI_API_KEY, body.image);
            if (faceRes.ok) await logUsage(env.DB, auth.user, "photoextract", "extract", 1, faceRes.model || "");
            return Response.json(faceRes, { status: faceRes.ok ? 200 : 502 });
          }

          if (path === "/api/ocr") {
            if (!body.image?.data) return Response.json({ error: "An image is required for OCR." }, { status: 400 });
            const ocrRes = await callGeminiOcr(env.GEMINI_API_KEY, body.image);
            if (!ocrRes.ok) return Response.json({ error: ocrRes.error }, { status: 502 });
            await logUsage(env.DB, auth.user, "ocr", "extract", 0, ocrRes.fields?.doc_type || "");
            return Response.json(ocrRes);
          }

          if (path === "/api/image-edit") {
            const prompt = (body.prompt || "").toString().trim();
            if (!prompt) return Response.json({ error: "Prompt is required." }, { status: 400 });
            const imgRes = await callGeminiImage(env.GEMINI_API_KEY, prompt, body.image || null);
            if (!imgRes.ok) return Response.json(imgRes, { status: imgRes.billingRequired ? 200 : 502 });
            return Response.json(imgRes);
          }

          if (Array.isArray(body.agentContents) && body.agentContents.length) {
            const result = await callGeminiAgent(env.GEMINI_API_KEY, body.agentContents, body.appContext || null);
            if (!result.ok) return Response.json({ error: result.error }, { status: 502 });
            return Response.json(result);
          }

          const history = Array.isArray(body.history) ? body.history.slice(-10) : [];
          const message = (body.message || "").toString().trim();
          const image = body.image || null;
          if (!message && !image) return Response.json({ error: "Message or image is required." }, { status: 400 });

          const contents = [];
          for (const h of history) {
            if (h && (h.role === "user" || h.role === "model") && h.text) {
              contents.push({ role: h.role, parts: [{ text: String(h.text).slice(0, 4000) }] });
            }
          }

          const userParts = [];
          if (image?.data && image?.mimeType) userParts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
          userParts.push({ text: message || "Analyze this image and help me." });

          if (contents.length && contents[contents.length - 1].role === "user") {
            contents[contents.length - 1].parts.push(...userParts);
          } else {
            contents.push({ role: "user", parts: userParts });
          }

          const result = await callGeminiAgent(env.GEMINI_API_KEY, contents, body.appContext || null);
          if (!result.ok) return Response.json({ error: result.error }, { status: 502 });

          await logUsage(env.DB, auth.user, "aichat", "prompt", 0, "");
          return Response.json({ ...result, sentUserContent: { role: "user", parts: userParts } });
        }

        return Response.json({ error: "API route not found." }, { status: 404 });
      } catch (err) {
        return Response.json({ error: err.message || "Internal server error." }, { status: 500 });
      }
    }

    return env.ASSETS.fetch(request);
  }
};

async function dbBatchSafe(db, stmts) {
  for (let i = 0; i < stmts.length; i += 20) {
    await db.batch(stmts.slice(i, i + 20));
  }
}
