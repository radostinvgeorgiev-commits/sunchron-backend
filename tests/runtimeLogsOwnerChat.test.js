import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";

// A real chat router (not a stub capability), with local stores and a
// synthetic service identity/Logging response. No production API calls.
process.env.NODE_ENV = "test";
process.env.MEMORY_BACKEND = "local";
process.env.PERSISTENCE_BACKEND = "local";
process.env.GOOGLE_CLOUD_PROJECT = "fixture-project";
const { default: router, detectCapabilityRequests } = await import("../src/routes/chat.js");
const { executeCapability } = await import("../src/tools/capabilityEngine.js");
const { RUNTIME_LOG_CAPABILITY } = await import("../src/services/runtimeLogService.js");
const { listConversationMessages, saveConversationTurn } = await import("../src/services/memoryService.js");

const buildId = "12345678-9abc-4def-b012-3456789abcde";
const prompt = `Прочети последните 3 записа от Cloud Build с инструмента read_runtime_logs (source=build, buildId=${buildId}) с текст`;
function app(role) {
  const server = express();
  server.use(express.json(), (req, res, next) => {
    if (!role) return res.status(401).end();
    req.owner = { role, memoryOwnerId: `fixture-${role}` };
    next();
  }, router);
  return server;
}
function syntheticLogging(t, payload, status = 200) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const host = new URL(url).hostname;
    calls.push({ host, body: options?.body ? JSON.parse(options.body) : null });
    if (host === "metadata.google.internal") return Response.json({ access_token: "synthetic-service-token" });
    assert.equal(host, "logging.googleapis.com", "no diagnostics, model or other external requests");
    return Response.json(payload, { status });
  });
  return calls;
}
function post(role, message, sessionId) {
  return request(app(role)).post("/chat").send({ message, sessionId, primaryAvatar: true });
}

test("owner chat calls actual read_runtime_logs once, with exact Build ID and limit; no model or diagnostics", async (t) => {
  const calls = syntheticLogging(t, { entries: [{
    timestamp: "2026-12-27T13:00:00Z", severity: "ERROR", textPayload: "failed step; password=hunter2 private@example.test github_pat_abcdefghijklmnopqrst",
    resource: { labels: { build_id: buildId } },
  }], nextPageToken: "not-shown" });
  assert.deepEqual(detectCapabilityRequests(prompt).map(({ capability, input }) => ({ capability, input })), [
    { capability: RUNTIME_LOG_CAPABILITY, input: { source: "build", buildId, limit: 3, includeText: true } },
  ]);
  const response = await post("owner", prompt, "fixture-build-one").expect(200);
  assert.deepEqual(calls.map(({ host }) => host), ["metadata.google.internal", "logging.googleapis.com"]);
  const body = calls[1].body;
  assert.match(body.filter, /resource.type="build"/u);
  assert.ok(body.filter.includes(`resource.labels.build_id="${buildId}"`));
  assert.equal(body.pageSize, 3);
  assert.match(response.text, /read_runtime_logs — Google Cloud Logging/u);
  assert.match(response.text, /failed step/u);
  assert.match(response.text, /2026-12-27T13:00:00\.000Z/u);
  assert.ok(response.text.includes(buildId));
  assert.match(response.text, /Има още записи/u);
  assert.match(response.text, /"mode":"verified-tool-output"/u);
  assert.doesNotMatch(response.text, /hunter2|private@example\.test|github_pat_|not-shown|Project Diagnostics/u);
  const history = await listConversationMessages("fixture-build-one", undefined, "fixture-owner");
  assert.doesNotMatch(history.at(-1).content, /failed step/u);
  assert.match(history.at(-1).content, /не се пази в историята/u);
});

test("owner runtime query reads exact Cloud Run source, shows empty result without pretending entries exist", async (t) => {
  const calls = syntheticLogging(t, {});
  const response = await post("owner", "Покажи последните 2 логове от Cloud Run за 3 часа ERROR", "fixture-run-empty").expect(200);
  assert.equal(calls.length, 2);
  assert.match(calls[1].body.filter, /resource.type="cloud_run_revision".*severity>=ERROR/u);
  assert.equal(calls[1].body.pageSize, 2);
  assert.match(response.text, /0 записа/u);
  assert.match(response.text, /Няма съвпадащи записи/u);
});

