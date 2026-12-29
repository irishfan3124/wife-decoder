import { z } from "zod";

const softenSchema = z.object({
  rewrite: z.string().describe("The friendlier text, ready to send"),
  shorter: z.string().describe("A shorter version, one sentence if possible"),
  stings: z
    .array(z.object({ phrase: z.string(), why: z.string() }))
    .describe("Up to 3 exact phrases from the draft that could hurt, and why. Empty if none."),
  heads_up: z.string().describe("A problem that better wording won't fix, or an empty string"),
});

const decodeSchema = z.object({
  likely_meaning: z.string().describe("The most likely meaning, in plain words"),
  tone: z.string().describe("The tone in one to four words"),
  confidence: z.enum(["low", "medium", "high"]),
  clues: z
    .array(z.object({ phrase: z.string(), reading: z.string() }))
    .describe("Up to 3 exact phrases from the message and what each suggests"),
  other_readings: z.array(z.string()).describe("One or two other plausible readings"),
  reply: z.string().describe("A kind reply, ready to send"),
  ask: z.string().describe("One gentle question that would clear up what was meant"),
  heads_up: z.string().describe("Something serious that needs more than a text, or an empty string"),
});

export const schemas = { soften: softenSchema, decode: decodeSchema };
