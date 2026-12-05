/**
 * Store-builder MCP server over stdio, for local MCP clients (Claude Desktop, Claude Code,
 * the MCP inspector). Runs the same core in-process as the app, so it needs the app's server
 * env: DATABASE_URL, AUTH_SECRET, AUTH_URL (approval and preview links), DEMO_OWNER_EMAIL,
 * ANTHROPIC_API_KEY (text / image reading), STORE_BUILDER_BLOB_READ_WRITE_TOKEN (private draft
 * images; BLOB_READ_WRITE_TOKEN too, to copy photos into a created store), and
 *
 *   AWAAZDO_API_KEY=awzk_…   a key from admin → Agent API keys; its owner owns every draft.
 *
 *   npx tsx --env-file=.env.local scripts/store-builder/mcp-stdio.ts
 *
 * The key is checked once at start (exit 1 with a message on stderr if missing or invalid).
 * Approval still happens only on /approve/<id> in the owner's signed-in browser.
 *
 * stdout carries the MCP protocol and nothing else: the app logger and console output are
 * sent to stderr. Never prints the key.
 */

// 1. Logs to stderr. pino (lib/logger.ts) opens process.stdout.fd when the module loads, so
//    point that at fd 2 while it loads, then put it back for the protocol stream.
const fdDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "fd");
Object.defineProperty(process.stdout, "fd", { value: 2, configurable: true });
const toStderr = (...args: unknown[]) => console.error(...args);
console.log = toStderr;
console.info = toStderr;
console.debug = toStderr;

type JSONRPCMessage = import("@modelcontextprotocol/sdk/types.js").JSONRPCMessage;

function fail(message: string): never {
  process.stderr.write(`awaazdo-store-builder: ${message}\n`);
  process.exit(1);
}

async function main() {
  await import("@/lib/logger");
  if (fdDescriptor) Object.defineProperty(process.stdout, "fd", fdDescriptor);
  else Reflect.deleteProperty(process.stdout, "fd");

  const apiKey = process.env.AWAAZDO_API_KEY?.trim();
  if (!apiKey) fail("set AWAAZDO_API_KEY to an AwaazDo agent API key (awzk_…).");
  if (!process.env.DATABASE_URL) fail("set DATABASE_URL (and the app's other server env) before starting.");

  const [{ StdioServerTransport }, { authenticateBearer }, { StoreBuilderError }, { createStoreBuilderMcpServer }] =
    await Promise.all([
      import("@modelcontextprotocol/sdk/server/stdio.js"),
      import("@/lib/store-builder/auth-server"),
      import("@/lib/store-builder/errors"),
      import("@/lib/store-builder/mcp/server"),
    ]);

  let caller;
  try {
    caller = await authenticateBearer(`Bearer ${apiKey}`);
  } catch (err) {
    if (err instanceof StoreBuilderError) fail(err.message);
    fail(`could not check the API key (${err instanceof Error ? err.name : "error"}). Is DATABASE_URL reachable?`);
  }

  const server = createStoreBuilderMcpServer(caller, {}, {
    log: (event, fields) => process.stderr.write(`${JSON.stringify({ event, ...fields })}\n`),
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write("awaazdo-store-builder: MCP server ready on stdio\n");

  // Count requests in flight so that stdin closing (the client is done) lets them finish first.
  let inFlight = 0;
  let stdinEnded = false;
  const onMessage = transport.onmessage;
  transport.onmessage = (msg: JSONRPCMessage) => {
    if ("method" in msg && "id" in msg) inFlight++;
    onMessage?.(msg);
  };
  const send = transport.send.bind(transport);
  transport.send = async (msg: JSONRPCMessage) => {
    await send(msg);
    if (!("method" in msg) && "id" in msg) {
      inFlight = Math.max(0, inFlight - 1);
      if (stdinEnded && inFlight === 0) void shutdown();
    }
  };

  const shutdown = async () => {
    await server.close().catch(() => undefined);
    const { prisma } = await import("@/lib/prisma");
    await prisma.$disconnect().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.stdin.on("end", () => {
    stdinEnded = true;
    if (inFlight === 0) void shutdown();
  });
}

main().catch((err: unknown) => fail(`failed to start (${err instanceof Error ? err.name : "error"}).`));