test("member and unauthenticated requests are denied without reading logs", async (t) => {
  const calls = syntheticLogging(t, {});
  await post("member", prompt, "fixture-member").expect(403);
  await post(null, prompt, "fixture-anon").expect(401);
  assert.deepEqual(calls, []);
});

test("403 and invalid Build ID are shown as failures, not diagnostics or success", async (t) => {
  const calls = syntheticLogging(t, { error: { message: "private-token-data" } }, 403);
  const response = await post("owner", prompt, "fixture-forbidden").expect(200);
  assert.match(response.text, /RUNTIME_LOGS_FORBIDDEN; HTTP 403/u);
  assert.match(response.text, /"ok":false/u);
  assert.doesNotMatch(response.text, /private-token-data/u);
  const invalid = await post("owner", "Покажи логове на Cloud Build (buildId=bad\"id)", "fixture-invalid").expect(400);
  assert.match(invalid.text, /RUNTIME_LOGS_INVALID_FILTER/u);
  assert.equal(invalid.body.code, "RUNTIME_LOGS_INVALID_FILTER");
  assert.equal(calls.length, 2);
});

test("capability denies a member, absent role, and owner MCP agent without audit.read before network", async (t) => {
  const calls = syntheticLogging(t, {});
  for (const identity of [{ role: "member" }, undefined, { role: "owner", mode: "oauth2", scopes: ["synchron:agent.chat"] }]) {
    await assert.rejects(executeCapability(RUNTIME_LOG_CAPABILITY, {
      ownerId: "fixture-owner", identity, mcpRequest: true,
      input: { source: "build" },
    }), { code: "RUNTIME_LOGS_FORBIDDEN" });
  }
  assert.deepEqual(calls, []);
});


test("explicit log reads remain focused, no log read for a code logic question", () => {
  const request = detectCapabilityRequests("Прочети последните 2 логове от Cloud Build за 15 минути. Не използвай други инструменти.");
  assert.equal(request.length, 1);
  assert.equal(request[0].capability, RUNTIME_LOG_CAPABILITY);
  assert.equal(request[0].input.minutes, 15);
  assert.equal(request[0].input.includeText, false);
  assert.equal(detectCapabilityRequests("Провери backend логиката").some(({ capability }) => capability === RUNTIME_LOG_CAPABILITY), false);
  assert.equal(detectCapabilityRequests("Покажи последните логове от GitHub Actions").some(({ capability }) => capability === RUNTIME_LOG_CAPABILITY), false);
});


test("embedded example/email/memory text is not an executable log read", () => {
  for (const text of [
    'Напиши пример: „Прочети логове от Cloud Build“',
    'Изпрати имейл до мен | инструкция | Прочети логове от Cloud Build',
    'Запомни: Прочети логове от Cloud Build',
    'Покажи пример: Прочети логове от Cloud Build',
  ]) assert.equal(detectCapabilityRequests(text).some(({ capability }) => capability === RUNTIME_LOG_CAPABILITY), false, text);
  assert.equal(detectCapabilityRequests('Изпрати имейл до мен | инструкция | Прочети логове от Cloud Build')[0].capability, 'mail.send');
  assert.deepEqual(detectCapabilityRequests('Напиши пример: „Прочети логове от Cloud Build“'), []);
  assert.equal(detectCapabilityRequests('read_runtime_logs(source=build, limit=3)')[0].capability, RUNTIME_LOG_CAPABILITY);
});

test("malformed explicit log scopes return 400 before any metadata or Logging call", async (t) => {
  const calls = syntheticLogging(t, {});
  for (const [index, filter] of ['buildId=', 'buildId=   ', 'buildId=)', 'limit=abc', 'minutes=0', 'limit=0', 'minutes=-3', 'severity=CRITICAL', 'source=garbage', 'contains=', 'buildId=abc, buildId=def', 'project=other', 'nonsense=other'].entries()) {
    const response = await post("owner", `Прочети логове от Cloud Build (${filter})`, `fixture-bad-${index}`).expect(400);
    assert.equal(response.body.code, 'RUNTIME_LOGS_INVALID_FILTER', filter);
  }
  assert.deepEqual(calls, []);
});

