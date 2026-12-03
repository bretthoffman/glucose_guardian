/**
 * "Log Medicine" bottle scanner (see internal/medicine-lookup). Identifies the product only; the
 * family types how much was given. Nothing here is stored or tied to a patient.
 *   POST /medicine/barcode      { code }                  → 200 match · 404 { found: false } · 400
 *   POST /medicine/label-photo  { photoBase64, mimeType } → 200 match · 200 { found: false } · 400
 */
import { Router, type IRouter } from "express";
import OpenAI from "openai";
import { LABEL_PROMPT, lookupMedicineBarcode, normalizeMedicineBarcode, parseLabelReply } from "../medicine-lookup";

const router: IRouter = Router();

router.post("/barcode", async (req, res) => {
  const raw = (req.body as { code?: unknown } | undefined)?.code;
  const code = typeof raw === "string" ? normalizeMedicineBarcode(raw) : null;
  if (!code) {
    res.status(400).json({ error: "code must be a 10 to 14 digit barcode" });
    return;
  }
  try {
    const match = await lookupMedicineBarcode(code, {
      fetch: (url) => fetch(url),
      apiKey: process.env.OPENFDA_API_KEY,
    });
    if (!match) {
      res.status(404).json({ found: false, barcode: code });
      return;
    }
    res.json(match);
  } catch (e) {
    console.error("[medicine] barcode lookup", e);
    res.status(502).json({ error: "The drug list didn't answer. Try a label photo instead." });
  }
});

router.post("/label-photo", async (req, res) => {
  const body = (req.body ?? {}) as { photoBase64?: unknown; mimeType?: unknown };
  if (typeof body.photoBase64 !== "string" || !body.photoBase64) {
    res.status(400).json({ error: "photoBase64 is required" });
    return;
  }
  const photoBase64 = body.photoBase64.replace(/\s/g, "");
  const rawMime = typeof body.mimeType === "string" ? body.mimeType.toLowerCase() : "image/jpeg";
  const mimeType = rawMime.includes("heic") || rawMime.includes("heif") ? "image/jpeg" : rawMime;
  try {
    const openai = new OpenAI({
      apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY!,
      baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
      fetch: globalThis.fetch,
    });
    const response = await openai.chat.completions.create({
      model: "openai/gpt-5.2",
      max_completion_tokens: 300,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: LABEL_PROMPT },
            { type: "image_url", image_url: { url: `data:${mimeType};base64,${photoBase64}` } },
          ],
        },
      ],
    });
    const match = parseLabelReply(response.choices[0]?.message?.content ?? "");
    res.json(match ?? { found: false });
  } catch (e) {
    console.error("[medicine] label photo", e);
    res.status(500).json({ error: "Couldn't read the label. Try again or type the name." });
  }
});

export default router;
