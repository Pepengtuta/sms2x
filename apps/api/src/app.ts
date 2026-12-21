import Fastify, { FastifyError } from "fastify";
import fastifyJwt from "@fastify/jwt";
import fastifyCors from "@fastify/cors";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "./config/env.js";
import { lanUrl } from "./services/network.js";
import { authRoutes } from "./routes/auth.js";
import { publicRoutes } from "./routes/public.js";
import { gatewayRoutes } from "./routes/gateway.js";
import { dashboardRoutes } from "./routes/dashboard.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const WEB_DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/dist");

export function buildApp() {
  const app = Fastify({ logger: { level: env.NODE_ENV === "production" ? "warn" : "info" } });

  app.register(fastifyCors, { origin: true, credentials: true });
  app.register(fastifyJwt, {
    secret: env.JWT_SECRET,
    sign: { expiresIn: env.JWT_EXPIRES_IN },
  });

  // Global error handler
  app.setErrorHandler((err: FastifyError & { statusCode?: number; code?: string }, _req, reply) => {
    // Prisma foreign key violation — the referenced account no longer exists.
    if (err.code === "P2003") {
      return reply.status(401).send({
        error: { code: "UNAUTHORIZED", message: "Your account no longer exists. Please log in again." },
      });
    }
    const status = err.statusCode ?? 500;
    reply.status(status).send({ error: { code: err.code ?? "INTERNAL", message: err.message } });
  });

  app.get("/health", async () => ({ status: "ok" }));

  // The address a phone on the same network (or behind a reverse proxy) can use to reach this API.
  // Kept separate from /health so the dashboard's own /health route does not
  // collide with it in the dev proxy.
  app.get("/server-info", async (req) => {
    const proto = (req.headers["x-forwarded-proto"] as string | undefined)?.split(",")[0]?.trim();
    const host = (req.headers["x-forwarded-host"] as string | undefined)?.split(",")[0]?.trim() || req.headers.host;
    if (proto && host) return { lanUrl: `${proto}://${host}` };
    return { lanUrl: lanUrl(env.PORT) };
  });

  app.register(authRoutes, { prefix: "/auth" });
  app.register(publicRoutes, { prefix: "/v1" });
  app.register(gatewayRoutes, { prefix: "/gateway" });
  app.register(dashboardRoutes, { prefix: "/dashboard" });

  // Serve built web dashboard in production (when apps/web/dist exists).
  if (fs.existsSync(WEB_DIST)) {
    app.setNotFoundHandler((req, reply) => {
      const urlPath = req.url.split("?")[0];
      if (
        req.method !== "GET" ||
        urlPath.startsWith("/auth/") ||
        urlPath.startsWith("/v1/") ||
        urlPath.startsWith("/gateway/") ||
        urlPath.startsWith("/dashboard/")
      ) {
        return reply.status(404).send({ error: { code: "NOT_FOUND", message: "Not found" } });
      }
      const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
      const candidate = path.resolve(WEB_DIST, rel);
      const filePath =
        candidate.startsWith(WEB_DIST + path.sep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()
          ? candidate
          : path.join(WEB_DIST, "index.html");
      const ext = path.extname(filePath);
      return reply.type(MIME[ext] ?? "application/octet-stream").send(fs.readFileSync(filePath));
    });
  }

  return app;
}