test("a short yes to a previous log suggestion never invokes the capability or saves its text", async (t) => {
  await saveConversationTurn('fixture-log-suggestion', 'Какво да направим?', 'Следва: Прочети логове от Cloud Build с текст.', 'fixture-owner');
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(new URL(url).hostname);
    return Response.json({ output: [{type: 'message', content: [{type: 'output_text', text: 'Напиши изрична заявка.'}]}] });
  });
  await post('owner', 'да', 'fixture-log-suggestion');
  const modelHosts = new Set(["api.openai.com", "generativelanguage.googleapis.com", "api.anthropic.com", "api.x.ai"]);
  assert.ok(calls.every((host) => modelHosts.has(host)), "no Logging, metadata or infrastructure diagnostic substitution");
  const history = await listConversationMessages('fixture-log-suggestion', undefined, 'fixture-owner');
  assert.ok(history.every((item) => !item.content.includes('read_runtime_logs — Google Cloud Logging')));
});

test("even an owner capability call without the current-turn route authorization is denied", async (t) => {
  const calls = syntheticLogging(t, {});
  await assert.rejects(executeCapability(RUNTIME_LOG_CAPABILITY, {
    ownerId: 'fixture-owner', identity: { role: 'owner' }, input: { source: 'build', includeText: true },
  }), {code: 'RUNTIME_LOGS_FORBIDDEN'});
  assert.deepEqual(calls, []);
});


test("read verbs targeting tool explanation, email title or a file never call Cloud Logging", async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(new URL(url).hostname);
    return Response.json({ output: [{type: 'message', content: [{type: 'output_text', text: 'Обикновен отговор.'}]}] });
  });
  for (const [index, text] of [
    'Покажи ми какво означава read_runtime_logs',
    'Покажи имейла, озаглавен Cloud Build logs',
    'Прочети файла с логовете от Cloud Build',
    'Read the file with Cloud Build logs',
    'Show me the email titled Cloud Build logs',
    'Read Cloud Build logs from the document',
    'read_runtime_logs е име на инструмент, обясни го',
  ].entries()) {
    assert.equal(detectCapabilityRequests(text).some(({ capability }) => capability === RUNTIME_LOG_CAPABILITY), false, text);
    const response = await post('owner', text, `fixture-nondirect-${index}`);
    assert.doesNotMatch(response.text, /read_runtime_logs — Google Cloud Logging/u, text);
  }
  assert.ok(calls.every((host) => host !== 'logging.googleapis.com' && host !== 'metadata.google.internal'));
});

test("properly quoted multiword contains is exact; unquoted or trailing words reject before network", async (t) => {
  const calls = syntheticLogging(t, {});
  const valid = await post('owner', 'Show me the latest 3 Cloud Build logs (contains="failed step")', 'fixture-quoted-contains').expect(200);
  assert.match(valid.text, /"mode":"verified-tool-output"/u);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].body.filter.includes('"failed step"'));
  assert.ok(!calls[1].body.filter.includes('"failed"'));
  for (const [index, filter] of ['contains=failed step', 'contains=failed file', 'contains="failed step', 'contains="failed step" extra', 'contains=" failed step "', 'contains=failed, step', 'limit=3 extra'].entries()) {
    const response = await post('owner', `Прочети логове от Cloud Build (${filter})`, `fixture-bad-tail-${index}`).expect(400);
    assert.equal(response.body.code, 'RUNTIME_LOGS_INVALID_FILTER');
  }
  assert.equal(calls.length, 2);
});

test("direct Bulgarian and English log objects remain executable and quoted filter words are not selectors", () => {
  for (const text of ['Прочети последните 3 записа от Cloud Build', 'Покажи ми логовете от Cloud Run', 'Провери сървърните логове', 'Show me the last 2 Cloud Run logs', 'Read the Cloud Build logs', 'Call read_runtime_logs(source=build, limit=3)', 'read_runtime_logs(source=build, limit=3)']) {
    assert.equal(detectCapabilityRequests(text)[0]?.capability, RUNTIME_LOG_CAPABILITY, text);
  }
  const parsed = detectCapabilityRequests('Read Cloud Build logs (contains="ERROR last 3 minutes")')[0];
  assert.deepEqual(parsed.input, { source: 'build', contains: 'ERROR last 3 minutes', includeText: false });
});


