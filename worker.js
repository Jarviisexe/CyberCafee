const SYSTEM_PROMPT = `You are DocStudio AI, a fast helpful assistant inside the DocStudio Pro web app (India Cyber Cafe / Document Print Studio).
Reply concisely in the same language as the user (Hinglish, Hindi, or English).

Available tools inside this website:
- "cardPrintTab": e-Aadhaar PDF unlock & 1-3 joint cards on A4
- "aadhaarTab": Front & Back Aadhaar scan on A4 (filters: magic, bw, bright, original; sizes: small, medium, large)
- "passportTab": Passport Photo 1.2x1.5 inch A4 sheet (modes: 1=Person 6/row, 2=2 Person 3+3, 3=Multiperson 2+2+2; rows: 1-6; filters: none, bright, warm, bw)
- "multiTab": Combine up to 50 pages into PDF/JPG
- "resizeTab": Compress/Resize PDF, JPG, PNG to target KB/MB
- "ageTab": Age Calculator (DD/MM/YYYY)

If the user asks to open a tool, send their attached photo to a tool, edit their attached photo, change a filter/mode, or calculate age, append ONE action tag at the VERY END of your reply on a new line:
[[ACTION:{"type":"open_tab","tab":"passportTab"}]]
[[ACTION:{"type":"send_to_passport"}]]
[[ACTION:{"type":"send_to_aadhaar"}]]
[[ACTION:{"type":"send_to_cardprint"}]]
[[ACTION:{"type":"send_to_multi"}]]
[[ACTION:{"type":"send_to_resize","size":100,"unit":"KB"}]]
[[ACTION:{"type":"aadhaar_filter","filter":"bw"}]]
[[ACTION:{"type":"aadhaar_size","size":"large"}]]
[[ACTION:{"type":"passport_mode","mode":2}]]
[[ACTION:{"type":"passport_rows","rows":2}]]
[[ACTION:{"type":"passport_tone","tone":"bw"}]]
[[ACTION:{"type":"edit_chat_image","effect":"bw"}]] (effect can be: "bw", "bright", "contrast", "rotate90")
[[ACTION:{"type":"calc_age","dob":"15/08/2000"}]]

Only include an ACTION tag when the user actually wants to trigger or change something on the website or edit the attached image.`;

async function callGemini(apiKey, contents) {
  const models = ["gemini-3.5-flash-lite", "gemini-3.8-flash"];
  let lastError = "Gemini request failed";

  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: SYSTEM_PROMPT }]
        },
        contents
      })
    });

    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.candidates?.[0]?.content?.parts) {
      const text = data.candidates[0].content.parts
        .map((p) => p.text || "")
        .join("")
        .trim();
      return { ok: true, text, model };
    }

    lastError = data?.error?.message || `HTTP ${res.status}`;
    if (res.status !== 404 && res.status !== 503) break;
  }

  return { ok: false, error: lastError };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/chat") {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type"
          }
        });
      }

      if (request.method !== "POST") {
        return Response.json({ error: "Method not allowed" }, { status: 405 });
      }

      if (!env.GEMINI_API_KEY) {
        return Response.json(
          {
            error:
              "GEMINI_API_KEY missing! Cloudflare Worker Settings -> Runtime variables and secrets mein GEMINI_API_KEY add karein."
          },
          { status: 500 }
        );
      }

      try {
        const body = await request.json();
        const history = Array.isArray(body.history) ? body.history.slice(-10) : [];
        const message = (body.message || "").toString().trim();
        const image = body.image || null;

        if (!message && !image) {
          return Response.json({ error: "Message or image required" }, { status: 400 });
        }

        const contents = [];
        for (const h of history) {
          if (h && (h.role === "user" || h.role === "model") && h.text) {
            contents.push({
              role: h.role,
              parts: [{ text: String(h.text).slice(0, 3000) }]
            });
          }
        }

        const userParts = [];
        if (image && image.data && image.mimeType) {
          userParts.push({
            inlineData: {
              mimeType: image.mimeType,
              data: image.data
            }
          });
        }
        userParts.push({
          text: message || "Is image ko analyze karo aur batao main kya kar sakta hoon."
        });

        if (contents.length && contents[contents.length - 1].role === "user") {
          contents[contents.length - 1].parts.push(...userParts);
        } else {
          contents.push({ role: "user", parts: userParts });
        }

        const result = await callGemini(env.GEMINI_API_KEY, contents);
        if (!result.ok) {
          return Response.json({ error: result.error }, { status: 502 });
        }

        return Response.json({ reply: result.text, model: result.model });
      } catch (err) {
        return Response.json({ error: err.message || "Server error" }, { status: 500 });
      }
    }

    return env.ASSETS.fetch(request);
  }
};
