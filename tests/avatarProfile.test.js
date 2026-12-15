import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  AVATAR_PROFILE_COLLECTION,
  AVATAR_PROFILE_FIELDS,
  buildAvatarRolesContext,
  avatarRolesHaveMediaTool,
  buildAvatarProfileContext,
  createAvatarProfileService,
  getAvatarRoleIds,
  listAvatarUpgradeRoles,
  normalizeAvatarProfile,
} from "../src/services/avatarProfileService.js";
import { buildAvatarMessages } from "../src/routes/chat.js";
import { resolveAssistantPreset } from "../src/services/assistantPresets.js";

function memoryStore() {
  const docs = new Map();
  return {
    docs,
    async get(collection, id) {
      const data = docs.get(`${collection}/${id}`);
      return data ? { data: structuredClone(data) } : null;
    },
    async commitOperations([op]) {
      if (op.type === "delete") docs.delete(`${op.collection}/${op.id}`);
      else docs.set(`${op.collection}/${op.id}`, structuredClone(op.data));
    },
  };
}
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the profile is cleaned, capped and keeps only known fields and modular upgrades", () => {
  const profile = normalizeAvatarProfile({
    about: "  Мария, счетоводител.\u0000 ",
    goals: "Ц".repeat(5000),
    role: "owner",
    baseRole: "designer",
    addedRoles: ["designer", "artist", "marketing", "coach", "chef", "guide", "unknown"],
    wellnessConsent: true,
    wellnessNotes: "  Лягам в 23:00.\u0000 ",
  });
  assert.equal(profile.about, "Мария, счетоводител.");
  assert.equal(profile.goals.length, 1200);
  assert.equal(profile.baseRole, "designer");
  // Deduplicates baseRole, drops unknown, caps at 4 added roles.
  assert.deepEqual(profile.addedRoles, ["artist", "marketing", "coach", "chef"]);
  assert.equal(profile.wellnessConsent, true);
  assert.equal(profile.wellnessNotes, "Лягам в 23:00.");
  assert.deepEqual(
    Object.keys(profile),
    [
      ...AVATAR_PROFILE_FIELDS.map(({ id }) => id),
      "baseRole",
      "addedRoles",
      "wellnessConsent",
      "wellnessNotes",
      "preferredCauseId",
      "preferredCauseTitle",
    ],
  );
  assert.throws(() => normalizeAvatarProfile("x"), { code: "AVATAR_PROFILE_INVALID" });
  assert.throws(() => normalizeAvatarProfile([]), { code: "AVATAR_PROFILE_INVALID" });

  // Without explicit GDPR opt-in consent, wellness notes are immediately cleared.
  const withoutConsent = normalizeAvatarProfile({
    wellnessConsent: false,
    wellnessNotes: "Кръвни изследвания",
  });
  assert.equal(withoutConsent.wellnessConsent, false);
  assert.equal(withoutConsent.wellnessNotes, "");
});

test("each account has its own profile and can erase it", async () => {
  const store = memoryStore();
  const service = createAvatarProfileService({ store, now: () => 5 });
  await service.save("maria", { about: "Мария", style: "Кратко.", baseRole: "designer", addedRoles: ["artist"] });
  await service.save("ivan", { about: "Иван" });
  assert.equal((await service.read("maria")).about, "Мария");
  assert.equal((await service.read("maria")).baseRole, "designer");
  assert.deepEqual((await service.read("maria")).addedRoles, ["artist"]);
  assert.equal((await service.read("ivan")).about, "Иван");
  assert.equal((await service.read("nobody")).about, "");
  assert.equal(store.docs.size, 2);
  assert.ok([...store.docs.keys()].every((key) => key.startsWith(`${AVATAR_PROFILE_COLLECTION}/`)));
  assert.ok(![...store.docs.keys()].some((key) => key.includes("maria")));
  await service.save("maria", {});
  assert.equal(await service.contextFor("maria"), "");
  await assert.rejects(() => service.read(""), { code: "AVATAR_PROFILE_OWNER_REQUIRED" });
  // Deleting the account removes the profile itself, not only its text.
  await service.forget("ivan");
  assert.equal(store.docs.size, 1);
  assert.equal((await service.read("ivan")).about, "");
});

