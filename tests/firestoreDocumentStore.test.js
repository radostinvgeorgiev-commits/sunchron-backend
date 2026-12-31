import assert from "node:assert/strict";
import test from "node:test";

import {
  createFirestoreDocumentStore,
  decodeFirestoreFields,
  encodeFirestoreFields,
} from "../src/services/firestoreDocumentStore.js";

const ENV = Object.freeze({
  GOOGLE_CLOUD_PROJECT: "handy-boulevard-479120-q9",
  FIRESTORE_DATABASE_ID: "(default)",
  FIRESTORE_REQUEST_TIMEOUT_MS: "1000",
});

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("Firestore field encoding round-trips the supported SYNCHRON values", () => {
  const value = {
    text: "памет",
    count: 7,
    ratio: 1.5,
    ready: true,
    empty: null,
    list: ["a", 2],
    nested: { ownerId: "owner-a" },
  };
  assert.deepEqual(decodeFirestoreFields(encodeFirestoreFields(value)), value);
});

test("Firestore queries use Cloud Run service identity and never a key file", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("metadata.google.internal")) {
      return jsonResponse({ access_token: "runtime-token", expires_in: 3600 });
    }
    return jsonResponse([
      {
        document: {
          name: `${ENV.GOOGLE_CLOUD_PROJECT}/databases/(default)/documents/memory/doc-1`,
          fields: encodeFirestoreFields({ ownerId: "owner-a", fact: "син" }),
        },
      },
    ]);
  };
  const store = createFirestoreDocumentStore({ env: ENV, fetchImpl });

  const documents = await store.queryEqual("memory", "ownerId", "owner-a", 5);

  assert.deepEqual(documents, [
    { id: "doc-1", data: { ownerId: "owner-a", fact: "син" } },
  ]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.headers["Metadata-Flavor"], "Google");
  assert.equal(calls[1].options.headers.Authorization, "Bearer runtime-token");
  assert.match(calls[1].url, /documents:runQuery$/u);
  const requestBody = JSON.parse(calls[1].options.body);
  assert.equal(requestBody.structuredQuery.from[0].collectionId, "memory");
  assert.equal(
    requestBody.structuredQuery.where.fieldFilter.value.stringValue,
    "owner-a",
  );
});

test("Firestore retries once with a fresh metadata token after HTTP 401", async () => {
  let metadataCalls = 0;
  let apiCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes("metadata.google.internal")) {
      metadataCalls += 1;
      return jsonResponse({
        access_token: `runtime-token-${metadataCalls}`,
        expires_in: 3600,
      });
    }
    apiCalls += 1;
    return apiCalls === 1 ? jsonResponse({}, 401) : jsonResponse([]);
  };
  const store = createFirestoreDocumentStore({ env: ENV, fetchImpl });

  assert.deepEqual(
    await store.queryEqual("memory", "ownerId", "owner-a", 1),
    [],
  );
  assert.equal(metadataCalls, 2);
  assert.equal(apiCalls, 2);
});

test("Firestore builds bounded owner and session queries with explicit order", async () => {
  let queryBody;
  const fetchImpl = async (url, options = {}) => {
    if (String(url).includes("metadata.google.internal")) {
      return jsonResponse({ access_token: "runtime-token", expires_in: 3600 });
    }
    queryBody = JSON.parse(options.body);
    return jsonResponse([]);
  };
  const store = createFirestoreDocumentStore({ env: ENV, fetchImpl });

  await store.query("conversations", {
    filters: [
      { field: "ownerId", value: "owner-a" },
      { field: "sessionId", value: "session-a" },
    ],
    orderBy: { field: "createdAt", direction: "DESCENDING" },
    limit: 20,
  });

  const query = queryBody.structuredQuery;
  assert.equal(query.where.compositeFilter.op, "AND");
  assert.equal(query.where.compositeFilter.filters.length, 2);
  assert.deepEqual(query.orderBy, [
    { field: { fieldPath: "createdAt" }, direction: "DESCENDING" },
  ]);
  assert.equal(query.limit, 20);
});

