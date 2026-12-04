import { createHash, createHmac } from "node:crypto";

import { resolveAuthBackend } from "../config/authBackend.js";
import { resolvePersistenceBackend } from "../config/memoryBackend.js";
import { createFirestoreTesterAccessStore } from "./firestoreTesterAccessStore.js";
import { logSafeError } from "../utils/safeLogging.js";

let firestoreStore = null;
let firestoreConfiguration = null;
let firestoreStoreOverride = null;

export function setFirestoreTesterAccessStoreForTests(store) {
  firestoreStoreOverride = store || null;
  firestoreStore = null;
  firestoreConfiguration = null;
}

export class TesterAccessError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = "TesterAccessError";
    this.status = status;
    this.code = code;
  }
}

function cleanUserId(user) {
  const userId = typeof user?.id === "string" ? user.id.trim() : "";
  if (!userId) {
    throw new TesterAccessError(
      "Auth доставчикът не върна валиден потребител.",
      502,
      "AUTH_INVALID_USER",
    );
  }
  return userId;
}

function authProvider(user, env = process.env) {
  return user?.authProvider || resolveAuthBackend(env) || "identity-platform";
}

function accessDocumentId(user, env = process.env) {
  const userId = cleanUserId(user);
  const provider = authProvider(user, env);
  return `${provider}:${userId}`;
}

function emailApprovalKey(env = process.env) {
  const secret = (
    env.USER_SESSION_ENCRYPTION_KEY ||
    env.GITHUB_SESSION_ENCRYPTION_KEY ||
    env.MCP_ACCESS_TOKEN ||
    env.SYNCHRON_TEST_INVITE_CODE ||
    ""
  ).trim();
  if (secret.length < 16) {
    throw new TesterAccessError(
      "Защитата на одобренията по имейл не е конфигурирана.",
      503,
      "TESTER_ACCESS_UNAVAILABLE",
    );
  }
  return createHash("sha256")
    .update("synchron-tester-email-approval-v1\0")
    .update(secret)
    .digest();
}

function getFirestoreStore(env = process.env) {
  if (firestoreStoreOverride) return firestoreStoreOverride;
  const configuration = [
    env.GOOGLE_CLOUD_PROJECT,
    env.GCLOUD_PROJECT,
    env.GCP_PROJECT_ID,
    env.FIRESTORE_DATABASE_ID,
    env.FIRESTORE_TESTER_ACCESS_COLLECTION,
  ].join("\0");
  if (!firestoreStore || firestoreConfiguration !== configuration) {
    firestoreStore = createFirestoreTesterAccessStore({ env });
    firestoreConfiguration = configuration;
  }
  return firestoreStore;
}

// `client` is an optional Firestore-style store ({ get(id), set(id, data,
// { createOnly }) }) for tests; production uses the Firestore collection.
function accessStore({ client, env }) {
  if (client) return client;
  if (!resolvePersistenceBackend(env)) {
    throw new TesterAccessError(
      "Проверката на одобрените тестови профили има невалидна storage конфигурация.",
      503,
      "TESTER_ACCESS_UNAVAILABLE",
    );
  }
  return getFirestoreStore(env);
}

async function saveAccessDocument(id, body, { client, env, createOnly }) {
  await accessStore({ client, env }).set(id, body, { createOnly });
}

async function loadAccessDocument(id, { client, env }) {
  return (await accessStore({ client, env }).get(id))?.data || null;
}

function cleanEmailHash(value, env = process.env) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!email) return "";
  return createHmac("sha256", emailApprovalKey(env))
    .update(email)
    .digest("hex");
}

function emailApprovalId(emailHash) {
  return `email:${emailHash}`;
}

function statusCode(error) {
  return error?.statusCode || error?.meta?.statusCode || error?.status;
}

function isAccessDocumentConflict(error) {
  return (
    Number(statusCode(error)) === 409 ||
    [409, 412].includes(error?.upstreamStatus) ||
    ["ALREADY_EXISTS", "FAILED_PRECONDITION"].includes(
      error?.upstreamErrorStatus,
    )
  );
}

function isApprovedAccess(source, userId, provider) {
  return (
    source?.userId === userId &&
    source.status === "approved" &&
    (!source.authProvider || source.authProvider === provider)
  );
}

