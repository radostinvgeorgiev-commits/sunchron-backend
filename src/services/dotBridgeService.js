import {
  createHash,
  createCipheriv,
  createDecipheriv,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { createFirestoreMemoryStore } from "./firestoreMemoryStore.js";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import {
  createFirestoreMcpOAuthStore,
  isFirestoreWriteConflict,
} from "./firestoreMcpOAuthStore.js";
import { assertMcpGrantActive, CHATGPT_MCP_SCOPE } from "./mcpOAuthService.js";
import {
  createCallbackSender,
  signingKey,
  validateCallback,
} from "../../integrations/whatsapp-bridge/callback.js";

const SUBS = "novarium-dot-subscriptions-v1";
const TASKS = "novarium-dot-requests-v1";
const PAIRS = "novarium-dot-pairs-v1";
const MAX_REQUESTS = 20;
const TARGET = "personal-dot";
const PAIR_CODE = /^[0-9a-f]{36}$/u;
const HOUR = 3600000;
const EVENT = "dot.requested";
const THREAD =
  /^sess-(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/u;
const ID = /^[0-9a-f]{64}$/u;
const NONCE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const hash = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const iso = (value) => new Date(value).toISOString();
const expired = (record, now) => !(Date.parse(record.expiresAt) > now);
// The retention deadline is an authorization boundary, not a cleanup hint.
const retained = (record, now) =>
  Boolean(record && Date.parse(record.purgeAt) > now);

export class DotBridgeError extends Error {
  constructor(message, status = 400, rpc = -32602, reason) {
    super(message);
    this.status = status;
    this.rpc = rpc;
    this.reason = reason;
  }
}
const invalid = (message) => new DotBridgeError(message);
const denied = () =>
  new DotBridgeError("Dot bridge access denied.", 403, -32001);
const unavailable = () =>
  new DotBridgeError("Dot bridge unavailable or not configured.", 503, -32002);
const missing = () => new DotBridgeError("Request not found.", 404, -32002);
const conflict = () =>
  new DotBridgeError(
    "Request state changed. Reload before continuing.",
    409,
    -32002,
  );

const idSchema = { type: "string", pattern: ID.source };
const threadSchema = { type: "string", pattern: THREAD.source };
const schema = (properties, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
export const DOT_BRIDGE_EVENT = Object.freeze({
  name: EVENT,
  description:
    "An owner explicitly requested a text-only reply in a NovariumAI conversation. Event carries identifiers only; use the scoped read tool to retrieve the approved text.",
  delivery: ["webhook"],
  inputSchema: schema({
    thread_id: threadSchema,
    pairing_code: { type: "string", pattern: PAIR_CODE.source },
    target: { type: "string", enum: [TARGET] },
  }),
  payloadSchema: schema({
    request_id: idSchema,
    thread_id: threadSchema,
    subscription_id: idSchema,
  }),
});
export const DOT_BRIDGE_TOOLS = Object.freeze([
  {
    name: "read_dot_request",
    title: "Read explicitly shared NovariumAI request",
    description:
      "Read only the exact consented text from this active subscription; do not read unrelated account data.",
    inputSchema: schema({
      request_id: idSchema,
      thread_id: threadSchema,
      subscription_id: idSchema,
    }),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "return_dot_result",
    title: "Return a text-only result to NovariumAI",
    description:
      "Return a text-only reply for this exact active request; do not include private ChatGPT memory, emails, credentials or other account data. No external actions are authorized.",
    inputSchema: schema({
      request_id: idSchema,
      thread_id: threadSchema,
      subscription_id: idSchema,
      result: { type: "string", minLength: 1, maxLength: 4000 },
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
]);

// Derive a separate encryption key from the existing MCP OAuth secret. No raw
// callback URL/signing key is persisted. Reconnect after key rotation.
function keyFor(env) {
  const secret = (env.MCP_OAUTH_SECRET || env.MCP_ACCESS_TOKEN || "").trim();
  return secret.length >= 32
    ? createHash("sha256")
        .update("novarium-dot-bridge-v1\0")
        .update(secret)
        .digest()
    : null;
}
function seal(key, id, callback) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(id));
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(callback)),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString(
    "base64url",
  );
}
function unseal(key, id, encoded) {
  try {
    const bytes = Buffer.from(encoded, "base64url");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      bytes.subarray(0, 12),
    );
    decipher.setAAD(Buffer.from(id));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([
        decipher.update(bytes.subarray(28)),
        decipher.final(),
      ]).toString(),
    );
  } catch {
    throw unavailable();
  }
}
function exact(value, keys) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !keys.includes(key))
  )
    throw invalid("Unexpected arguments.");
}
function validId(value) {
  if (typeof value !== "string" || !ID.test(value))
    throw invalid("Invalid request or subscription ID.");
  return value;
}
function validThread(value) {
  if (typeof value !== "string" || !THREAD.test(value))
    throw invalid("Use a current NovariumAI chat thread.");
  return value;
}
function text(value, max) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw invalid(`Text must contain 1–${max} characters.`);
  // Only obvious credential/email patterns can be screened deterministically;
  // the user must still approve the exact text. Never claim full DLP.
  if (
    /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|AIza[A-Za-z0-9_-]{20,}|Bearer [A-Za-z0-9._~+/-]{16,}|whsec_[A-Za-z0-9+/]{20,})\b|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/iu.test(
      value,
    )
  )
    throw invalid(
      "Do not include credentials or email addresses in this pilot.",
    );
  return value.trim();
}
function owner(identity) {
  if (identity?.role !== "owner" || !identity?.memoryOwnerId) throw denied();
  return identity.memoryOwnerId;
}
function grant(identity) {
  owner(identity);
  if (
    !identity.grantId ||
    !identity.id ||
    !identity.clientId ||
    !identity.scopes?.includes(CHATGPT_MCP_SCOPE)
  )
    throw denied();
  return identity.grantId;
}
function sameGrant(sub, identity) {
  return (
    sub.grantId === identity.grantId &&
    sub.subject === identity.id &&
    sub.clientId === identity.clientId &&
    sub.ownerId === identity.memoryOwnerId
  );
}
function publicTask(record, now) {
  const withinRetention = retained(record, now);
  const status =
    !withinRetention ||
    (["prepared", "waiting"].includes(record.status) && expired(record, now))
      ? "expired"
      : record.status;
  return {
    requestId: record.requestId,
    threadId: record.threadId,
    subscriptionId: record.subscriptionId,
    status,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    consentedAt: record.consentedAt,
    delivery: record.delivery,
    ...(withinRetention && record.status === "completed" && record.completedAt
      ? {
          completedAt: record.completedAt,
          result: record.result,
          source: record.resultSource,
          dotIdentityVerified: false,
        }
      : {}),
  };
}

