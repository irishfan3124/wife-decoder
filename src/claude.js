import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { decodeSchema, softenSchema, systems, userMessage } from "./prompts.js";

const MODEL = "claude-opus-5-6";
const formats = {
  soften: betaZodOutputFormat(softenSchema),
  decode: betaZodOutputFormat(decodeSchema),
};

export async function translate(mode, fields, apiKey, signal) {
  // Safe here because the key belongs to the visitor and stays in their browser.
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const response = await client.beta.messages.parse(
    {
      model: MODEL,
      max_tokens: 16000,
      system: systems[mode],
      messages: [{ role: "user", content: userMessage(mode, fields) }],
      output_config: { effort: "low", format: formats[mode] },
      // If the model declines, the API retries on its default backup model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    },
    { signal, timeout: 90_000 },
  );
  if (response.stop_reason === "refusal") throw new Error("Claude declined to work on this message. Try rewording it.");
  if (response.stop_reason !== "end_turn" || !response.parsed_output) {
    throw new Error("The answer came back incomplete. Try again.");
  }
  return response.parsed_output;
}

export function explain(error) {
  if (error instanceof Anthropic.AuthenticationError)
    return "That API key wasn't accepted. Check it and paste it in again.";
  if (error instanceof Anthropic.PermissionDeniedError || error instanceof Anthropic.NotFoundError)
    return "This API key doesn't have access to the model the app uses.";
  if (error instanceof Anthropic.PaymentRequiredError)
    return "Your Claude API account needs credit. Check billing in the Claude Console.";
  if (error instanceof Anthropic.RateLimitError) return "Too many requests right now. Wait a minute, then try again.";
  if (error instanceof Anthropic.APIConnectionError)
    return "Couldn't reach Claude. Check your connection, then try again.";
  if (error instanceof Anthropic.InternalServerError) return "Claude is having trouble right now. Try again shortly.";
  if (error instanceof Anthropic.APIError) return `Claude returned an error: ${error.message}`;
  if (error instanceof Anthropic.AnthropicError) return "The answer came back garbled. Try again.";
  return error.message;
}