test("Firestore serializes array lookup and document-id pagination for topic memory", async () => {
  let queryBody;
  const fetchImpl = async (url, options = {}) => {
    if (String(url).includes("metadata.google.internal")) {
      return jsonResponse({ access_token: "runtime-token", expires_in: 3600 });
    }
    queryBody = JSON.parse(options.body);
    return jsonResponse([]);
  };
  const store = createFirestoreDocumentStore({ env: ENV, fetchImpl });

  await store.query("memory", {
    filters: [
      {
        field: "avatarAutoKeys",
        op: "ARRAY_CONTAINS_ANY",
        value: ["key-a", "key-b"],
      },
    ],
    orderBy: { field: "__name__", direction: "ASCENDING" },
    startAfterId: "topic-memory-025",
    limit: 25,
  });

  const query = queryBody.structuredQuery;
  assert.equal(query.where.fieldFilter.op, "ARRAY_CONTAINS_ANY");
  assert.deepEqual(
    query.where.fieldFilter.value.arrayValue.values,
    [{ stringValue: "key-a" }, { stringValue: "key-b" }],
  );
  assert.deepEqual(query.orderBy, [
    { field: { fieldPath: "__name__" }, direction: "ASCENDING" },
  ]);
  assert.equal(query.startAt.before, false);
  assert.match(
    query.startAt.values[0].referenceValue,
    /\/memory\/topic-memory-025$/u,
  );
  assert.equal(query.limit, 25);
  await assert.rejects(
    store.query("memory", {
      filters: [{ field: "avatarAutoOwnerId", value: "owner-a" }],
      orderBy: { field: "__name__", direction: "DESCENDING" },
      startAfterId: "topic-memory-025",
    }),
    { code: "FIRESTORE_INVALID_QUERY" },
  );
});

test("Firestore commit is bounded and supports atomic set plus delete", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("metadata.google.internal")) {
      return jsonResponse({ access_token: "runtime-token", expires_in: 3600 });
    }
    return jsonResponse({ writeResults: [{}, {}] });
  };
  const store = createFirestoreDocumentStore({ env: ENV, fetchImpl });

  await store.commitOperations([
    {
      type: "set",
      collection: "memory",
      id: "stable-id",
      data: { ownerId: "owner-a", fact: "зелено" },
    },
    { type: "delete", collection: "memory", id: "legacy-id" },
  ]);

  const commitCall = calls.find(({ url }) => url.endsWith("documents:commit"));
  const body = JSON.parse(commitCall.options.body);
  assert.equal(body.writes.length, 2);
  assert.match(body.writes[0].update.name, /\/memory\/stable-id$/u);
  assert.match(body.writes[1].delete, /\/memory\/legacy-id$/u);
});

test("Firestore keeps document resource names raw and URL-encodes provider-prefixed ids only for GET", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("metadata.google.internal")) {
      return jsonResponse({ access_token: "runtime-token", expires_in: 3600 });
    }
    if (String(url).endsWith("documents:commit")) {
      return jsonResponse({ writeResults: [{}] });
    }
    return jsonResponse({
      name: `${ENV.GOOGLE_CLOUD_PROJECT}/databases/(default)/documents/access/identity-platform:user-a`,
      fields: encodeFirestoreFields({ status: "approved" }),
    });
  };
  const store = createFirestoreDocumentStore({ env: ENV, fetchImpl });

  await store.set("access", "identity-platform:user-a", {
    status: "approved",
  });
  const document = await store.get("access", "identity-platform:user-a");

  const commitCall = calls.find(({ url }) => url.endsWith("documents:commit"));
  const commitBody = JSON.parse(commitCall.options.body);
  assert.match(
    commitBody.writes[0].update.name,
    /\/access\/identity-platform:user-a$/u,
  );
  const getCall = calls.find(({ url }) =>
    url.endsWith("/access/identity-platform%3Auser-a"),
  );
  assert.ok(getCall);
  assert.deepEqual(document, {
    id: "identity-platform:user-a",
    data: { status: "approved" },
  });
});

