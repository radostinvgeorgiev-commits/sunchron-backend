import { GoogleAuth } from "google-auth-library";
import {
  resolveFirestoreDatabaseId,
  resolveFirestoreProjectId,
} from "../config/memoryBackend.js";
import { decodeFirestoreFields } from "./firestoreDocumentStore.js";
import { documentChecksum } from "./documentMigrationService.js";

export const FIRESTORE_MIGRATION_COLLECTIONS = Object.freeze([
  "synchron-action-audit-v1",
  "synchron-addons-v1",
  "synchron-addons-catalog-v1",
  "synchron-ai-spend-v1",
  "synchron-avatar-links-v1",
  "synchron-avatar-profile-v1",
  "synchron-book-chapters-v1",
  "synchron-book-memory-v1",
  "synchron-causes-v1",
  "synchron-claude-work-v1",
  "synchron-community-v1",
  "synchron-confirmations-v1",
  "synchron-contact-v1",
  "synchron-conversation-memory-v1",
  "synchron-council-intents-v1",
  "synchron-daily-quiz-v1",
  "synchron-direct-messages-v1",
  "synchron-feedback-v1",
  "synchron-free-chapter-check-v1",
  "synchron-github-sessions-v1",
  "synchron-google-sessions-v1",
  "synchron-knowledge-files-v1",
  "synchron-knowledge-v1",
  "synchron-market-v1",
  "synchron-mcp-oauth-grants-v1",
  "synchron-mcp-oauth-replay-v1",
  "synchron-media-v1",
  "synchron-memory-suggestions-v1",
  "synchron-personal-todos-v1",
  "synchron-product-accounts-v1",
  "synchron-product-events-v1",
  "synchron-profile-memory-v1",
  "synchron-push-tokens-v1",
  "synchron-routines-v1",
  "synchron-rtc-signals-v1",
  "synchron-shared-chats-v1",
  "synchron-task-runs-v1",
  "synchron-tasks-v1",
  "synchron-tester-access-v1",
  "synchron-tool-switches-v1",
  "synchron-user-library-v1",
  "synchron-workspaces-v1",
  "novarium-avatar-drive-folder-v1",
  "novarium-tool-switches-v1",
]);

const FIRESTORE_ORIGIN = "https://firestore.googleapis.com";
const DATASTORE_SCOPE = "https://www.googleapis.com/auth/datastore";

function safeCollection(value) {
  const clean = String(value || "").trim();
  if (!/^[A-Za-z0-9_-]{1,120}$/u.test(clean)) {
    throw new Error(`Невалидна Firestore колекция: ${clean}`);
  }
  return clean;
}

function documentId(name) {
  return decodeURIComponent(String(name || "").split("/").at(-1) || "");
}

function configureCollections(env, supplied) {
  if (Array.isArray(supplied) && supplied.length) {
    return [...new Set(supplied)].map(safeCollection);
  }
  const configured = [
    env.FIRESTORE_PROFILE_COLLECTION,
    env.FIRESTORE_CONVERSATION_COLLECTION,
    env.FIRESTORE_CONFIRMATION_COLLECTION,
    env.FIRESTORE_AUDIT_COLLECTION,
    env.FIRESTORE_TESTER_ACCESS_COLLECTION,
    env.FIRESTORE_WORKSPACE_COLLECTION,
    env.FIRESTORE_TASK_COLLECTION,
    env.FIRESTORE_TASK_RUN_COLLECTION,
    env.FIRESTORE_COUNCIL_INTENT_COLLECTION,
    env.FIRESTORE_GITHUB_SESSION_COLLECTION,
    env.FIRESTORE_GOOGLE_SESSION_COLLECTION,
    env.FIRESTORE_MCP_GRANT_COLLECTION,
    env.FIRESTORE_MCP_REPLAY_COLLECTION,
  ].filter(Boolean);
  return [...new Set([...FIRESTORE_MIGRATION_COLLECTIONS, ...configured])].map(safeCollection);
}

export async function exportFirestoreDocuments({
  env = process.env,
  fetchImpl = globalThis.fetch,
  tokenProvider,
  collections,
  pageSize = 300,
  onDocument,
} = {}) {
  const projectId = resolveFirestoreProjectId(env);
  const databaseId = resolveFirestoreDatabaseId(env);
  if (!/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/u.test(projectId)) {
    throw new Error("GOOGLE_CLOUD_PROJECT липсва или е невалиден.");
  }
  const safeCollections = configureCollections(env, collections);
  const safePageSize = Math.min(Math.max(Number(pageSize) || 300, 1), 1_000);
  const auth =
    tokenProvider ||
    (async () => {
      const client = await new GoogleAuth({
        scopes: [DATASTORE_SCOPE],
      }).getClient();
      const accessToken = await client.getAccessToken();
      return typeof accessToken === "string"
        ? accessToken
        : accessToken?.token;
    });
  const report = {
    projectId,
    databaseId,
    collections: safeCollections,
    documents: 0,
    perCollection: {},
  };

  for (const collection of safeCollections) {
    let pageToken = "";
    let count = 0;
    do {
      const token = await auth();
      if (!token) throw new Error("Google service identity не върна access token.");
      const url = new URL(
        `/v1/projects/${projectId}/databases/${encodeURIComponent(
          databaseId,
        )}/documents/${collection}`,
        FIRESTORE_ORIGIN,
      );
      url.searchParams.set("pageSize", String(safePageSize));
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const response = await fetchImpl(url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(
          `Firestore read-only export failed for ${collection} (${response.status}).`,
        );
        error.status = 503;
        error.upstreamStatus = response.status;
        throw error;
      }
      for (const document of payload.documents || []) {
        const data = decodeFirestoreFields(document.fields || {});
        const row = {
          collection,
          id: documentId(document.name),
          data,
        };
        row.checksum = documentChecksum(row.data);
        if (typeof onDocument === "function") {
          await onDocument(row);
        }
        count++;
        report.documents++;
      }
      pageToken = String(payload.nextPageToken || "");
    } while (pageToken);
    report.perCollection[collection] = count;
  }
  return report;
}