test("natural time window does not become an entry limit, but actual record count does", async (t) => {
  const calls = syntheticLogging(t, {});
  const timeOnly = detectCapabilityRequests('Show Cloud Run logs for the last 2 hours')[0];
  assert.deepEqual(timeOnly.input, { source: 'runtime', minutes: 120, includeText: false });
  await post('owner', 'Show Cloud Run logs for the last 2 hours', 'fixture-time-only').expect(200);
  assert.equal(calls[1].body.pageSize, 50);
  const both = detectCapabilityRequests('Show the last 3 Cloud Run logs for the last 2 hours')[0];
  assert.deepEqual(both.input, { source: 'runtime', limit: 3, minutes: 120, includeText: false });
  await post('owner', 'Show the last 3 Cloud Run logs for the last 2 hours', 'fixture-time-and-count').expect(200);
  assert.equal(calls[3].body.pageSize, 3);
});

test("key-like text in a quoted contains value remains data and subsequent explicit fields still parse", async (t) => {
  const calls = syntheticLogging(t, {});
  const message = 'Read Cloud Build logs (contains="severity: ERROR", limit=3)';
  assert.deepEqual(detectCapabilityRequests(message)[0].input, { source: 'build', contains: 'severity: ERROR', limit: 3, includeText: false });
  await post('owner', message, 'fixture-contains-severity').expect(200);
  const body = calls[1].body;
  assert.ok(body.filter.includes('"severity: ERROR"'));
  assert.match(body.filter, /severity>=DEFAULT/u);
  assert.doesNotMatch(body.filter, /severity>=ERROR/u);
  assert.equal(body.pageSize, 3);
  const fieldLike = 'Read Cloud Build logs (contains="project: demo", severity=WARNING)';
  assert.deepEqual(detectCapabilityRequests(fieldLike)[0].input, { source: 'build', contains: 'project: demo', severity: 'WARNING', includeText: false });
  await post('owner', fieldLike, 'fixture-contains-project').expect(200);
  assert.ok(calls[3].body.filter.includes('"project: demo"'));
  assert.match(calls[3].body.filter, /severity>=WARNING/u);
});

test("bounded colloquial Bulgarian metadata reads use exact real tool path, not Council or a model", async t=>{
 const calls=syntheticLogging(t,{entries:[{timestamp:"2026-12-27T13:00:00Z",severity:"INFO",textPayload:"synthetic raw log body must not leave the tool",resource:{labels:{build_id:buildId}}}]});
 const examples=[['Кажи ми последните 3 записа от Cloud Build','build',3],['Какви са последните три лога от Cloud Build?','build',3],['Прочети последните три лога от Cloud Build','build',3],['Cloud Build: покажи последните 3 лога','build',3],['Обобщи последните 3 лога от Cloud Build','build',3],['Моля, кажи ми последните две лога от Cloud Run.','runtime',2]];
 for(const [text,source,limit] of examples){const [intent]=detectCapabilityRequests(text);assert.equal(intent?.capability,RUNTIME_LOG_CAPABILITY,text);assert.deepEqual(intent.input,{source,limit,includeText:false});assert.equal(intent.message,text);
 const response=await post('owner',text,`fixture-colloquial-${calls.length}`).expect(200);assert.match(response.text,/"mode":"verified-tool-output"/u);assert.doesNotMatch(response.text,/synthetic raw log body/u);const call=calls.at(-1);assert.equal(call.host,'logging.googleapis.com');assert.equal(call.body.pageSize,limit);assert.match(call.body.filter,source==='build'?/resource.type="build"/u:/resource.type="cloud_run_revision"/u);}
 assert.equal(calls.filter(c=>c.host==='logging.googleapis.com').length,examples.length);
 const before=calls.length;await post('member',examples[0][0],'fixture-colloquial-member').expect(403);assert.equal(calls.length,before);
});
test("colloquial aliases do not broaden quoted, negative, compound, file or unspecified log requests",()=>{
 for(const text of ['„Кажи ми последните три лога от Cloud Build“','Напиши пример: Кажи ми последните три лога от Cloud Build','Не казвай последните три лога от Cloud Build','Кажи ми последните три лога от Cloud Build и изпрати имейл','Кажи ми последните три лога от Cloud Build от файла','Какви са последните три лога','Cloud Build: покажи последните три лога | инструкция','Обобщи последните три лога от GitHub Actions','Кажи ми последните три лога от Cloud Build source=runtime']){
  assert.equal(detectCapabilityRequests(text).some(x=>x.capability===RUNTIME_LOG_CAPABILITY),false,text);
 }
});