test("Firestore exposes opt-in version metadata and applies range plus updateTime preconditions", async () => {
  const calls = [];
  const updateTime = "2026-08-10T10:11:12.123456Z";
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("metadata.google.internal")) {
      return jsonResponse({ access_token: "runtime-token", expires_in: 3600 });
    }
    if (String(url).endsWith("documents:runQuery")) {
      return jsonResponse([
        {
          document: {
            name: `${ENV.GOOGLE_CLOUD_PROJECT}/databases/(default)/documents/replay/one`,
            fields: encodeFirestoreFields({ expiresAtEpoch: 100 }),
            createTime: "2026-08-10T10:00:00Z",
            updateTime,
          },
        },
      ]);
    }
    return jsonResponse({ writeResults: [{}] });
  };
  const store = createFirestoreDocumentStore({ env: ENV, fetchImpl });

  const [document] = await store.query("replay", {
    filters: [
      { field: "expiresAtEpoch", op: "LESS_THAN_OR_EQUAL", value: 100 },
    ],
    includeMetadata: true,
    limit: 1,
  });
  assert.equal(document.updateTime, updateTime);

  await store.set("replay", "one", { expiresAtEpoch: 200 }, { updateTime });
  const queryCall = calls.find(({ url }) => url.endsWith("documents:runQuery"));
  const queryBody = JSON.parse(queryCall.options.body);
  assert.equal(
    queryBody.structuredQuery.where.fieldFilter.op,
    "LESS_THAN_OR_EQUAL",
  );
  const commitCall = calls.find(({ url }) => url.endsWith("documents:commit"));
  const commitBody = JSON.parse(commitCall.options.body);
  assert.equal(commitBody.writes[0].currentDocument.updateTime, updateTime);
});

test("Firestore surfaces embedded runQuery failures for higher-level fallbacks", async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes("metadata.google.internal")) {
      return jsonResponse({ access_token: "runtime-token", expires_in: 3600 });
    }
    return jsonResponse([
      {
        error: {
          code: 400,
          status: "FAILED_PRECONDITION",
          message: "private index detail",
        },
      },
    ]);
  };
  const store = createFirestoreDocumentStore({ env: ENV, fetchImpl });

  await assert.rejects(
    () =>
      store.queryEqual("audit", "firestorePartition", "synchron-audit", 5, {
        orderBy: { field: "timestamp", direction: "DESCENDING" },
      }),
    (error) => {
      assert.equal(error.code, "FIRESTORE_UNAVAILABLE");
      assert.equal(error.upstreamErrorStatus, "FAILED_PRECONDITION");
      assert.doesNotMatch(error.message, /private index detail/u);
      return true;
    },
  );
});

test("a refused runQuery answers 400 with a list, and its status still reaches the fallbacks", async () => {
  // What Firestore really sends for a query whose composite index is missing.
  const fetchImpl = async (url) => {
    if (String(url).includes("metadata.google.internal")) {
      return jsonResponse({ access_token: "runtime-token", expires_in: 3600 });
    }
    return jsonResponse(
      [{ error: { code: 400, status: "FAILED_PRECONDITION", message: "private index detail" } }],
      400,
    );
  };
  const store = createFirestoreDocumentStore({ env: ENV, fetchImpl });

  await assert.rejects(
    () =>
      store.queryEqual("sessions", "firestoreProvider", "google", 1000, {
        orderBy: { field: "updatedAt", direction: "DESCENDING" },
      }),
    (error) => {
      assert.equal(error.code, "FIRESTORE_UNAVAILABLE");
      assert.equal(error.upstreamStatus, 400);
      assert.equal(error.upstreamErrorStatus, "FAILED_PRECONDITION");
      assert.doesNotMatch(error.message, /private index detail/u);
      return true;
    },
  );
});

