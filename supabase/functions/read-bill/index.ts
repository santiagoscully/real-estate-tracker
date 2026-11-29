// Supabase Edge Function: reads a photographed bill with Claude and returns Claude's text reply.
// The app sends { prompt, image (base64), mediaType }; your Anthropic API key stays here as the
// ANTHROPIC_API_KEY secret and never reaches the phone. Only signed-in users can call it
// (keep "Enforce JWT verification" on).
import Anthropic from "npm:@anthropic-ai/sdk";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return json({ code: "no_key", error: "ANTHROPIC_API_KEY is not set" }, 503);

  let input: { prompt?: string; image?: string; mediaType?: string };
  try { input = await req.json(); } catch { return json({ code: "bad_request", error: "Body must be JSON" }, 400); }
  const { prompt, image } = input;
  const mediaType = TYPES.includes(input.mediaType ?? "") ? input.mediaType! : "image/jpeg";
  if (!prompt || !image) return json({ code: "bad_request", error: "prompt and image are required" }, 400);
  if (prompt.length > 20000 || image.length > 7_000_000) return json({ code: "too_large", error: "Photo or prompt too large" }, 413);

  const client = new Anthropic({ apiKey });
  try {
    const response = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      output_config: { effort: "low" },
      // If Claude declines on safety grounds, the API retries on a suitable fallback model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mediaType, data: image } },
          { type: "text", text: prompt },
        ],
      }],
    } as never);
    if (response.stop_reason === "refusal") return json({ code: "refused", error: "Claude couldn't read this document" }, 422);
    const text = response.content.filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("");
    return json({ text });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return json({ code: "rate_limited", error: "Too many requests" }, 429);
    if (e instanceof Anthropic.AuthenticationError) return json({ code: "no_key", error: "The Anthropic API key was rejected" }, 503);
    if (e instanceof Anthropic.APIError) return json({ code: "failed", error: e.message }, 502);
    return json({ code: "failed", error: String(e) }, 500);
  }
});
