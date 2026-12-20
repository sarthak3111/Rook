import type { NextFunction, Request, RequestHandler, Response } from "express";

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  message: string;
  keyPrefix?: string;
  keyGenerator?: (req: Request) => string;
}

interface BucketEntry {
  count: number;
  resetAtMs: number;
}

/**
 * Single-instance fixed-window in-memory rate limiter.
 * Stores state per middleware instance so both production (single process)
 * and isolated Vitest test app instances behave deterministically.
 */
export function createRateLimiter(options: RateLimiterOptions): RequestHandler {
  const buckets = new Map<string, BucketEntry>();
  const prefix = options.keyPrefix ?? "rl";
  const maxEntries = 5000;

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    if (buckets.size >= maxEntries) {
      for (const [k, v] of buckets.entries()) {
        if (v.resetAtMs <= now) buckets.delete(k);
      }
    }

    const rawKey = options.keyGenerator
      ? options.keyGenerator(req)
      : req.ip || req.socket?.remoteAddress || "unknown";
    const key = `${prefix}:${rawKey}`;

    const existing = buckets.get(key);
    let entry: BucketEntry;
    if (!existing || existing.resetAtMs <= now) {
      entry = { count: 0, resetAtMs: now + options.windowMs };
      buckets.set(key, entry);
    } else {
      entry = existing;
    }

    entry.count += 1;

    const remaining = Math.max(0, options.maxRequests - entry.count);
    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAtMs - now) / 1000));

    res.setHeader("X-RateLimit-Limit", String(options.maxRequests));
    res.setHeader("X-RateLimit-Remaining", String(remaining));
    res.setHeader("X-RateLimit-Reset", String(Math.ceil(entry.resetAtMs / 1000)));

    if (entry.count > options.maxRequests) {
      res.setHeader("Retry-After", String(retryAfterSeconds));
      res.status(429).json({
        error: options.message,
        verificationStage: "LOCAL_VALIDATION_REJECTION",
        rateLimited: true,
        retryAfterSeconds,
        transactionHash: null,
      });
      return;
    }

    next();
  };
}