test("Firestore normalizes only the upstream status code without exposing its message", async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes("metadata.google.internal")) {
      return jsonResponse({ access_token: "runtime-token", expires_in: 3600 });
    }
    return jsonResponse(
      {
        error: {
          status: "FAILED_PRECONDITION",
          message: "private document detail",
        },
      },
      400,
    );
  };
  const store = createFirestoreDocumentStore({ env: ENV, fetchImpl });

  await assert.rejects(
    () => store.set("memory", "one", { value: true }),
    (error) => {
      assert.equal(error.upstreamErrorStatus, "FAILED_PRECONDITION");
      assert.doesNotMatch(error.message, /private document detail/u);
      return true;
    },
  );
});

test("Firestore failures do not expose upstream bodies or credentials", async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes("metadata.google.internal")) {
      return jsonResponse({ access_token: "do-not-log-me", expires_in: 3600 });
    }
    return jsonResponse({ error: "private upstream detail" }, 503);
  };
  const store = createFirestoreDocumentStore({ env: ENV, fetchImpl });

  await assert.rejects(
    () => store.get("memory", "doc-1"),
    (error) => {
      assert.equal(error.code, "FIRESTORE_UNAVAILABLE");
      assert.doesNotMatch(
        error.message,
        /private upstream detail|do-not-log-me/u,
      );
      return true;
    },
  );
});

test("Firestore ownership projection requests only ownerId, never conversation text", async () => {
  const fetchImpl=async(url,options={})=>{
    if(String(url).includes('metadata.google.internal'))return jsonResponse({access_token:'runtime-token',expires_in:3600});
    const requestBody=JSON.parse(options.body);
    assert.deepEqual(requestBody.structuredQuery.select,{fields:[{fieldPath:'ownerId'}]});
    return jsonResponse([{document:{name:'projects/test/databases/(default)/documents/chat/id',fields:encodeFirestoreFields({ownerId:'owner'})}}]);
  };
  const store=createFirestoreDocumentStore({env:ENV,fetchImpl});
  assert.deepEqual(await store.queryEqual('chat','sessionId','session',1,{selectFields:['ownerId']}),[{id:'id',data:{ownerId:'owner'}}]);
});

test('verify-only dependency participates in documented read-write REST transaction and is never written',async()=>{
  const calls=[];
  const name=`projects/${ENV.GOOGLE_CLOUD_PROJECT}/databases/(default)/documents/oauth/grant`;
  const version='2026-12-27T13:00:00.000000Z';
  const fetchImpl=async(url,options={})=>{
    if(String(url).includes('metadata.google.internal'))return jsonResponse({access_token:'runtime-token',expires_in:3600});
    const body=JSON.parse(options.body);calls.push({url:String(url),body});
    if(String(url).endsWith(':beginTransaction')){assert.deepEqual(body,{options:{readWrite:{}}});return jsonResponse({transaction:'TX'});}
    if(String(url).endsWith(':batchGet')){assert.equal(body.transaction,'TX');assert.deepEqual(body.documents,[name]);return jsonResponse([{found:{name,updateTime:version}}]);}
    if(String(url).endsWith(':commit')){assert.equal(body.transaction,'TX');assert.equal(body.writes.length,1);assert.match(body.writes[0].update.name,/\/tasks\/task$/);assert.equal(JSON.stringify(body.writes).includes(name),false);return jsonResponse({writeResults:[{}]});}
    assert.fail('Unexpected REST call');
  };
  const store=createFirestoreDocumentStore({env:ENV,fetchImpl});
  await store.commitOperations([{type:'set',collection:'tasks',id:'task',data:{result:'marker'}},{type:'verify',collection:'oauth',id:'grant',updateTime:version}]);
  assert.deepEqual(calls.map(x=>x.url.split(':').at(-1)),['beginTransaction','batchGet','commit']);
});

