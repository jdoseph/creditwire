import { isIPv4 } from "node:net";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { TokenStore } from "./auth.js";
import type { CreditProvider } from "./providers/provider.js";
import { createServer } from "./server.js";

export const MAX_BODY_BYTES = 1024 * 1024;

export interface HttpOptions {
  provider: CreditProvider;
  store: TokenStore;
  now?: () => Date;
  allowedOrigins?: string[];
  allowedHosts?: string[];
  allowRemote?: boolean;
  log?: (line: string) => void;
}

export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[(.*)\]$/, "$1");
  return h === "localhost" || h === "::1" || (isIPv4(h) && h.startsWith("127."));
}

export function allowedOriginsFromEnv(): string[] {
  return (process.env["CREDITWIRE_ALLOWED_ORIGINS"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

export function allowedHostsFromEnv(): string[] {
  return (process.env["CREDITWIRE_ALLOWED_HOSTS"] ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function originAllowed(origin: string, extra: string[]): boolean {
  if (extra.includes(origin)) return true;
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return isLoopbackHost(url.hostname);
  } catch {
    return false;
  }
}

function hostAllowed(header: string | undefined, extra: string[]): boolean {
  if (!header) return false;
  try {
    const hostname = new URL(`http://${header}`).hostname.toLowerCase();
    return isLoopbackHost(hostname) || extra.includes(hostname);
  } catch {
    return false;
  }
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

class BodyTooLarge extends Error {}

async function readBody(req: IncomingMessage): Promise<unknown> {
  if (Number(req.headers["content-length"] ?? 0) > MAX_BODY_BYTES) throw new BodyTooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new BodyTooLarge();
    chunks.push(buf);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function bearerToken(req: IncomingMessage): string | undefined {
  return /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
}

export function createHttpApp(options: HttpOptions): Server {
  const { provider, store, now, allowedOrigins = [], allowedHosts = [], allowRemote = false, log = (line) => console.error(line) } = options;

  async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = req.headers.origin;
    if (origin !== undefined && !originAllowed(origin, allowedOrigins)) {
      return send(res, 403, { error: "Origin not allowed" });
    }
    const token = bearerToken(req);
    const valid = token !== undefined && store.verify(token);
    if (!valid) {
      log(token ? "creditwire: auth failure (invalid or revoked token)" : "creditwire: auth failure (no token)");
      return send(res, 401, { error: "Unauthorized" }, { "www-authenticate": "Bearer" });
    }
    if (req.method !== "POST" && req.method !== "GET" && req.method !== "DELETE") {
      return send(res, 405, { error: "Method not allowed" }, { allow: "GET, POST, DELETE" });
    }

    let body: unknown;
    if (req.method === "POST") {
      try {
        body = await readBody(req);
      } catch (error) {
        if (error instanceof BodyTooLarge) {
          return send(res, 413, { error: "Request body too large" }, { connection: "close" });
        }
        return send(res, 400, { error: "Invalid JSON" });
      }
    }

    const server = createServer(provider, now ? { now } : {});
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  return createHttpServer((req, res) => {
    const path = req.url?.split("?")[0];
    res.on("finish", () => log(`creditwire: ${req.method} ${path} ${res.statusCode}`));
    if (!allowRemote && !hostAllowed(req.headers.host, allowedHosts)) {
      return send(res, 403, { error: "Host not allowed" });
    }
    if (path === "/healthz" && req.method === "GET") return send(res, 200, { ok: true });
    if (path !== "/mcp") return send(res, 404, { error: "Not found" });
    handleMcp(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, { error: "Internal error" });
      else res.end();
    });
  });
}

export async function startHttp(
  options: HttpOptions & { port: number; host: string; allowRemote: boolean },
): Promise<Server> {
  const { port, host, allowRemote } = options;
  const loopback = isLoopbackHost(host);
  if (!loopback && !allowRemote) {
    throw new Error(`Refusing to bind non-loopback host "${host}" without --allow-remote`);
  }
  const log = options.log ?? ((line: string) => console.error(line));
  if (!loopback) {
    log("creditwire: WARNING non-loopback bind; this server speaks plain HTTP, terminate TLS with a reverse proxy");
  }
  const app = createHttpApp(options);
  await new Promise<void>((resolve, reject) => {
    app.once("error", reject);
    app.listen(port, host, resolve);
  });
  return app;
}
