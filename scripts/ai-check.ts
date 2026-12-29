// Proves both calls of the OpenAI adapter against the real API, for a few cents
// at most. `--cancel` aborts the answer after its first text.
// Run it with `npm run ai:check` (ADR 0009).
import { getAiProvider, type AiProvider } from "@/shared/ai";
import { getAiConfig } from "@/shared/config";

const texts = [
  "Refunds are paid within five working days.",
  "Orders are shipped on weekdays.",
];

async function checkEmbeddings(provider: AiProvider): Promise<boolean> {
  const result = await provider.embed(texts);

  if (!result.ok) {
    console.error(`Embedding failed: ${result.error.code}`);
    return false;
  }

  const { vectors, usage } = result.value;
  console.log(`Vector lengths: ${vectors.map((v) => v.length).join(", ")}`);
  console.log(
    `Embedding usage: ${usage.inputTokens} input, ${usage.outputTokens} output tokens`,
  );
  return true;
}

async function checkAnswer(
  provider: AiProvider,
  cancel: boolean,
): Promise<boolean> {
  const controller = new AbortController();
  const events = provider.streamAnswer(
    {
      instructions: "Do what the user asks, with no introduction.",
      messages: [{ role: "user", content: "Count from 1 to 40 in words." }],
      maxOutputTokens: 400,
    },
    controller.signal,
  );
  const started = Date.now();

  console.log("Answer:");
  for await (const event of events) {
    if (event.type === "delta") {
      process.stdout.write(event.text);
      if (cancel) controller.abort();
      continue;
    }

    process.stdout.write("\n");

    if (event.type === "completed") {
      const { inputTokens, outputTokens } = event.usage;
      console.log(
        `Answer usage: ${inputTokens} input, ${outputTokens} output tokens`,
      );
      // With --cancel there must be no completed answer.
      return !cancel;
    }
    if (controller.signal.aborted) {
      console.log(
        `Cancelled after the first text, ${Date.now() - started} ms after the request. No usage is known.`,
      );
      return true;
    }
    console.error(`Answer failed: ${event.code}`);
  }
  return false;
}

async function main(): Promise<void> {
  try {
    // Variables that are already set win over the file.
    process.loadEnvFile(".env.local");
  } catch {
    console.error("Could not read .env.local. Create it from .env.example.");
    process.exitCode = 1;
    return;
  }

  if (getAiConfig().AI_PROVIDER === "fake") {
    console.error(
      "AI_PROVIDER is fake, so there is nothing to check. Set AI_PROVIDER=openai and OPENAI_API_KEY in .env.local.",
    );
    process.exitCode = 1;
    return;
  }

  const provider = getAiProvider();
  const embedded = await checkEmbeddings(provider);
  const answered =
    embedded &&
    (await checkAnswer(provider, process.argv.includes("--cancel")));

  if (!answered) process.exitCode = 1;
}

// No top-level await: the package is not an ES module.
void main().catch((error: unknown) => {
  // A ConfigError names variables only, never their values.
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exitCode = 1;
});