test('transaction version mismatch rolls back without committing any task write; transaction abort surfaces',async()=>{
  for(const mode of ['version-changed','aborted']){
    const calls=[];const name=`projects/${ENV.GOOGLE_CLOUD_PROJECT}/databases/(default)/documents/oauth/grant`,version='2026-12-27T13:00:00.000000Z';
    const fetchImpl=async(url,options={})=>{
      if(String(url).includes('metadata.google.internal'))return jsonResponse({access_token:'runtime-token',expires_in:3600});
      const method=String(url).split(':').at(-1);calls.push(method);
      if(method==='beginTransaction')return jsonResponse({transaction:'TX'});
      if(method==='batchGet')return jsonResponse([{found:{name,updateTime:mode==='version-changed'?'2026-12-27T13:00:01.000000Z':version}}]);
      if(method==='commit')return jsonResponse({error:{status:'ABORTED'}},409);
      if(method==='rollback')return jsonResponse({});
      assert.fail('Unexpected REST call');
    };
    const store=createFirestoreDocumentStore({env:ENV,fetchImpl});
    await assert.rejects(store.commitOperations([{type:'set',collection:'tasks',id:'task',data:{result:'marker'}},{type:'verify',collection:'oauth',id:'grant',updateTime:version}]),e=>['FAILED_PRECONDITION','ABORTED'].includes(e.upstreamErrorStatus));
    assert.deepEqual(calls,mode==='version-changed'?['beginTransaction','batchGet','rollback']:['beginTransaction','batchGet','commit','rollback']);
  }
});

test("real REST adapter uses create-only preconditions for atomic initial OAuth consent and main grant", async () => {
  const {createFirestoreOAuthSessionStore} = await import("../src/services/firestoreOAuthSessionStore.js");
  const docs = new Map();
  const commits = [];
  const fetchImpl = async (url, options = {}) => {
    if (String(url).includes("metadata.google.internal"))
      return jsonResponse({access_token:"runtime-test-token",expires_in:3600});
    assert.match(String(url), /documents:commit$/u);
    const body = JSON.parse(options.body);
    commits.push(body);
    // REST server evaluates every precondition before applying any write.
    for (const write of body.writes) {
      assert.deepEqual(write.currentDocument,{exists:false});
      if (docs.has(write.update.name))
        return jsonResponse({error:{status:"ALREADY_EXISTS",message:"test conflict"}},409);
    }
    for (const write of body.writes) docs.set(write.update.name,write.update.fields);
    return jsonResponse({writeResults:body.writes.map(()=>({updateTime:"2026-12-27T18:00:00Z"}))});
  };
  const docStore = createFirestoreDocumentStore({
    env:{...ENV,PERSISTENCE_BACKEND:"firestore"},fetchImpl,
  });
  const store = createFirestoreOAuthSessionStore({provider:"google",documentStore:docStore});
  const accountKey = "a".repeat(32);
  const subjectKey = "b".repeat(64);
  const [first,second] = await Promise.allSettled([
    store.createConsentSession("first-session",{version:1,data:"synthetic"},{accountKey,entries:{[subjectKey]:"first-session"}}),
    store.createConsentSession("second-session",{version:1,data:"synthetic"},{accountKey,entries:{[subjectKey]:"second-session"}}),
  ]);
  assert.equal(first.status,"fulfilled");
  assert.equal(second.status,"rejected");
  assert.equal(commits.length,2);
  assert.equal(docs.size,2);
  assert.ok([...docs.keys()].some((name)=>name.endsWith("/first-session")));
  assert.ok(![...docs.keys()].some((name)=>name.endsWith("/second-session")));
  const fence = [...docs.entries()].find(([name])=>name.endsWith("/consent."+accountKey));
  assert.equal(decodeFirestoreFields(fence[1]).entries[subjectKey],"first-session");
});