export async function approveTesterAccess(
  user,
  { client, env = process.env, createOnly = false } = {},
) {
  const userId = cleanUserId(user);
  const documentId = accessDocumentId(user, env);
  const provider = authProvider(user, env);
  const approvedAt = new Date().toISOString();
  try {
    try {
      await saveAccessDocument(
        documentId,
        {
          userId,
          authProvider: provider,
          status: "approved",
          approvedAt,
        },
        { client, env, createOnly },
      );
    } catch (error) {
      if (!createOnly || !isAccessDocumentConflict(error)) throw error;
      const existing = await loadAccessDocument(documentId, { client, env });
      if (!isApprovedAccess(existing, userId, provider)) {
        throw new TesterAccessError(
          "Този профил няма одобрен достъп.",
          403,
          "TESTER_ACCESS_NOT_APPROVED",
        );
      }
      return { userId, approvedAt: existing.approvedAt };
    }
  } catch (error) {
    if (error instanceof TesterAccessError) throw error;
    throw new TesterAccessError(
      "Одобрението на тестовия профил не можа да бъде запазено.",
      503,
      "TESTER_ACCESS_PERSISTENCE_FAILED",
    );
  }
  return { userId, approvedAt };
}

export async function approveTesterEmail(
  email,
  { client, env = process.env } = {},
) {
  const emailHash = cleanEmailHash(email, env);
  if (!emailHash) {
    throw new TesterAccessError(
      "Липсва валиден имейл за тестовия достъп.",
      400,
      "TESTER_ACCESS_INVALID_EMAIL",
    );
  }
  const approvedAt = new Date().toISOString();
  try {
    await saveAccessDocument(
      emailApprovalId(emailHash),
      { emailHash, status: "approved", approvedAt },
      { client, env },
    );
  } catch (error) {
    if (error instanceof TesterAccessError) throw error;
    throw new TesterAccessError(
      "Предварителното одобрение на тестовия профил не можа да бъде запазено.",
      503,
      "TESTER_ACCESS_PERSISTENCE_FAILED",
    );
  }
  return { emailHash, approvedAt };
}

// Public registration: every verified account may sign in unless an access
// record explicitly withholds it (for example status "revoked"). A missing
// record is not a reason to block. A storage failure fails closed with a
// temporary 503, so a revoked account cannot get back in during an outage.
export async function assertPublicAccountAccess(
  user,
  { client, env = process.env, logError = logSafeError } = {},
) {
  const userId = cleanUserId(user);
  const provider = authProvider(user, env);
  if (isPrimaryUser(userId, provider, env)) return true;
  let source = null;
  try {
    source = await loadAccessDocument(accessDocumentId(user, env), {
      client,
      env,
    });
  } catch (error) {
    if (error instanceof TesterAccessError) throw error;
    if (Number(statusCode(error)) !== 404) {
      logError("[Public account access]", error);
      throw new TesterAccessError(
        "Проверката на достъпа временно не е достъпна. Опитай отново след малко.",
        503,
        "TESTER_ACCESS_UNAVAILABLE",
      );
    }
  }
  if (source && !isApprovedAccess(source, userId, provider)) {
    throw new TesterAccessError(
      "Достъпът до този профил е спрян. Свържи се с поддръжката.",
      403,
      "ACCOUNT_ACCESS_REVOKED",
    );
  }
  return true;
}

// The one place that says whether an account is the owner by configuration.
// isPrimaryOwnerAccount adds the stored Google link on top of this.
export function isConfiguredPrimaryUser(user, env = process.env) {
  const userId = typeof user?.id === "string" ? user.id.trim() : "";
  if (!userId) return false;
  return isPrimaryUser(userId, authProvider(user, env), env);
}

function isPrimaryUser(userId, _provider, env = process.env) {
  const primaryUserId = String(env.SYNCHRON_PRIMARY_USER_ID || "").trim();
  return Boolean(primaryUserId) && userId === primaryUserId;
}

// The owner can sign in with GitHub and also with Google (Identity Platform).
// Those are different accounts with different ids, so the Google account is
// linked to the owner once: by finishing "Вход с Google" in a browser that
// already holds the verified owner GitHub session. The link lives in its own
// record, so a later access approval never overwrites it.
const PRIMARY_OWNER_CACHE_MS = 60_000;
const primaryOwnerCache = new Map();

function primaryOwnerLinkId(user, env = process.env) {
  return `primary-owner:${accessDocumentId(user, env)}`;
}

export function clearPrimaryOwnerCacheForTests() {
  primaryOwnerCache.clear();
}

