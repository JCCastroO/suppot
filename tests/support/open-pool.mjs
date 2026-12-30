// Preloaded into the command-line scripts by their test: an open pool would keep
// the process alive until its idle connections close.
process.on("exit", () => {
  const pool = globalThis.suppotPool;

  if (pool && !pool.ended) process.stderr.write("The pool was left open\n");
});