test("OAuth unlink actual REST write cannot resurrect concurrently deleted main or delete linked grant", async () => {
  const {createFirestoreOAuthSessionStore} = await import("../src/services/firestoreOAuthSessionStore.js");
  const calls=[];
  const fetchImpl = async (url,options={})=>{
    if(String(url).includes("metadata.google.internal"))return jsonResponse({access_token:"runtime-test-token",expires_in:3600});
    assert.match(String(url),/documents:commit$/u);
    const body=JSON.parse(options.body); calls.push(body);
    assert.equal(body.writes.length,2);
    assert.deepEqual(body.writes[0].currentDocument,{updateTime:"2026-12-27T18:00:00Z"});
    assert.deepEqual(body.writes[1].currentDocument,{updateTime:"2026-12-27T18:00:01Z"});
    assert.match(body.writes[0].update.name,/\/main$/u);
    assert.match(body.writes[1].delete,/\/linked$/u);
    // Main no longer exists at commit: neither write applies.
    return jsonResponse({error:{status:"FAILED_PRECONDITION",message:"test deleted"}},409);
  };
  const docStore=createFirestoreDocumentStore({env:{...ENV,PERSISTENCE_BACKEND:"firestore"},fetchImpl});
  const store=createFirestoreOAuthSessionStore({provider:"google",documentStore:docStore});
  await assert.rejects(store.unlinkVersions("main",{version:1,data:"synthetic"},"2026-12-27T18:00:00Z","linked","2026-12-27T18:00:01Z"));
  assert.equal(calls.length,1);
});

test("real REST consent tombstone update is compare-and-swap protected", async () => {
  const {createFirestoreOAuthSessionStore} = await import("../src/services/firestoreOAuthSessionStore.js");
  let calls=0;
  const fetchImpl=async(url,options={})=>{
    if(String(url).includes("metadata.google.internal"))return jsonResponse({access_token:"runtime-test-token",expires_in:3600});
    assert.match(String(url),/documents:commit$/u);
    calls++;
    const [write]=JSON.parse(options.body).writes;
    assert.deepEqual(write.currentDocument,{updateTime:"2026-12-27T18:00:00Z"});
    assert.match(write.update.name,/\/consent\.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa$/u);
    assert.deepEqual(decodeFirestoreFields(write.update.fields).entries,{["b".repeat(64)]:"revoked-consent-fence"});
    return jsonResponse({error:{status:"FAILED_PRECONDITION",message:"test concurrent grant"}},409);
  };
  const docStore=createFirestoreDocumentStore({env:{...ENV,PERSISTENCE_BACKEND:"firestore"},fetchImpl});
  const store=createFirestoreOAuthSessionStore({provider:"google",documentStore:docStore});
  await assert.rejects(store.updateConsentState("a".repeat(32),{["b".repeat(64)]:"revoked-consent-fence"},"2026-12-27T18:00:00Z"));
  assert.equal(calls,1);
});

test("absence check requires explicit missing in the transaction", async () => {
  for (const mode of ["missing", "found", "omitted"]) {
    const calls = [];
    const fetchImpl = async (url, options) => {
      if (String(url).includes("metadata.google.internal")) return jsonResponse({ access_token: "runtime-token", expires_in: 3600 });
      const method = String(url).split(":").at(-1);
      calls.push(method);
      if (method === "beginTransaction") return jsonResponse({ transaction: "TX" });
      if (method === "batchGet") {
        const { documents: [name], transaction } = JSON.parse(options.body);
        assert.equal(transaction, "TX");
        if (mode === "missing") return jsonResponse([{ missing: name }]);
        return jsonResponse(mode === "found" ? [{ found: { name, updateTime: "version" } }] : []);
      }
      return jsonResponse({});
    };
    const store = createFirestoreDocumentStore({ env: ENV, fetchImpl });
    const result = store.commitOperations([
      { type: "verify", collection: "runs", id: "peer", createOnly: true },
      { type: "set", collection: "runs", id: "own", data: { active: true } },
    ]);
    if (mode === "missing") await result;
    else await assert.rejects(result, { upstreamErrorStatus: "FAILED_PRECONDITION" });
    assert.equal(calls.at(-1), mode === "missing" ? "commit" : "rollback");
  }
});