export async function linkPrimaryOwnerAccount(
  user,
  { client, env = process.env } = {},
) {
  const userId = cleanUserId(user);
  const provider = authProvider(user, env);
  const linkedAt = new Date().toISOString();
  try {
    await saveAccessDocument(
      primaryOwnerLinkId(user, env),
      { userId, authProvider: provider, status: "linked", linkedAt },
      { client, env },
    );
  } catch (error) {
    if (error instanceof TesterAccessError) throw error;
    throw new TesterAccessError(
      "Свързването на профила със собственика не можа да бъде запазено.",
      503,
      "PRIMARY_OWNER_LINK_FAILED",
    );
  }
  primaryOwnerCache.delete(primaryOwnerLinkId(user, env));
  return { userId, authProvider: provider, linkedAt };
}

// True for the configured SYNCHRON_PRIMARY_USER_ID and for an account linked
// with linkPrimaryOwnerAccount. A storage failure answers false: the person
// stays a member for that request instead of getting owner rights by mistake.
export async function isPrimaryOwnerAccount(
  user,
  { client, env = process.env, logError = logSafeError } = {},
) {
  const userId = cleanUserId(user);
  const provider = authProvider(user, env);
  if (isPrimaryUser(userId, provider, env)) return true;
  const id = primaryOwnerLinkId(user, env);
  const cached = primaryOwnerCache.get(id);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  let value = false;
  try {
    const source = await loadAccessDocument(id, { client, env });
    value =
      source?.userId === userId &&
      source?.status === "linked" &&
      source?.authProvider === provider;
  } catch (error) {
    if (Number(statusCode(error)) !== 404) {
      logError("[Primary owner link]", error);
      return false;
    }
  }
  primaryOwnerCache.set(id, {
    value,
    expiresAt: Date.now() + PRIMARY_OWNER_CACHE_MS,
  });
  return value;
}

export async function assertTesterAccess(
  user,
  { client, env = process.env } = {},
) {
  const userId = cleanUserId(user);
  const provider = authProvider(user, env);
  if (isPrimaryUser(userId, provider, env)) return true;

  try {
    const source = await loadAccessDocument(accessDocumentId(user, env), {
      client,
      env,
    });
    if (isApprovedAccess(source, userId, provider)) {
      return true;
    }
  } catch (error) {
    if (error instanceof TesterAccessError) throw error;
    if (Number(statusCode(error)) !== 404) {
      throw new TesterAccessError(
        "Проверката на одобрения тестов профил временно не е достъпна.",
        503,
        "TESTER_ACCESS_UNAVAILABLE",
      );
    }
  }

  const emailHash = cleanEmailHash(user?.email, env);
  if (emailHash) {
    try {
      const source = await loadAccessDocument(emailApprovalId(emailHash), {
        client,
        env,
      });
      if (source?.emailHash === emailHash && source?.status === "approved") {
        return true;
      }
    } catch (error) {
      if (Number(statusCode(error)) !== 404) {
        throw new TesterAccessError(
          "Проверката на одобрения тестов профил временно не е достъпна.",
          503,
          "TESTER_ACCESS_UNAVAILABLE",
        );
      }
    }
  }

  throw new TesterAccessError(
    "Този профил няма одобрен тестов достъп.",
    403,
    "TESTER_ACCESS_NOT_APPROVED",
  );
}

// Account deletion and the data copy. Today a sign-in record is kept as
// `${provider}:${userId}`: every sign-in (email and password, Google, GitHub,
// Facebook, Microsoft) goes through Identity Platform, whose users carry the
// provider "identity-platform". The retired Supabase sign-in kept its record
// under the bare user id instead, with no provider in it ({ userId, status,
// approvedAt }). Supabase ids are UUIDs, and the move to Identity Platform
// kept each one as the account id, so such an old record has the person's
// own id. Sign-in no longer writes or reads that form.
const ACCESS_PROVIDER_PATTERN = /^[a-z][a-z0-9.-]{0,63}$/u;
// Ids of other kinds start with these, so they are never a provider name.
const RESERVED_ACCESS_PREFIXES = new Set(["email", "primary-owner"]);
// The old form is looked up only for a UUID. A UUID has no ":", so it is
// never the id of a record of another kind ("email:…", "primary-owner:…" or
// "<provider>:…").
const RETIRED_ACCESS_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const RETIRED_ACCESS_PROVIDER = "supabase";

