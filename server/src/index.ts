import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRookApp } from "./app.js";
import { ROOK_SERVER_CONFIG } from "./config.js";

export interface ShutdownServerLike {
  close(callback?: (err?: Error) => void): unknown;
  closeIdleConnections?(): void;
}

export interface ShutdownProcessLike {
  on(event: "SIGTERM" | "SIGINT", listener: () => void): unknown;
  off?(event: "SIGTERM" | "SIGINT", listener: () => void): unknown;
  removeListener?(event: "SIGTERM" | "SIGINT", listener: () => void): unknown;
}

export interface ShutdownLoggerLike {
  log(message: string): void;
  error(message: string): void;
}

export interface GracefulShutdownOptions {
  timeoutMs?: number;
  processTarget?: ShutdownProcessLike;
  onExit?: (code: number) => void;
  logger?: ShutdownLoggerLike;
}

export interface GracefulShutdownController {
  shutdown(signal: "SIGTERM" | "SIGINT"): void;
  cleanup(): void;
}

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;
const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT"] as const;

/**
 * Registers idempotent SIGTERM / SIGINT handlers with a bounded shutdown timeout.
 * Clears timeout on both success and failure, catches synchronous close errors,
 * removes signal listeners via cleanup(), and invokes onExit at most once.
 */
export function attachGracefulShutdown(
  server: ShutdownServerLike,
  options: GracefulShutdownOptions = {}
): GracefulShutdownController {
  const timeoutMs = options.timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const processTarget: ShutdownProcessLike = options.processTarget ?? process;
  const onExit = options.onExit ?? ((code: number) => process.exit(code));
  const logger: ShutdownLoggerLike = options.logger ?? console;

  let shuttingDown = false;
  let exited = false;
  let cleanedUp = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const listeners = new Map<"SIGTERM" | "SIGINT", () => void>();

  const clearShutdownTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const cleanup = (): void => {
    if (cleanedUp) return;
    cleanedUp = true;
    for (const [signal, listener] of listeners.entries()) {
      if (typeof processTarget.off === "function") {
        processTarget.off(signal, listener);
      } else if (typeof processTarget.removeListener === "function") {
        processTarget.removeListener(signal, listener);
      }
    }
    listeners.clear();
  };

  const exitOnce = (code: number): void => {
    clearShutdownTimer();
    cleanup();
    if (exited) return;
    exited = true;
    onExit(code);
  };

  const shutdown = (signal: "SIGTERM" | "SIGINT"): void => {
    if (shuttingDown) return;
    shuttingDown = true;

    logger.log(`[ROOK server] received ${signal}; shutting down gracefully`);

    timer = setTimeout(() => {
      logger.error(`[ROOK server] graceful shutdown timed out after ${timeoutMs}ms`);
      exitOnce(1);
    }, timeoutMs);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      timer.unref();
    }

    try {
      server.close((err?: Error) => {
        if (err) {
          logger.error("[ROOK server] error while closing HTTP server");
          exitOnce(1);
          return;
        }
        logger.log("[ROOK server] HTTP server closed");
        exitOnce(0);
      });
      server.closeIdleConnections?.();
    } catch {
      logger.error("[ROOK server] synchronous error while closing HTTP server");
      exitOnce(1);
    }
  };

  for (const signal of SHUTDOWN_SIGNALS) {
    const listener = () => shutdown(signal);
    listeners.set(signal, listener);
    processTarget.on(signal, listener);
  }

  return { shutdown, cleanup };
}

const isDirectExecution =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  const app = createRookApp();
  const server = app.listen(ROOK_SERVER_CONFIG.port, "0.0.0.0", () => {
    console.log(
      `[ROOK server] listening on 0.0.0.0:${ROOK_SERVER_CONFIG.port} (network=${ROOK_SERVER_CONFIG.network}, corsOrigins=${ROOK_SERVER_CONFIG.corsOrigins.length}, trustProxy=${String(ROOK_SERVER_CONFIG.trustProxy)})`
    );
  });
  attachGracefulShutdown(server);
}
