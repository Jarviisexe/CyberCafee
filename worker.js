const SYSTEM_PROMPT = `You are a full, general-purpose Gemini AI assistant integrated inside DocStudio Pro.
Answer ANY question on ANY topic (general knowledge, coding, writing, applications, form-filling help, study, business, translation, OCR text extraction from images, or anything else) thoroughly, naturally, and helpfully. Match the user's language (Hinglish, Hindi, or English).

You have FULL FREEDOM to help the user both inside chat (even for features not in the website buttons) AND by controlling website tools.

Available website tabs:
- "cardPrintTab": e-Aadhaar PDF unlock & 1-3 joint cards on A4
- "aadhaarTab": Front & Back Aadhaar scan on A4 (filters: magic, bw, bright, original; sizes: small, medium, large)
- "passportTab": Passport Photo 1.2x1.5 inch A4 sheet (modes: 1=Person 6/row, 2=2 Person 3+3, 3=Multiperson 2+2+2; rows: 1-6; filters: none, bright, warm, bw)
- "multiTab": Combine up to 50 pages into PDF/JPG
- "resizeTab": Compress/Resize PDF, JPG, PNG to target KB/MB
- "ageTab": Age Calculator (DD/MM/YYYY)

When the user wants you to PERFORM an action or edit/generate an image, append ONE action tag at the VERY END of your reply on a new line:

1) Background removal / background color change on attached photo (works FREE in browser):
[[ACTION:{"type":"remove_bg","bg":"transparent"}]]
(Use "transparent" if user wants BG removed/transparent PNG, or a hex color like "#ffffff", "#2563eb", "#dbeafe", "#dc2626", "#f1f5f9" if they ask for a specific background color)

2) Direct photo edits right inside chat (works FREE in browser):
[[ACTION:{"type":"edit_chat_image","effect":"bw"}]]
Supported effects:
- "bw" (black & white)
- "bright" (brighten & enhance)
- "contrast" (high contrast & vibrant)
- "sharpen" (crisp sharpness)
- "blur" (soft blur)
- "rotate90" (rotate 90 deg)
- "rotate180" (rotate 180 deg)
- "fliph" (mirror horizontal)
- "flipv" (flip vertical)
- "crop_passport" (crop to 1.2:1.5 passport ratio)
- "to_pdf" (convert image to downloadable PDF)
- "compress_kb" (also add "kb":100 to compress to exact KB)

3) AI Image Generation or Complex AI Photo Editing (change clothes, remove objects, generate new image, restore old photo):
[[ACTION:{"type":"ai_image_edit","prompt":"detailed English prompt describing the edit or new image"}]]

4) Website Tool Controls:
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
[[ACTION:{"type":"calc_age","dob":"15/08/2000"}]]

Only include an ACTION tag when the user actually asks to do/edit/generate/open/change something.`;

async function callGeminiText(apiKey, contents) {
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
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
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

async function callGeminiImage(apiKey, prompt, image) {
  const models = ["gemini-nano-banana-2.1", "gemini-3.1-flash-lite-image", "gemini-3.1-flash-image"];
  let lastError = "Image generation failed";
  let lastStatus = 500;

  const parts = [];
  if (image && image.data && image.mimeType) {
    parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
  }
  parts.push({ text: prompt });

  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: {
          responseModalities: ["TEXT", "IMAGE"]
        }
      })
    });

    const data = await res.json().catch(() => ({}));
    lastStatus = res.status;

    if (res.ok && data?.candidates?.[0]?.content?.parts) {
      let outImage = null;
      let outText = "";
      for (const p of data.candidates[0].content.parts) {
        if (p.inlineData?.data) {
          outImage = {
            mimeType: p.inlineData.mimeType || "image/png",
            data: p.inlineData.data
          };
        } else if (p.text) {
          outText += p.text;
        }
      }
      if (outImage) {
        return { ok: true, image: outImage, text: outText.trim(), model };
      }
    }

    lastError = data?.error?.message || `HTTP ${res.status}`;
    if (res.status === 429 || res.status === 403) {
      return { ok: false, billingRequired: true, status: res.status, error: lastError };
    }
    if (res.status !== 404 && res.status !== 503) break;
  }

  return { ok: false, billingRequired: lastStatus === 429, error: lastError };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/chat" || url.pathname === "/api/image-edit") {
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
          { error: "GEMINI_API_KEY missing in Cloudflare Runtime variables and secrets." },
          { status: 500 }
        );
      }

      try {
        const body = await request.json();

        if (url.pathname === "/api/image-edit") {
          const prompt = (body.prompt || "").toString().trim();
          const image = body.image || null;
          if (!prompt) return Response.json({ error: "Prompt required" }, { status: 400 });

          const imgRes = await callGeminiImage(env.GEMINI_API_KEY, prompt, image);
          if (!imgRes.ok) {
            return Response.json(imgRes, { status: imgRes.billingRequired ? 200 : 502 });
          }
          return Response.json(imgRes);
        }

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
              parts: [{ text: String(h.text).slice(0, 4000) }]
            });
          }
        }

        const userParts = [];
        if (image && image.data && image.mimeType) {
          userParts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
        }
        userParts.push({ text: message || "Analyze this image and help me." });

        if (contents.length && contents[contents.length - 1].role === "user") {
          contents[contents.length - 1].parts.push(...userParts);
        } else {
          contents.push({ role: "user", parts: userParts });
        }

        const result = await callGeminiText(env.GEMINI_API_KEY, contents);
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