// Every record id this person's sign-in can have, with its provider. Exact
// ids only, each made from the person's own user id, so no other person's
// record matches. `retired` marks the old bare-id form.
function personAccessRecords(identity, env = process.env) {
  const userId = typeof identity?.id === "string" ? identity.id.trim() : "";
  if (!userId || userId.includes("/")) {
    throw new TesterAccessError(
      "Липсва валиден профил за записите за достъп.",
      400,
      "TESTER_ACCESS_INVALID_USER",
    );
  }
  const providers = new Set(
    [
      authProvider(identity, env),
      resolveAuthBackend(env),
      "identity-platform",
    ].filter(
      (provider) =>
        typeof provider === "string" &&
        ACCESS_PROVIDER_PATTERN.test(provider) &&
        !RESERVED_ACCESS_PREFIXES.has(provider),
    ),
  );
  const records = [...providers].map((provider) => ({
    id: `${provider}:${userId}`,
    provider,
  }));
  if (RETIRED_ACCESS_ID_PATTERN.test(userId)) {
    records.push({
      id: userId,
      provider: RETIRED_ACCESS_PROVIDER,
      retired: true,
    });
  }
  return { userId, records };
}

// The id of the pre-approval for this address, or "" without an address or
// without the approval key (then no pre-approval can be found either).
function emailApprovalIdFor(email, env = process.env) {
  try {
    const emailHash = cleanEmailHash(email, env);
    return emailHash ? emailApprovalId(emailHash) : "";
  } catch (error) {
    if (error instanceof TesterAccessError) return "";
    throw error;
  }
}

async function readAccessRecord(store, id) {
  try {
    return (await store.get(id))?.data || null;
  } catch (error) {
    if (Number(statusCode(error)) === 404) return null;
    throw error;
  }
}

// Reads one record of personAccessRecords. The old bare-id form counts only
// when it holds this same user id, so a document of any other shape stays.
async function readOwnAccessRecord(store, record, userId) {
  const data = await readAccessRecord(store, record.id);
  if (record.retired && data?.userId !== userId) return null;
  return data;
}

// Account deletion: removes the person's sign-in records (every form above)
// and the email pre-approval for their address, and returns how many there
// were. Only these exact ids are deleted and nothing is written, so no other
// person's access changes and a later registration with the same email
// starts fresh, as for anyone new. The owner link ("primary-owner:…") is not
// touched, and the owner's records are never removed here.
export async function forgetTesterAccess(
  identity,
  { client, env = process.env } = {},
) {
  if (identity?.role === "owner" || isConfiguredPrimaryUser(identity, env)) {
    throw new TesterAccessError(
      "Записите за достъп на собственика не се изтриват от тук.",
      403,
      "OWNER_ACCOUNT_PROTECTED",
    );
  }
  const { userId, records } = personAccessRecords(identity, env);
  const approvalId = emailApprovalIdFor(identity?.email, env);
  if (approvalId) records.push({ id: approvalId });
  const store = accessStore({ client, env });
  let removed = 0;
  try {
    for (const record of records) {
      const data = await readOwnAccessRecord(store, record, userId);
      if (data) removed += 1;
      // A current id is deleted even when the read found nothing, so a
      // record written a moment ago goes too. Nothing writes the old form
      // any more, so it is deleted only when the read found this person's.
      if (data || !record.retired) await store.delete(record.id);
    }
  } catch (error) {
    logSafeError("[Tester access] Forget failure", error);
    throw new TesterAccessError(
      "Записите за достъп до профила не можаха да бъдат изтрити.",
      503,
      "TESTER_ACCESS_PERSISTENCE_FAILED",
    );
  }
  return removed;
}

// The data copy: the person's sign-in records and their email
// pre-approval, without the keyed hash of the address.
export async function exportTesterAccess(
  identity,
  { client, env = process.env } = {},
) {
  const { userId, records } = personAccessRecords(identity, env);
  const approvalId = emailApprovalIdFor(identity?.email, env);
  const store = accessStore({ client, env });
  const signIn = [];
  for (const record of records) {
    const data = await readOwnAccessRecord(store, record, userId);
    if (!data) continue;
    signIn.push({
      authProvider: data.authProvider ?? record.provider,
      status: data.status ?? null,
      approvedAt: data.approvedAt ?? null,
    });
  }
  const approval = approvalId ? await readAccessRecord(store, approvalId) : null;
  return {
    signIn,
    emailApproval: approval
      ? { status: approval.status ?? null, approvedAt: approval.approvedAt ?? null }
      : null,
  };
}
