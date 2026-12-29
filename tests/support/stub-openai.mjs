// Preloaded into `npm run ai:check` by its test: replaces the transport, so that
// nothing reaches OpenAI. The answer of a cancelled run never ends.
const cancels = process.argv.includes("--cancel");

const sse = (event) => `data: ${JSON.stringify(event)}\n\n`;
const delta = (text) => sse({ type: "response.output_text.delta", delta: text });

globalThis.fetch = async (url, init) => {
  const { input } = JSON.parse(init.body);

  if (String(url).endsWith("/embeddings")) {
    return Response.json({
      data: input.map((_, index) => ({
        index,
        embedding: new Array(1536).fill(0),
      })),
      usage: { prompt_tokens: 12 },
    });
  }

  const usage = { input_tokens: 21, output_tokens: 7 };
  const body = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      const send = (chunk) => controller.enqueue(encoder.encode(chunk));

      send(delta("one "));
      if (cancels) return;
      send(delta("two"));
      send(sse({ type: "response.completed", response: { usage } }));
      controller.close();
    },
  });

  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
};
