// One Sarvam chat completion, to check the key and SDK work.
// Run: node --env-file=.env scripts/sarvam-chat.mjs
import { SarvamAIClient } from "sarvamai";

const apiSubscriptionKey = process.env.SARVAM_API_KEY;
if (!apiSubscriptionKey) {
  console.error("SARVAM_API_KEY is not set. Add it to .env.");
  process.exit(1);
}

const client = new SarvamAIClient({ apiSubscriptionKey });

const response = await client.chat.completionsV2({
  model: "sarvam-105b",
  messages: [{ role: "user", content: "Say hello in Hindi and Kannada, one line each." }],
  max_tokens: 4000, // reasoning counts toward this; a low cap can return empty content
});

console.log(response.choices[0].message.content);
