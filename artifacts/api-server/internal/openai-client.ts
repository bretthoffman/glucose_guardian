import OpenAI from "openai";

/**
 * Single place for LLM client policy. Vercel kills the function at 60s,
 * so timeout × (1 + maxRetries) must stay under that budget.
 */
export function makeOpenAI(): OpenAI {
  return new OpenAI({
    apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY!,
    baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
    fetch: globalThis.fetch,
    timeout: 25_000,
    maxRetries: 1,
  });
}
