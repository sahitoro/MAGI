import { serveStdio } from "./src/mcpServer.ts";

function parseAllowedRoot(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--root" && argv[i + 1]) {
      return argv[i + 1];
    }
  }
  return process.env.MAGI_EXEC_ROOT || undefined;
}

serveStdio(parseAllowedRoot(process.argv.slice(2)));
