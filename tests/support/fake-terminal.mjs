// Preloaded into a script whose input is a pipe, to make it read the pipe as a
// terminal. It reports on stderr each change of the echo (raw) mode.
process.stdin.isTTY = true;
process.stdin.setRawMode = (raw) => {
  process.stderr.write(`<raw:${raw}>`);
  return process.stdin;
};
