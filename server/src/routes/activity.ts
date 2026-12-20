import { Router, type RequestHandler } from "express";
import { listActivityEvents } from "../store/evidence-store.js";

const passthrough: RequestHandler = (_req, _res, next) => next();

export function createActivityRouter(readLimiter: RequestHandler = passthrough): Router {
  const router = Router();

  router.get("/activity", readLimiter, (req, res) => {
    const status = typeof req.query.status === "string" ? req.query.status.toLowerCase() : "all";
    const range = typeof req.query.range === "string" ? req.query.range.toLowerCase() : "all";
    const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";

    const allEvents = listActivityEvents();
    const nowMs = Date.now();
    const maxAgeMs =
      range === "24h"
        ? 24 * 3600_000
        : range === "7d"
          ? 7 * 24 * 3600_000
          : range === "30d"
            ? 30 * 24 * 3600_000
            : null;

    const events = allEvents.filter((evt) => {
      const matchStatus = status === "all" || evt.status === status;
      const matchRange =
        maxAgeMs === null || nowMs - new Date(evt.dateIso).getTime() <= maxAgeMs;
      const matchQuery =
        !q ||
        evt.id.toLowerCase().includes(q) ||
        evt.recipient.toLowerCase().includes(q) ||
        evt.title.toLowerCase().includes(q) ||
        (evt.transactionHash ?? "").toLowerCase().includes(q);
      return matchStatus && matchRange && matchQuery;
    });

    const approvedEvents = allEvents.filter((e) => e.status === "approved");
    const blockedEvents = allEvents.filter((e) => e.status === "blocked");

    res.json({
      network: "testnet",
      metrics: {
        total: allEvents.length,
        approved: approvedEvents.length,
        blocked: blockedEvents.length,
        pending: allEvents.filter((e) => e.status === "pending").length,
        totalApprovedXlm: approvedEvents.reduce((sum, e) => sum + e.amountXlm, 0),
      },
      events,
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}

export const activityRouter = createActivityRouter();
