import { env } from "../config/env.js";
import { AppError } from "../middlewares/errorHandler.js";

export function isAiConfigured(): boolean {
  return Boolean(env.aiApiKey && !env.aiApiKey.includes("your_ai_provider"));
}

function parseAiJsonResponse<T>(rawText: string): T {
  const cleaned = rawText
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned || "{}") as T;
  } catch {
    throw new AppError("AI provider returned an invalid response format.", 502);
  }
}

export async function callStructuredAiProvider<T>(params: {
  systemInstruction: string;
  userPrompt: string;
  temperature?: number;
}): Promise<T> {
  if (!isAiConfigured()) {
    throw new AppError(
      "AI recommendation service is not configured. Set AI_API_KEY in server .env.",
      503
    );
  }

  const apiKey = env.aiApiKey;
  const temperature = params.temperature ?? 0.25;

  if (apiKey.startsWith("sk-")) {
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: params.systemInstruction },
          { role: "user", content: params.userPrompt },
        ],
        temperature,
      }),
    });

    if (!response.ok) {
      throw new AppError(`AI provider request failed (${response.status}).`, 502);
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawText = payload.choices?.[0]?.message?.content ?? "{}";
    return parseAiJsonResponse<T>(rawText);
  }

  const geminiUrl =
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent";

  const response = await fetch(geminiUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: params.systemInstruction }],
      },
      contents: [{ parts: [{ text: params.userPrompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        temperature,
      },
    }),
  });

  if (!response.ok) {
    throw new AppError(`AI provider request failed (${response.status}).`, 502);
  }

  const payload = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const rawText = payload.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}";
  return parseAiJsonResponse<T>(rawText);
}
