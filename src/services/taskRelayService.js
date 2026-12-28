import { createHash, randomUUID } from "node:crypto";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";
import { createFirestoreMcpOAuthStore } from "./firestoreMcpOAuthStore.js";
import { MCP_READ_SCOPE, MCP_TASKS_WRITE_SCOPE } from "./mcpOAuthService.js";
import {
  TaskManagementError,
  ASSISTANT_RELAY_TASK_TYPE,
} from "./taskManagementService.js";

export const RELAY_TYPE = ASSISTANT_RELAY_TASK_TYPE;
const NONCE =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const validNonce = (value) => typeof value === "string" && NONCE.test(value);
const TTL_MS = 15 * 60 * 1000;
const reject = (message = "Заявката за тест не е достъпна.") =>
  new TaskManagementError(message, 409, "RELAY_UNAVAILABLE");
const deny = () =>
  new TaskManagementError("Само за собственика.", 403, "RELAY_FORBIDDEN");
const hash = (value) => createHash("sha256").update(value).digest("hex");

export function createTaskRelayService({
  env = process.env,
  documentStore,
  now = Date.now,
  nonce = randomUUID,
} = {}) {
  const collection = String(
    env.FIRESTORE_TASK_COLLECTION || "synchron-tasks-v1",
  ).trim();
  let db = documentStore;
  const store = () => (db ||= createFirestoreDocumentStore({ env }));
  function address(identity) {
    if (identity?.role !== "owner" || !identity.memoryOwnerId) throw deny();
    const ownerHash = hash("synchron-task-owner-v1\0" + identity.memoryOwnerId);
    return { id: "relay-" + ownerHash, ownerHash };
  }
  async function load(identity) {
    const key = address(identity);
    const doc = await store().get(collection, key.id, {
      includeMetadata: true,
    });
    if (
      doc &&
      (!doc.updateTime ||
        doc.data?.type !== RELAY_TYPE ||
        doc.data.ownerHash !== key.ownerHash ||
        !validNonce(doc.data.nonce) ||
        !Number.isSafeInteger(doc.data.expiresAt))
    )
      throw reject();
    return { key, doc };
  }
  const deadline = (task) =>
    Math.min(task.expiresAt, task.grantExpiresAt ?? Infinity);
  const active = (task) =>
    task &&
    deadline(task) > now() &&
    ["ready", "claimed"].includes(task.status);
  const view = (task) =>
    !task
      ? { status: "empty", nonce: null }
      : {
          type: RELAY_TYPE,
          status: deadline(task) <= now() ? "expired" : task.status,
          nonce: task.nonce,
          expiresAt: new Date(deadline(task)).toISOString(),
          ...(deadline(task) > now() && task.status === "completed"
            ? { result: task.result }
            : {}),
          source: "authenticated-owner-connector",
        };
  async function write(key, doc, data, checks = []) {
    await store().commitOperations([
      ...checks,
      {
        type: "set",
        collection,
        id: key.id,
        data,
        ...(doc ? { updateTime: doc.updateTime } : { createOnly: true }),
      },
    ]);
  }
  async function grant(identity) {
    address(identity);
    if (
      !identity.grantId ||
      !identity.clientId ||
      !(identity.subject || identity.id) ||
      !identity.scopes?.includes(MCP_READ_SCOPE) ||
      !identity.scopes?.includes(MCP_TASKS_WRITE_SCOPE)
    )
      throw deny();
    const grants = createFirestoreMcpOAuthStore({
      env,
      documentStore: store(),
    });
    const row = await grants.getGrant(identity.grantId);
    const g = row?.data;
    if (
      !row?.updateTime ||
      !g ||
      g.revokedAt ||
      g.deleted ||
      !(Date.parse(g.expiresAt) > now()) ||
      g.grantId !== identity.grantId ||
      g.role !== "owner" ||
      g.memoryOwnerId !== identity.memoryOwnerId ||
      g.subject !== (identity.subject || identity.id) ||
      g.clientId !== identity.clientId ||
      !Array.isArray(g.scopes) ||
      JSON.stringify([...g.scopes].sort()) !==
        JSON.stringify([...identity.scopes].sort())
    )
      throw deny();
    return {
      binding: hash(identity.grantId),
      grantRef: identity.grantId,
      expiresAt: Date.parse(g.expiresAt),
      verify: {
        type: "verify",
        collection: grants.grantCollection,
        id: identity.grantId,
        updateTime: row.updateTime,
      },
    };
  }
  async function scrubLate(identity, expected) {
    // Cleanup is conditional: a revoked, replaced or otherwise changed slot
    // must not be overwritten. Access is independently fenced by deadlines
    // and current grant validation, even if this best-effort write fails.
    try {
      const { key, doc } = await load(identity);
      if (
        !doc ||
        doc.data.nonce !== expected.nonce ||
        doc.data.binding !== expected.binding ||
        doc.data.status !== expected.status
      )
        return;
      await write(key, doc, {
        ...doc.data,
        status: "revoked",
        revokedAt: now(),
        result: null,
        binding: null,
        grantRef: null,
      });
    } catch {
      /* No retry of uncertain write. */
    }
  }
  async function confirmWrite(identity, expected) {
    try {
      const currentGrant = await grant(identity);
      const { doc } = await load(identity);
      if (
        !doc ||
        doc.data.nonce !== expected.nonce ||
        doc.data.binding !== expected.binding ||
        doc.data.status !== expected.status ||
        !(deadline(doc.data) > now()) ||
        !(currentGrant.expiresAt > now()) ||
        currentGrant.binding !== expected.binding
      )
        throw reject();
      return doc.data;
    } catch {
      await scrubLate(identity, expected);
      throw reject("Тестът не е потвърден или вече е изтекъл.");
    }
  }
  async function browserView(identity) {
    const { doc } = await load(identity);
    const task = doc?.data;
    if (
      !task ||
      !["claimed", "completed"].includes(task.status) ||
      deadline(task) <= now()
    )
      return view(task);
    // Browser result read must also fail closed if the bound connector grant
    // has since expired, been revoked or cannot be proven active.
    const grants = createFirestoreMcpOAuthStore({
      env,
      documentStore: store(),
    });
    const row = task.grantRef ? await grants.getGrant(task.grantRef) : null;
    const g = row?.data;
    const latest = (await load(identity)).doc;
    if (!latest || latest.updateTime !== doc.updateTime) throw reject();
    if (
      !row?.updateTime ||
      !g ||
      g.revokedAt ||
      g.deleted ||
      g.role !== "owner" ||
      g.memoryOwnerId !== identity.memoryOwnerId ||
      g.grantId !== task.grantRef ||
      hash(g.grantId) !== task.binding ||
      !(Date.parse(g.expiresAt) > now()) ||
      !Array.isArray(g.scopes) ||
      !g.scopes.includes(MCP_READ_SCOPE) ||
      !g.scopes.includes(MCP_TASKS_WRITE_SCOPE)
    ) {
      return { ...view(task), status: "unavailable", result: undefined };
    }
    return view(task);
  }
  function exactArgs(args, keys) {
    if (
      !args ||
      typeof args !== "object" ||
      Object.keys(args).length !== keys.length ||
      keys.some((key) => !Object.hasOwn(args, key))
    )
      throw reject();
  }
  return Object.freeze({
    async status(identity) {
      return browserView(identity);
    },
    async open(identity, args) {
      exactArgs(args, ["expectedNonce", "consent"]);
      if (
        args.consent !== true ||
        (args.expectedNonce !== null && !validNonce(args.expectedNonce))
      )
        throw reject();
      const { key, doc } = await load(identity);
      if ((doc?.data.nonce ?? null) !== args.expectedNonce || active(doc?.data))
        throw reject("Вече има активен тест или състоянието се е променило.");
      const at = now();
      const data = {
        ...key,
        type: RELAY_TYPE,
        nonce: nonce(),
        status: "ready",
        createdAt: at,
        expiresAt: at + TTL_MS,
      };
      await write(key, doc, data);
      return view(data);
    },
    async revoke(identity, args) {
      exactArgs(args, ["nonce"]);
      const { key, doc } = await load(identity);
      if (!doc || !validNonce(args.nonce) || doc.data.nonce !== args.nonce)
        throw reject();
      if (doc.data.status === "revoked") return view(doc.data);
      const data = {
        ...doc.data,
        status: "revoked",
        revokedAt: now(),
        result: null,
        binding: null,
        grantRef: null,
      };
      await write(key, doc, data);
      return view(data);
    },
    async claim(identity, args) {
      exactArgs(args, []);
      const { key, doc } = await load(identity);
      const auth = await grant(identity);
      if (!active(doc?.data)) return { status: "unavailable" };
      if (doc.data.status === "claimed" && doc.data.binding !== auth.binding)
        throw reject();
      const data = {
        ...doc.data,
        status: "claimed",
        binding: auth.binding,
        grantRef: auth.grantRef,
        grantExpiresAt: Math.min(
          doc.data.grantExpiresAt ?? Infinity,
          auth.expiresAt,
        ),
        claimedAt: doc.data.claimedAt || now(),
      };
      // Even a replay is fenced against revoke/replacement and grant revocation.
      if (!active(doc.data) || !(auth.expiresAt > now())) throw reject();
      await write(key, doc, data, [auth.verify]);
      const verified = await confirmWrite(identity, data);
      return {
        type: RELAY_TYPE,
        status: "claimed",
        nonce: verified.nonce,
        expiresAt: new Date(deadline(verified)).toISOString(),
      };
    },
    async complete(identity, args) {
      exactArgs(args, ["nonce"]);
      const { key, doc } = await load(identity);
      const auth = await grant(identity);
      if (
        !doc ||
        !validNonce(args.nonce) ||
        doc.data.nonce !== args.nonce ||
        doc.data.binding !== auth.binding ||
        !(deadline(doc.data) > now()) ||
        !(auth.expiresAt > now()) ||
        !["claimed", "completed"].includes(doc.data.status)
      )
        throw reject();
      const data = {
        ...doc.data,
        status: "completed",
        grantExpiresAt: Math.min(
          doc.data.grantExpiresAt ?? Infinity,
          auth.expiresAt,
        ),
        completedAt: doc.data.completedAt || now(),
        result: "ack:" + args.nonce,
      };
      await write(key, doc, data, [auth.verify]);
      return view(await confirmWrite(identity, data));
    },
  });
}
