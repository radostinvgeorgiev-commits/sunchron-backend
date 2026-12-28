import test from "node:test";
import assert from "node:assert/strict";
import { createMcpCapabilityHandler } from "../src/services/mcpCapabilityService.js";
import { GoogleDriveError, GOOGLE_CONNECTOR_CHOICE_GUIDANCE } from "../src/services/googleDriveService.js";

const owner = { ownerId: "owner-a", identity: { role: "owner", memoryOwnerId: "owner-a" } };
const member = { ownerId: "member-b", identity: { role: "member", memoryOwnerId: "member-b" } };
const googleIds = ["google-drive-read", "google-calendar-read", "google-calendar-write", "gmail-read", "google-contacts", "youtube-channel"];
function pendingChoice() {
  const error = new GoogleDriveError("synthetic pending", 503, "GOOGLE_RESTORE_INCOMPLETE");
  error.pendingAccountChoice = true;
  return error;
}
test("Google ambiguity does not suppress unrelated inventory or relay, and direct Google still fails closed", async () => {
  let googleCalls = 0, githubCalls = 0, providerCalls = 0, relayCalls = 0;
  const call = createMcpCapabilityHandler({
    audit: async () => {},
    resolveLatestGoogleSession: async () => { googleCalls++; throw pendingChoice(); },
    resolveLatestGitHubSession: async () => { githubCalls++; return { id: "synthetic-github" }; },
    dependencies: { listDriveFiles: async () => { providerCalls++; }, taskRelay: { claim: async () => { relayCalls++; return { status: "unavailable" }; } } },
  });
  const result = (await call("list_available_capabilities", {}, owner)).result.structuredContent;
  assert.equal(result.connections.google.state, "pending-account-choice");
  assert.equal(result.connections.google.code, "GOOGLE_RESTORE_INCOMPLETE");
  assert.equal(result.tools.find(x=>x.id==="gmail-read").runtime.reason, GOOGLE_CONNECTOR_CHOICE_GUIDANCE);
  assert.equal(result.connections.github.state, "stored-grant");
  for (const id of googleIds) assert.equal(result.tools.find(x=>x.id===id).runtime.available, false);
  assert.equal(result.tools.find(x=>x.id==="google-firestore-memory").runtime.code !== "GOOGLE_RESTORE_INCOMPLETE", true);
  assert.ok(result.tools.some(x=>x.id==="synchron-tasks"));
  assert.equal(JSON.stringify(result).includes("synthetic-github"),false);
  assert.equal((await call("claim_assistant_relay_task",{},owner)).result.structuredContent.status,"unavailable");
  assert.equal(googleCalls,1); assert.equal(githubCalls,1); assert.equal(relayCalls,1);
  await assert.rejects(call("list_google_drive_files",{},owner), error=>error.code==="GOOGLE_RESTORE_INCOMPLETE");
  assert.equal(providerCalls,0);
});
test("member inventory never resolves owner Google or GitHub credentials", async () => {
  const call = createMcpCapabilityHandler({ audit: async()=>{}, resolveLatestGoogleSession:async()=>assert.fail("owner Google"), resolveLatestGitHubSession:async()=>assert.fail("owner GitHub") });
  const result = (await call("list_available_capabilities",{},member)).result.structuredContent;
  assert.equal(result.connections.google.state,"owner-only");
  assert.equal(result.connections.github.state,"owner-only");
  for(const id of googleIds)assert.equal(result.tools.find(x=>x.id===id).runtime.code,"OWNER_ONLY");
  assert.ok(result.tools.some(x=>x.id==="synchron-tasks"));
});
test("independent provider failure is unknown, not disconnected and no raw error leak",async()=>{
  const call=createMcpCapabilityHandler({audit:async()=>{},resolveLatestGoogleSession:async()=>{throw new Error("synthetic private provider detail");},resolveLatestGitHubSession:async()=>{throw new Error("another detail");}});
  const result=(await call("list_available_capabilities",{},owner)).result.structuredContent;
  assert.equal(result.connections.google.state,"unknown");
  assert.equal(result.connections.github.state,"unknown");
  assert.equal(JSON.stringify(result).includes("synthetic private"),false);
});
