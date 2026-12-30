// Searches the imported documents, to verify retrieval (spec 05). It prints where
// each result is, never its text.
// Run it with `npm run search -- "<question>"` (ADR 0009).
import { searchChunks } from "@/features/knowledge";

import { runCommand } from "./run-command";

async function search(args: string[]): Promise<boolean> {
  const question = args[0]?.trim();
  // More than one argument is a question without its quotes.
  if (args.length !== 1 || !question) {
    console.error('Usage: npm run search -- "<question>"');
    return false;
  }

  const result = await searchChunks(question);
  if (!result.ok) {
    console.error(`Search failed: ${result.error.code}`);
    return false;
  }

  const { chunks } = result.value;
  if (chunks.length === 0) console.log("No results.");
  chunks.forEach(({ documentName, page, similarity }, index) => {
    console.log(
      `${index + 1}. ${documentName}, page ${page}, similarity ${similarity.toFixed(3)}`,
    );
  });
  return true;
}

runCommand(() => search(process.argv.slice(2)));
