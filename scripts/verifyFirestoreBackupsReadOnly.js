import { pathToFileURL } from "node:url";
import { CANONICAL_ORIGIN } from "../src/config/publicOrigin.js";
import { verifyReadOnlyBackupReport } from "../src/services/storageHealthService.js";

const DEFAULT_TIMEOUT_MS = 10_000;

function verificationError(
  message,
  code = "BACKUP_READ_ONLY_VERIFICATION_FAILED",
) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function resolveBackupHealthUrl({ env = process.env, url } = {}) {
  const explicit = typeof url === "string" && url.trim()
    ? url.trim()
    : String(env.BACKUP_HEALTH_URL || "").trim();
  return explicit || `${CANONICAL_ORIGIN}/health/backups`;
}

export async function fetchBackupHealthReport(
  url,
  {
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = {},
) {
  if (typeof fetchImpl !== "function") {
    throw verificationError("Липсва fetch за backup проверката.");
  }
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    parsePositiveInteger(timeoutMs, DEFAULT_TIMEOUT_MS),
  );
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!response?.ok) {
    throw verificationError(
      `/health/backups върна HTTP ${response?.status || "unknown"}.`,
    );
  }
  return response.json();
}

export async function verifyFirestoreBackupsReadOnly({
  env = process.env,
  url,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const targetUrl = resolveBackupHealthUrl({ env, url });
  const report = await fetchBackupHealthReport(targetUrl, {
    fetchImpl,
    timeoutMs,
  });
  const verdict = verifyReadOnlyBackupReport(report);
  return { url: targetUrl, report, verdict };
}

async function main() {
  const timeoutMs = parsePositiveInteger(
    process.env.BACKUP_HEALTH_TIMEOUT_MS,
    DEFAULT_TIMEOUT_MS,
  );
  const { url, verdict } = await verifyFirestoreBackupsReadOnly({ timeoutMs });
  console.log(`[backup-readiness] endpoint=${url}`);
  console.log(
    `[backup-readiness] status=${verdict.status} readOnlyCheck=${verdict.readOnlyCheck} restoreTested=${verdict.restoreTested} provesRestore=${verdict.provesRestore}`,
  );
  console.log(`[backup-readiness] firestoreCode=${verdict.errorCode}`);
  if (!verdict.ok) {
    for (const finding of verdict.findings) {
      console.error(`[backup-readiness] FAIL: ${finding}`);
    }
    throw verificationError(
      "Backup report нарушава read-only/restore boundaries.",
    );
  }
  console.log(
    "[backup-readiness] PASS: /health/backups stays read-only and does not claim restore proof.",
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[backup-readiness] ${error.message}`);
    process.exitCode = 1;
  });
}