export function createDotBridgeService({
  env = process.env,
  documentStore,
  now = () => Date.now(),
  assertGrant = assertMcpGrantActive,
  sendCallback,
  ownsThread,
} = {}) {
  const allowedHosts = String(env.DOT_BRIDGE_CALLBACK_HOSTS || "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter((x) => /^[a-z0-9.-]+$/u.test(x));
  const key = keyFor(env);
  const configured =
    env.DOT_BRIDGE_ENABLED === "true" &&
    allowedHosts.length > 0 &&
    Boolean(key);
  let store = documentStore;
  const db = () => (store ||= createFirestoreDocumentStore({ env }));
  const send = sendCallback || createCallbackSender(allowedHosts);
  const requireEnabled = () => {
    if (!configured) throw unavailable();
  };
  const record = async (collection, id) =>
    db().get(collection, id, { includeMetadata: true });
  const pairId = (ownerId, threadId) => hash([ownerId, threadId]);
  const pairRecord = (ownerId, threadId) =>
    record(PAIRS, pairId(ownerId, threadId));
  const ownThread =
    ownsThread ||
    ((ownerId, threadId) =>
      createFirestoreMemoryStore({
        env,
        documentStore: db(),
      }).ownsConversationSession(threadId, ownerId));
  const requireThread = async (ownerId, threadId) => {
    if (!(await ownThread(ownerId, threadId))) throw missing();
  };
  const durable = (data) => ({ ...data, purgeAt: new Date(data.purgeAt) });
  function pairWrite(pair, data) {
    return {
      type: "set",
      collection: PAIRS,
      id: pair.id,
      data: durable(data),
      ...(pair.updateTime
        ? { updateTime: pair.updateTime }
        : { createOnly: true }),
    };
  }
  async function requestRows(pair) {
    const ids = Array.isArray(pair?.data?.requestIds)
      ? pair.data.requestIds
      : [];
    if (ids.length > MAX_REQUESTS || ids.some((id) => !ID.test(id)))
      throw unavailable();
    const docs = await Promise.all(ids.map((id) => record(TASKS, id)));
    return docs.filter(
      (x) =>
        x &&
        retained(x.data, now()) &&
        x.data.ownerId === pair.data.ownerId &&
        x.data.threadId === pair.data.threadId,
    );
  }
  async function liveRequestIds(pair) {
    return (await requestRows(pair)).map((x) => x.id);
  }
  async function purgeExpired(limit = 50) {
    let count = 0;
    for (const collection of [TASKS, SUBS, PAIRS]) {
      const docs = await db().query(collection, {
        filters: [
          {
            field: "purgeAt",
            op: "LESS_THAN_OR_EQUAL",
            value: new Date(now()),
          },
        ],
        limit,
        includeMetadata: true,
      });
      for (const doc of docs) {
        if (!(Date.parse(doc.data.purgeAt) <= now())) continue;
        try {
          const graceEnd = Date.parse(doc.data.expiresAt) + HOUR * 24;
          if (
            collection === TASKS &&
            doc.data.status === "waiting" &&
            graceEnd > now()
          ) {
            await db().set(
              collection,
              doc.id,
              durable({
                ...doc.data,
                status: "expired",
                prompt: null,
                promptHash: null,
                result: null,
                resultSource: null,
                completedAt: null,
                purgeAt: iso(graceEnd),
              }),
              { updateTime: doc.updateTime },
            );
          } else
            await db().delete(collection, doc.id, {
              updateTime: doc.updateTime,
            });
          count++;
        } catch (e) {
          if (!isFirestoreWriteConflict(e)) throw e;
        }
      }
    }
    return count;
  }
  const grantIdentity = (sub) => ({
    id: sub.subject,
    memoryOwnerId: sub.ownerId,
    role: "owner",
    clientId: sub.clientId,
    grantId: sub.grantId,
    scopes: sub.scopes,
  });
  async function grantVersion(sub) {
    // Existing durable OAuth record; no new permissions, token or secret.
    if (db().backend !== "firestore") {
      await assertGrant(grantIdentity(sub), { env });
      return null;
    }
    const doc = await createFirestoreMcpOAuthStore({
      env,
      documentStore: db(),
    }).getGrant(sub.grantId);
    const g = doc?.data;
    if (
      !doc?.updateTime ||
      !g ||
      g.revokedAt ||
      g.deleted ||
      !(Date.parse(g.expiresAt) > now()) ||
      g.subject !== sub.subject ||
      g.memoryOwnerId !== sub.ownerId ||
      g.role !== "owner" ||
      g.clientId !== sub.clientId ||
      g.grantId !== sub.grantId ||
      !Array.isArray(g.scopes) ||
      JSON.stringify([...g.scopes].sort()) !==
        JSON.stringify([...sub.scopes].sort())
    )
      throw denied();
    return doc.updateTime;
  }
  function verifyVersion(collection, doc) {
    if (!doc?.id || !doc.updateTime) throw unavailable();
    return {
      type: "verify",
      collection,
      id: doc.id,
      updateTime: doc.updateTime,
    };
  }
  function grantChecks(sub, version) {
    if (version === null) return [];
    if (!version) throw denied();
    const { grantCollection } = createFirestoreMcpOAuthStore({
      env,
      documentStore: db(),
    });
    return [
      verifyVersion(grantCollection, { id: sub.grantId, updateTime: version }),
    ];
  }
  function subscriptionChecks(subscription) {
    return [
      verifyVersion(SUBS, subscription),
      verifyVersion(PAIRS, subscription.pair),
      ...grantChecks(subscription.data, subscription.grantVersion),
    ];
  }
  async function checkSubscription(id, ownerId, threadId, identity) {
    await requireThread(ownerId, threadId);
    const pair = await pairRecord(ownerId, threadId);
    if (
      !pair ||
      pair.data.ownerId !== ownerId ||
      pair.data.threadId !== threadId ||
      pair.data.subscriptionId !== id ||
      pair.data.target !== TARGET
    )
      throw denied();
    const doc = await record(SUBS, validId(id));
    const sub = doc?.data;
    if (
      !sub ||
      sub.ownerId !== ownerId ||
      sub.threadId !== threadId ||
      sub.pairingHash !== pair.data.pairingHash ||
      (identity && !sameGrant(sub, identity))
    )
      throw missing();
    if (sub.revokedAt || expired(sub, now())) throw denied();
    try {
      const callback = unseal(key, id, sub.callback);
      validateCallback(callback.url, allowedHosts);
      signingKey(callback.secret);
    } catch {
      throw unavailable();
    }
    await assertGrant(grantIdentity(sub), { env });
    const checkedGrantVersion = await grantVersion(sub);
    // A grant lookup is asynchronous. Do not trust the pre-lookup subscription
    // or pairing snapshots if the owner revoked/re-paired during that await.
    const [latestPair, latestSub, latestGrantVersion] = await Promise.all([
      pairRecord(ownerId, threadId),
      record(SUBS, id),
      checkedGrantVersion === null ? null : grantVersion(sub),
    ]);
    if (
      !latestPair ||
      !latestSub ||
      latestGrantVersion !== checkedGrantVersion ||
      latestPair.updateTime !== pair.updateTime ||
      latestSub.updateTime !== doc.updateTime ||
      latestSub.data.revokedAt ||
      expired(latestSub.data, now()) ||
      !retained(latestSub.data, now())
    )
      throw denied();
    return {
      ...latestSub,
      pair: latestPair,
      grantVersion: checkedGrantVersion,
    };
  }
  async function fenceTask(current, subscription) {
    const task = current.data;
    // Fetch every version again after asynchronous authorization checks. No
    // prompt/result is returned from a snapshot invalidated by cancellation,
    // callback revocation or a replaced owner pairing while the grant loaded.
    const checkedGrantVersion = await grantVersion(subscription.data);
    if (checkedGrantVersion !== subscription.grantVersion) throw denied();
    const [freshTask, freshSub, freshPair, freshGrantVersion] =
      await Promise.all([
        record(TASKS, current.id),
        record(SUBS, subscription.id),
        pairRecord(task.ownerId, task.threadId),
        checkedGrantVersion === null ? null : grantVersion(subscription.data),
      ]);
    if (
      !freshTask ||
      !freshSub ||
      !freshPair ||
      freshGrantVersion !== checkedGrantVersion ||
      freshTask.updateTime !== current.updateTime ||
      freshSub.updateTime !== subscription.updateTime ||
      freshPair.updateTime !== subscription.pair.updateTime ||
      freshSub.data.revokedAt ||
      expired(freshSub.data, now()) ||
      !retained(freshSub.data, now()) ||
      !retained(freshTask.data, now()) ||
      expired(freshTask.data, now()) ||
      freshTask.data.subscriptionEpoch !== freshSub.data.epoch ||
      !["waiting", "completed"].includes(freshTask.data.status)
    )
      throw denied();
    return {
      current: freshTask,
      subscription: {
        ...freshSub,
        pair: freshPair,
        grantVersion: checkedGrantVersion,
      },
    };
  }
  async function getTask(identity, args) {
    const ownerId = owner(identity);
    const threadId = validThread(args.thread_id);
    const requestId = validId(args.request_id);
    grant(identity);
    requireEnabled();
    const subscriptionId = validId(args.subscription_id);
    const current = await record(TASKS, requestId);
    const task = current?.data;
    if (
      !task ||
      task.ownerId !== ownerId ||
      task.threadId !== threadId ||
      task.subscriptionId !== subscriptionId ||
      !task.consentedAt
    )
      throw missing();
    if (
      !retained(task, now()) ||
      expired(task, now()) ||
      !["waiting", "completed"].includes(task.status)
    )
      throw denied();
    const subscription = await checkSubscription(
      subscriptionId,
      ownerId,
      threadId,
      identity,
    );
    return fenceTask(current, subscription);
  }
  async function mutateTask(id, mutate) {
    for (let n = 0; n < 3; n++) {
      const doc = await record(TASKS, id);
      if (!doc || !retained(doc.data, now())) throw missing();
      const next = mutate(doc.data);
      if (!next) return doc.data;
      try {
        await db().set(TASKS, id, durable(next), {
          updateTime: doc.updateTime,
        });
        return next;
      } catch (e) {
        if (!isFirestoreWriteConflict(e)) throw e;
      }
    }
    throw conflict();
  }
  return Object.freeze({
    enabled: configured,
    async status(identity, threadId) {
      const ownerId = owner(identity);
      validThread(threadId);
      if (!configured)
        return {
          enabled: false,
          connection: "not-connected",
          reason: [
            env.DOT_BRIDGE_ENABLED !== "true" && "DOT_BRIDGE_ENABLED",
            !allowedHosts.length && "DOT_BRIDGE_CALLBACK_HOSTS",
            !key && "MCP OAuth encryption",
          ]
            .filter(Boolean)
            .join(", "),
          subscriptions: [],
          requests: [],
        };
      if (!(await ownThread(ownerId, threadId)))
        return {
          enabled: true,
          eligible: false,
          connection: "not-connected",
          dotIdentityVerified: false,
          reason:
            "Start a saved chat owned only by this account before pairing.",
          subscriptions: [],
          requests: [],
        };
      await purgeExpired(10);
      // Direct marker, never the first 100 arbitrary rows. No stale records can
      // hide a valid subscription. Requests are bounded by atomic admission.
      const pair = await pairRecord(ownerId, threadId);
      const active = [];
      if (pair?.data.subscriptionId) {
        try {
          const row = await checkSubscription(
            pair.data.subscriptionId,
            ownerId,
            threadId,
          );
          active.push({
            subscriptionId: row.id,
            expiresAt: row.data.expiresAt,
            target: TARGET,
          });
        } catch {}
      }
      const tasks = pair ? await requestRows(pair) : [];
      return {
        enabled: true,
        eligible: true,
        connection: active.length
          ? "paired-callback-unverified"
          : "not-connected",
        dotIdentityVerified: false,
        reason: active.length
          ? "Owner selected personal Dot and callback verified; actual personal Dot round-trip not independently verified."
          : "Generate a pairing marker and ask your actual Dot to subscribe.",
        subscriptions: active,
        requests: tasks
          .filter(
            (row) =>
              row?.data.ownerId === ownerId &&
              row.data.threadId === threadId &&
              retained(row.data, now()),
          )
          .map((row) => publicTask(row.data, now())),
      };
    },
    async preparePair(identity, threadId) {
      const ownerId = owner(identity);
      requireEnabled();
      validThread(threadId);
      await requireThread(ownerId, threadId);
      await purgeExpired(10);
      const previous = await pairRecord(ownerId, threadId);
      if (previous?.data.subscriptionId) {
        let live = false;
        try {
          await checkSubscription(
            previous.data.subscriptionId,
            ownerId,
            threadId,
          );
          live = true;
        } catch {}
        if (live) throw conflict();
      }
      const code = randomBytes(18).toString("hex");
      const pairingHash = hash(code);
      const pair = previous || { id: pairId(ownerId, threadId) };
      const data = {
        ownerId,
        threadId,
        target: TARGET,
        pairingHash,
        pairingExpiresAt: iso(now() + 15 * 60000),
        subscriptionId: null,
        requestIds: await liveRequestIds(previous),
        purgeAt: iso(now() + 48 * HOUR),
      };
      try {
        await db().commitOperations([pairWrite(pair, data)]);
      } catch (e) {
        if (isFirestoreWriteConflict(e)) throw conflict();
        throw e;
      }
      return {
        threadId,
        target: TARGET,
        pairingCode: code,
        expiresAt: data.pairingExpiresAt,
        dotIdentityVerified: false,
      };
    },
    async cleanupExpired() {
      return configured || allowedHosts.length > 0 ? purgeExpired() : 0;
    },
    async listEvents(identity) {
      grant(identity);
      requireEnabled();
      return { events: [DOT_BRIDGE_EVENT] };
    },
    async subscribe(identity, params) {
      const grantId = grant(identity);
      requireEnabled();
      exact(params, ["name", "arguments", "delivery", "cursor", "ttlMs"]);
      if (params.name !== EVENT || params.cursor != null)
        throw invalid("Unsupported event or replay cursor.");
      exact(params.arguments, ["thread_id", "pairing_code", "target"]);
      const threadId = validThread(params.arguments.thread_id);
      const code = params.arguments.pairing_code;
      if (
        params.arguments.target !== TARGET ||
        typeof code !== "string" ||
        !PAIR_CODE.test(code)
      )
        throw invalid("A personal Dot pairing marker is required.");
      const pairingHash = hash(code);
      exact(params.delivery, ["mode", "url", "secret"]);
      if (params.delivery.mode !== "webhook")
        throw invalid("Only webhooks are supported.");
      let url;
      try {
        if (
          typeof params.delivery.url !== "string" ||
          params.delivery.url.length > 2048 ||
          typeof params.delivery.secret !== "string" ||
          params.delivery.secret.length > 100
        )
          throw invalid("Invalid callback.");
        url = validateCallback(params.delivery.url, allowedHosts).toString();
        signingKey(params.delivery.secret);
      } catch {
        throw invalid("Invalid callback destination or signing key.");
      }
      if (
        params.ttlMs != null &&
        (!Number.isInteger(params.ttlMs) || params.ttlMs < 60000)
      )
        throw invalid("Subscription TTL must be at least one minute.");
      // Subscribe only after authentication. Verify with a signed, random challenge.
      const ownerId = owner(identity),
        id = hash([
          ownerId,
          identity.id,
          grantId,
          url,
          EVENT,
          threadId,
          pairingHash,
        ]);
      await requireThread(ownerId, threadId);
      const pair = await pairRecord(ownerId, threadId);
      if (
        !pair ||
        pair.data.ownerId !== ownerId ||
        pair.data.threadId !== threadId ||
        pair.data.target !== TARGET ||
        pair.data.pairingHash !== pairingHash ||
        (pair.data.subscriptionId && pair.data.subscriptionId !== id) ||
        (!pair.data.subscriptionId &&
          !(Date.parse(pair.data.pairingExpiresAt) > now()))
      )
        throw denied();
      const callback = { id, url, secret: params.delivery.secret };
      await assertGrant(identity, { env });
      const current = await record(SUBS, id);
      if (
        pair.data.subscriptionId &&
        (!current || current.data.revokedAt || expired(current.data, now()))
      )
        throw denied();
      let cached = false;
      try {
        cached = Boolean(
          current &&
          !current.data.revokedAt &&
          !expired(current.data, now()) &&
          Date.parse(current.data.verifiedAt) > now() - 15 * 60000 &&
          unseal(key, id, current.data.callback).secret === callback.secret,
        );
      } catch {}
      if (!cached) {
        const challenge = randomBytes(32).toString("hex");
        let response;
        try {
          response = await send(
            callback,
            { type: "verification", challenge },
            `verify_${randomBytes(18).toString("hex")}`,
          );
        } catch {
          throw new DotBridgeError(
            "Callback verification failed.",
            400,
            -32015,
            "challenge_failed",
          );
        }
        let echoed;
        try {
          echoed = JSON.parse(response.body).challenge;
        } catch {}
        if (
          !(response.status >= 200 && response.status < 300) ||
          typeof echoed !== "string" ||
          Buffer.byteLength(echoed) !== Buffer.byteLength(challenge) ||
          !timingSafeEqual(Buffer.from(echoed), Buffer.from(challenge))
        )
          throw new DotBridgeError(
            "Callback verification failed.",
            400,
            -32015,
            "challenge_failed",
          );
      }
      const expiry = iso(
        now() + Math.min(HOUR * 24, params.ttlMs ?? HOUR * 24),
      );
      // A revoked subscription may be explicitly recreated, but old requests
      // remain inaccessible by binding each request to its subscription epoch.
      const epoch =
        current && !current.data.revokedAt && !expired(current.data, now())
          ? current.data.epoch
          : randomBytes(16).toString("hex");
      const data = {
        ownerId,
        ownerThread: hash([ownerId, threadId]),
        pairingHash,
        target: TARGET,
        purgeAt: expiry,
        subject: identity.id,
        clientId: identity.clientId,
        grantId,
        scopes: identity.scopes,
        threadId,
        epoch,
        expiresAt: expiry,
        revokedAt: null,
        callback: seal(key, id, callback),
        verifiedAt: cached ? current.data.verifiedAt : iso(now()),
      };
      await assertGrant(identity, { env });
      const finalGrantVersion = await grantVersion(data);
      if (
        (!current && !(Date.parse(pair.data.pairingExpiresAt) > now())) ||
        (current && expired(current.data, now()))
      )
        throw denied();
      try {
        await db().commitOperations([
          {
            type: "set",
            collection: SUBS,
            id,
            data: durable(data),
            ...(current
              ? { updateTime: current.updateTime }
              : { createOnly: true }),
          },
          pairWrite(pair, {
            ...pair.data,
            subscriptionId: id,
            purgeAt: iso(now() + 48 * HOUR),
          }),
          ...grantChecks(data, finalGrantVersion),
        ]);
      } catch (e) {
        if (isFirestoreWriteConflict(e)) throw conflict();
        throw e;
      }
      return { id, refreshBefore: expiry, cursor: null, truncated: false };
    },
    async unsubscribe(identity, params) {
      const grantId = grant(identity);
      requireEnabled();
      exact(params, ["name", "arguments", "delivery"]);
      if (params.name !== EVENT) throw invalid("Unknown event.");
      exact(params.arguments, ["thread_id", "pairing_code", "target"]);
      const threadId = validThread(params.arguments.thread_id);
      const code = params.arguments.pairing_code;
      if (
        params.arguments.target !== TARGET ||
        typeof code !== "string" ||
        !PAIR_CODE.test(code)
      )
        throw invalid("A personal Dot pairing marker is required.");
      const pairingHash = hash(code);
      exact(params.delivery, ["mode", "url"]);
      if (params.delivery.mode !== "webhook")
        throw invalid("Only webhooks are supported.");
      let url;
      try {
        url = validateCallback(params.delivery.url, allowedHosts).toString();
      } catch {
        throw invalid("Invalid callback destination.");
      }
      const id = hash([
        owner(identity),
        identity.id,
        grantId,
        url,
        EVENT,
        threadId,
        pairingHash,
      ]);
      const doc = await record(SUBS, id);
      if (!doc || !sameGrant(doc.data, identity)) return {};
      if (!doc.data.revokedAt)
        await db().set(
          SUBS,
          id,
          durable({
            ...doc.data,
            callback: null,
            revokedAt: iso(now()),
            purgeAt: iso(now()),
          }),
          { updateTime: doc.updateTime },
        );
      return {};
    },
    async revoke(identity, id, threadId) {
      const ownerId = owner(identity);
      validId(id);
      validThread(threadId);
      const doc = await record(SUBS, id);
      if (
        !doc ||
        doc.data.ownerId !== ownerId ||
        doc.data.threadId !== threadId
      )
        throw missing();
      if (!doc.data.revokedAt)
        await db().set(
          SUBS,
          id,
          durable({
            ...doc.data,
            callback: null,
            revokedAt: iso(now()),
            purgeAt: iso(now()),
          }),
          { updateTime: doc.updateTime },
        );
      return {};
    },
    async create(identity, args) {
      const ownerId = owner(identity);
      requireEnabled();
      exact(args, ["threadId", "subscriptionId", "nonce", "consent", "text"]);
      const threadId = validThread(args.threadId),
        subscriptionId = validId(args.subscriptionId);
      if (
        args.consent !== true ||
        typeof args.nonce !== "string" ||
        !NONCE.test(args.nonce)
      )
        throw invalid("Explicit consent and a request nonce are required.");
      const prompt = text(args.text, 2000),
        subDoc = await checkSubscription(subscriptionId, ownerId, threadId),
        sub = subDoc.data;
      const requestId = hash([ownerId, threadId, subscriptionId, args.nonce]);
      const createdAt = iso(now());
      const task = {
        requestId,
        ownerId,
        ownerThread: hash([ownerId, threadId]),
        threadId,
        subscriptionId,
        subscriptionEpoch: sub.epoch,
        consentedAt: createdAt,
        createdAt,
        expiresAt: iso(Math.min(now() + HOUR, Date.parse(sub.expiresAt))),
        purgeAt: iso(Math.min(now() + HOUR, Date.parse(sub.expiresAt))),
        status: "waiting",
        delivery: "pending",
        allowedAction: "text-only-reply",
        promptHash: hash(prompt),
        prompt,
      };
      const previous = (await record(TASKS, requestId))?.data;
      if (previous) {
        if (!retained(previous, now())) throw missing();
        if (previous.promptHash !== hash(prompt)) throw conflict();
        return publicTask(previous, now());
      }
      await purgeExpired(10);
      const pair = await pairRecord(ownerId, threadId);
      if (
        !pair ||
        pair.data.subscriptionId !== subscriptionId ||
        pair.data.pairingHash !== sub.pairingHash
      )
        throw denied();
      const requestIds = await liveRequestIds(pair);
      if (expired(sub, now()) || !retained(sub, now())) throw denied();
      if (requestIds.length >= MAX_REQUESTS)
        throw new DotBridgeError(
          "This pilot allows at most 20 retained requests per thread. Wait for retention expiry.",
          429,
          -32002,
        );
      try {
        await db().commitOperations([
          {
            type: "set",
            collection: TASKS,
            id: requestId,
            data: durable(task),
            createOnly: true,
          },
          pairWrite(pair, {
            ...pair.data,
            requestIds: [...requestIds, requestId],
            purgeAt: iso(now() + 48 * HOUR),
          }),
          verifyVersion(SUBS, subDoc),
          ...grantChecks(sub, subDoc.grantVersion),
        ]);
      } catch (e) {
        if (!isFirestoreWriteConflict(e)) throw e;
        const previous = (await record(TASKS, requestId))?.data;
        if (!retained(previous, now()) || previous.promptHash !== hash(prompt))
          throw conflict();
        await checkSubscription(subscriptionId, ownerId, threadId);
        return publicTask(previous, now());
      }
      // Never send the text itself in a webhook, only the minimum identifiers.
      // No automatic resend on an ambiguous network failure; repeat requests
      // return the same task and event ID, not another external notification.
      try {
        const live = await checkSubscription(subscriptionId, ownerId, threadId);
        if (live.data.epoch !== sub.epoch) throw denied();
        const latest = (await record(TASKS, requestId))?.data;
        if (!retained(latest, now())) throw missing();
        if (latest.status !== "waiting" || expired(latest, now()))
          return publicTask(latest, now());
        const callback = unseal(key, subscriptionId, live.data.callback);
        const result = await send(
          callback,
          {
            eventId: requestId,
            name: EVENT,
            timestamp: createdAt,
            data: {
              request_id: requestId,
              thread_id: threadId,
              subscription_id: subscriptionId,
            },
            cursor: null,
          },
          requestId,
        );
        if (result.status === 410) {
          try {
            await db().set(
              SUBS,
              subscriptionId,
              durable({
                ...live.data,
                callback: null,
                revokedAt: iso(now()),
                purgeAt: iso(now()),
              }),
              { updateTime: live.updateTime },
            );
          } catch (e) {
            if (!isFirestoreWriteConflict(e)) throw e;
          }
        }
        const updated = await mutateTask(requestId, (current) => ({
          ...current,
          delivery:
            result.status >= 200 && result.status < 300
              ? "accepted"
              : "not-accepted",
        }));
        return publicTask(updated, now());
      } catch {
        const updated = await mutateTask(requestId, (current) => ({
          ...current,
          delivery: "unconfirmed",
        }));
        return publicTask(updated, now());
      }
    },
    async cancel(identity, requestId, threadId) {
      const ownerId = owner(identity);
      requireEnabled();
      validId(requestId);
      validThread(threadId);
      return publicTask(
        await mutateTask(requestId, (current) => {
          if (current.ownerId !== ownerId || current.threadId !== threadId)
            throw missing();
          if (current.status === "completed") throw conflict();
          return { ...current, status: "declined", prompt: null };
        }),
        now(),
      );
    },
    async forget(identity, requestId, threadId) {
      const ownerId = owner(identity);
      validId(requestId);
      validThread(threadId);
      return publicTask(
        await mutateTask(requestId, (current) => {
          if (current.ownerId !== ownerId || current.threadId !== threadId)
            throw missing();
          return {
            ...current,
            status: "declined",
            prompt: null,
            promptHash: null,
            result: null,
            resultSource: null,
            completedAt: null,
            forgottenAt: iso(now()),
          };
        }),
        now(),
      );
    },
    async browserRead(identity, requestId, threadId) {
      const ownerId = owner(identity);
      requireEnabled();
      validId(requestId);
      validThread(threadId);
      const current = await record(TASKS, requestId),
        task = current?.data;
      if (!task || task.ownerId !== ownerId || task.threadId !== threadId)
        throw missing();
      if (
        !retained(task, now()) ||
        expired(task, now()) ||
        !task.consentedAt ||
        task.status !== "waiting"
      )
        throw denied();
      const sub = await checkSubscription(
        task.subscriptionId,
        ownerId,
        threadId,
      );
      const fresh = (await fenceTask(current, sub)).current.data;
      if (
        fresh.status !== "waiting" ||
        !retained(fresh, now()) ||
        expired(fresh, now())
      )
        throw denied();
      return {
        requestId,
        threadId,
        allowedAction: "text-only-reply",
        text: fresh.prompt,
        expiresAt: fresh.expiresAt,
      };
    },
    async browserReply(identity, requestId, threadId, value) {
      const ownerId = owner(identity);
      requireEnabled();
      validId(requestId);
      validThread(threadId);
      const result = text(value, 4000),
        current = await record(TASKS, requestId),
        task = current?.data;
      if (!task || task.ownerId !== ownerId || task.threadId !== threadId)
        throw missing();
      if (
        !retained(task, now()) ||
        expired(task, now()) ||
        !task.consentedAt ||
        !["waiting", "completed"].includes(task.status)
      )
        throw denied();
      const sub = await checkSubscription(
        task.subscriptionId,
        ownerId,
        threadId,
      );
      await fenceTask(current, sub);
      if (
        !retained(task, now()) ||
        expired(task, now()) ||
        task.subscriptionEpoch !== sub.data.epoch
      )
        throw denied();
      if (task.status === "completed") {
        if (task.result === result) return publicTask(task, now());
        throw conflict();
      }
      // A browser session is not proof of a particular Dot's identity. Preserve
      // its actual source distinctly from an authenticated MCP connector.
      const completed = {
        ...task,
        status: "completed",
        result,
        resultSource: "authenticated-browser-session",
        completedAt: iso(now()),
        prompt: null,
        purgeAt: iso(now() + HOUR * 24),
      };
      try {
        await db().commitOperations([
          {
            type: "set",
            collection: TASKS,
            id: requestId,
            data: durable(completed),
            updateTime: current.updateTime,
          },
          ...subscriptionChecks(sub),
        ]);
      } catch (e) {
        if (isFirestoreWriteConflict(e)) throw conflict();
        throw e;
      }
      return publicTask(completed, now());
    },
    async read(identity, args) {
      exact(args, ["request_id", "thread_id", "subscription_id"]);
      const { current, subscription } = await getTask(identity, args);
      if (
        !retained(current.data, now()) ||
        expired(current.data, now()) ||
        current.data.subscriptionEpoch !== subscription.data.epoch ||
        current.data.status !== "waiting"
      )
        throw denied();
      return {
        requestId: current.id,
        threadId: current.data.threadId,
        allowedAction: "text-only-reply",
        text: current.data.prompt,
        expiresAt: current.data.expiresAt,
      };
    },
    async complete(identity, args) {
      exact(args, ["request_id", "thread_id", "subscription_id", "result"]);
      const result = text(args.result, 4000),
        { current, subscription } = await getTask(identity, args);
      if (
        !retained(current.data, now()) ||
        expired(current.data, now()) ||
        current.data.subscriptionEpoch !== subscription.data.epoch
      )
        throw denied();
      if (current.data.status === "completed") {
        if (current.data.result === result)
          return publicTask(current.data, now());
        throw conflict();
      }
      const completed = {
        ...current.data,
        status: "completed",
        result,
        resultSource: "authenticated-chatgpt-connector",
        completedAt: iso(now()),
        prompt: null,
        purgeAt: iso(now() + HOUR * 24),
      };
      try {
        await db().commitOperations([
          {
            type: "set",
            collection: TASKS,
            id: current.id,
            data: durable(completed),
            updateTime: current.updateTime,
          },
          ...subscriptionChecks(subscription),
        ]);
      } catch (e) {
        if (!isFirestoreWriteConflict(e)) throw e;
        const latest = (await getTask(identity, args)).current.data;
        if (
          retained(latest, now()) &&
          !expired(latest, now()) &&
          latest.status === "completed" &&
          latest.result === result
        )
          return publicTask(latest, now());
        throw conflict();
      }
      return publicTask(completed, now());
    },
  });
}
let singleton;
export const getDotBridgeService = () =>
  (singleton ||= createDotBridgeService());
