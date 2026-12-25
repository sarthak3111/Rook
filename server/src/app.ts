import cors from "cors";
import express from "express";
import { ROOK_SERVER_CONFIG } from "./config.js";
import { createRateLimiter } from "./middleware/rate-limit.js";
import { rejectSensitiveKeysMiddleware } from "./middleware/security-guard.js";
import { createActivityRouter } from "./routes/activity.js";
import { createAgentRouter } from "./routes/agent.js";
import { createAttacksRouter, type AttacksRouterRateLimitConfig } from "./routes/attacks.js";
import { healthRouter } from "./routes/health.js";
import { createOverviewRouter } from "./routes/overview.js";
import { createReportRouter } from "./routes/report.js";

export interface AppRateLimitOptions extends AttacksRouterRateLimitConfig {
  readWindowMs?: number;
  readMaxRequests?: number;
  adminWindowMs?: number;
  adminMaxRequests?: number;
}

export interface CreateRookAppOptions {
  rateLimits?: AppRateLimitOptions;
  trustProxy?: number | boolean | string;
  corsOrigins?: string[];
}

export function createRookApp(options?: CreateRookAppOptions) {
  const app = express();
  const allowedOrigins = new Set(options?.corsOrigins ?? ROOK_SERVER_CONFIG.corsOrigins);

  const readIpLimiter = createRateLimiter({
    keyPrefix: "read-ip",
    windowMs: options?.rateLimits?.readWindowMs ?? ROOK_SERVER_CONFIG.rateLimits.readWindowMs,
    maxRequests: options?.rateLimits?.readMaxRequests ?? ROOK_SERVER_CONFIG.rateLimits.readMaxRequests,
    message: "Too many read requests from this IP. Please retry shortly.",
  });

  const adminMutationIpLimiter = createRateLimiter({
    keyPrefix: "admin-ip",
    windowMs: options?.rateLimits?.adminWindowMs ?? ROOK_SERVER_CONFIG.rateLimits.adminWindowMs,
    maxRequests:
      options?.rateLimits?.adminMaxRequests ?? ROOK_SERVER_CONFIG.rateLimits.adminMaxRequests,
    message: "Too many transaction or admin XDR requests from this IP. Please retry shortly.",
  });

  app.set("trust proxy", options?.trustProxy ?? ROOK_SERVER_CONFIG.trustProxy);
  app.use(
    cors({
      origin(requestOrigin, callback) {
        // Allow requests without an Origin header (e.g., server-to-server, curl, health checks).
        if (!requestOrigin) {
          callback(null, true);
          return;
        }
        callback(null, allowedOrigins.has(requestOrigin));
      },
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
      optionsSuccessStatus: 204,
    })
  );
  app.use(express.json({ limit: "256kb" }));
  app.use("/api", rejectSensitiveKeysMiddleware);

  // /api/health stays explicitly exempt from rate limiting so hosting health probes never receive 429.
  app.use("/api", healthRouter);
  app.use("/api", createOverviewRouter(readIpLimiter));
  app.use("/api", createAgentRouter({ readLimiter: readIpLimiter, adminLimiter: adminMutationIpLimiter }));
  app.use("/api", createAttacksRouter(options?.rateLimits));
  app.use("/api", createActivityRouter(readIpLimiter));
  app.use("/api", createReportRouter(readIpLimiter));

  app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const statusCandidate = Number(err?.status ?? err?.statusCode);
    const isJsonSyntaxError =
      err instanceof SyntaxError && statusCandidate === 400 && "body" in err;
    if (isJsonSyntaxError) {
      res.status(400).json({
        error: "Invalid JSON request payload.",
        verificationStage: "LOCAL_VALIDATION_REJECTION",
      });
      return;
    }

    const errName = typeof err?.name === "string" ? err.name : "Error";
    if (errName === "StorageUnavailableError" || errName === "RuntimeCustodyError") {
      console.error(
        `[ROOK server] service unavailable name=${errName} method=${req.method} path=${req.path}`
      );
      res.status(503).json({
        error:
          errName === "StorageUnavailableError"
            ? "Runtime storage is temporarily unavailable."
            : "Protected demo runtime custody is unavailable.",
        verificationStage: "LOCAL_VALIDATION_REJECTION",
        serviceDegraded: true,
      });
      return;
    }

    const safeStatusMessages: Record<number, string> = {
      400: "Bad request.",
      401: "Unauthorized.",
      403: "Forbidden.",
      404: "Resource not found.",
      409: "Conflict.",
      429: "Too many requests. Please retry shortly.",
      503: "Service temporarily unavailable.",
    };
    if (Number.isInteger(statusCandidate) && statusCandidate in safeStatusMessages) {
      console.error(
        `[ROOK server] request error status=${statusCandidate} name=${errName} method=${req.method} path=${req.path}`
      );
      res.status(statusCandidate).json({
        error: safeStatusMessages[statusCandidate],
        verificationStage: "LOCAL_VALIDATION_REJECTION",
        ...(statusCandidate === 503 ? { serviceDegraded: true } : {}),
      });
      return;
    }

    console.error(
      `[ROOK server] unhandled error name=${errName} method=${req.method} path=${req.path}`
    );
    res.status(500).json({
      error: "Internal server error.",
      verificationStage: "LOCAL_VALIDATION_REJECTION",
      serviceDegraded: false,
    });
  });

  return app;
}
