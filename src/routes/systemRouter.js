import express from "express";
import { getSystemConfigurationReport } from "../services/systemConfigurationService.js";

const router = express.Router();
const PROJECT_ID = process.env.GOOGLE_CLOUD_PROJECT || "handy-boulevard-479120-q9";
const SERVICE_NAME = process.env.K_SERVICE || "synchron-backend-google";

async function getGoogleAccessToken() {
  try {
    const res = await fetch(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      { headers: { "Metadata-Flavor": "Google" } },
    );
    if (!res.ok) return null;
    const data = await res.json().catch(() => ({}));
    return data.access_token || null;
  } catch {
    return null;
  }
}

function requireOwnerRole(req, res, next) {
  if (req.owner?.role !== "owner") {
    return res.status(403).json({ error: "Достъпът е само за собственика.", code: "OWNER_ONLY" });
  }
  return next();
}

router.get("/configuration", async (_req, res) => {
  const report = await getSystemConfigurationReport();
  res.json(report);
});

router.get("/status", requireOwnerRole, (_req, res) => {
  res.json({
    ok: true,
    service: SERVICE_NAME,
    revision: process.env.K_REVISION || "local",
    project: PROJECT_ID,
    uptimeSeconds: Math.round(process.uptime()),
    memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    nodeVersion: process.version,
    timestamp: new Date().toISOString(),
  });
});

router.get("/logs", requireOwnerRole, async (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query?.limit || 30)));
  const severity = String(req.query?.severity || "WARNING").toUpperCase();
  const allowedSeverities = new Set(["DEFAULT", "DEBUG", "INFO", "NOTICE", "WARNING", "ERROR", "CRITICAL"]);
  const minSeverity = allowedSeverities.has(severity) ? severity : "WARNING";
  const token = await getGoogleAccessToken();
  if (!token) {
    return res.json({
      service: SERVICE_NAME,
      revision: process.env.K_REVISION || "local",
      minSeverity,
      entries: [],
      note: "Cloud Logging API е достъпен в Google Cloud Run средата.",
    });
  }
  try {
    const filter = `resource.type="cloud_run_revision" AND resource.labels.service_name="${SERVICE_NAME}" AND severity>=${minSeverity}`;
    const response = await fetch("https://logging.googleapis.com/v2/entries:list", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        resourceNames: [`projects/${PROJECT_ID}`],
        filter,
        orderBy: "timestamp desc",
        pageSize: limit,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return res.status(502).json({
        error: data?.error?.message || "Неуспешно четене на Cloud Run логовете.",
        code: "CLOUD_LOGGING_UNAVAILABLE",
      });
    }
    const entries = (data.entries || []).map((entry) => ({
      timestamp: entry.timestamp,
      severity: entry.severity || "INFO",
      revision: entry.resource?.labels?.revision_name || "",
      method: entry.httpRequest?.requestMethod || "",
      status: entry.httpRequest?.status || 0,
      url: entry.httpRequest?.requestUrl || "",
      message:
        entry.textPayload ||
        entry.jsonPayload?.message ||
        entry.jsonPayload?.error ||
        "",
    }));
    return res.json({
      service: SERVICE_NAME,
      revision: process.env.K_REVISION || "",
      minSeverity,
      count: entries.length,
      entries,
    });
  } catch {
    return res.status(503).json({
      error: "Cloud Logging временно не отговаря.",
      code: "CLOUD_LOGGING_ERROR",
    });
  }
});

export default router;