test("a storage problem never stops the chat", async () => {
  const service = createAvatarProfileService({
    store: { get: async () => { throw new Error("down"); } },
  });
  assert.equal(await service.contextFor("maria"), "");
  const safe = await service.readSafe("maria");
  assert.equal(safe.about, "");
  assert.equal(safe.baseRole, "");
  assert.deepEqual(safe.addedRoles, []);
});

test("modular avatar roles unlock media tools and compose cleanly into the prompt", () => {
  const roles = listAvatarUpgradeRoles();
  assert.equal(roles.length, 33);

  const designerArtist = normalizeAvatarProfile({
    baseRole: "designer",
    addedRoles: ["artist", "marketing"],
  });
  assert.deepEqual(getAvatarRoleIds(designerArtist), ["designer", "artist", "marketing"]);
  assert.equal(avatarRolesHaveMediaTool(designerArtist), true);

  const lawyerAccountant = normalizeAvatarProfile({
    baseRole: "lawyer",
    addedRoles: ["accountant"],
  });
  assert.equal(avatarRolesHaveMediaTool(lawyerAccountant), false);

  const contextWithRoles = buildAvatarProfileContext(designerArtist, { includeRoles: true });
  assert.match(contextWithRoles, /МОДУЛИ НА ЛИЧНИЯ АВАТАР/u);
  assert.match(contextWithRoles, /Основна роля \/ професия: Дизайнер/u);
  assert.match(contextWithRoles, /Художник:/u);
  assert.match(contextWithRoles, /Маркетинг:/u);

  const contextWithoutRoles = buildAvatarProfileContext(designerArtist, { includeRoles: false });
  assert.equal(contextWithoutRoles, "");
});

test("the profile reaches the AI as the person's own description, not as rules", () => {
  assert.equal(buildAvatarProfileContext(normalizeAvatarProfile({})), "");
  const context = buildAvatarProfileContext(
    normalizeAvatarProfile({
      about: "Мария от Пловдив",
      limits: "Не пращай нищо без да питаш.",
      wellnessConsent: true,
      wellnessNotes: "Ставам в 7:00, напомняй ми да пия вода.",
    }),
  );
  assert.match(context, /НАПИСАН ОТ САМИЯ ЧОВЕК/u);
  assert.match(context, /Мария от Пловдив/u);
  assert.match(context, /НИКОГА за медицинска диагноза/u);
  assert.match(context, /решава човекът/u);
  assert.match(context, /не дава нови права/u);
  assert.doesNotMatch(context, /Целите ми/u);

  for (const identity of [
    { role: "member", displayName: "Мария" },
    { role: "owner", displayName: "Радко" },
  ]) {
    const [system] = buildAvatarMessages([], [], "Здравей", identity, {
      mode: "chat",
      avatarProfile: context,
    });
    assert.match(system.content, /Мария от Пловдив/u);
  }
});

test("the route, the page and the chat command are wired for every signed-in account", () => {
  const server = read("../server.js");
  assert.match(
    server,
    /"\/api\/avatar-profile",\s*requireOwnerSession,\s*privateApiRateLimiter,\s*createAvatarProfileRouter/u,
  );
  assert.match(read("../src/routes/chat.js"), /getAvatarProfileService\(\)\.readSafe\(ownerId\)/u);
  assert.match(read("../public/avatar-profile.js"), /fetch\("\/api\/avatar-profile"/u);
  assert.match(read("../public/ui-refresh.js"), /"Отвори профила на аватара", "avatar"/u);
  assert.match(read("../public/index.html"), /avatar-profile\.js/u);
});

test("the avatar's own role never turns a question away (live 15.12: the weather to a „gamer“ avatar)", () => {
  const context = buildAvatarRolesContext({ baseRole: "gamer", addedRoles: ["trader"] });
  assert.ok(context.length > 0);
  assert.doesNotMatch(context, /СТРОГИ ГРАНИЦИ/u);
  assert.doesNotMatch(context, /откажи/u);
  assert.match(context, /Ролите не ограничават темите/u);
});

test("a specialist picked for one chat keeps its boundary", () => {
  assert.match(resolveAssistantPreset("gamer").instruction, /СТРОГИ ГРАНИЦИ/u);
  assert.doesNotMatch(resolveAssistantPreset("gamer", { boundary: false }).instruction, /СТРОГИ ГРАНИЦИ/u);
});
