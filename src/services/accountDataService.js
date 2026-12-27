import {
  exportAvatarDriveFolder,
  forgetAvatarDriveFolder,
} from "./avatarDriveCommands.js";
import {
  clearProfileMemories,
  deleteAllConversations,
  listAllConversationMessages,
  listConversationSessionIds,
  listConversationSessionsSharedWithOthers,
  listProfileMemories,
} from "./memoryService.js";
import {
  deleteWorkspaceState,
  loadWorkspaceState,
} from "./workspaceStateService.js";
import {
  deleteAllMemorySuggestions,
  listMemorySuggestions,
} from "./memorySuggestionService.js";
import {
  deleteMcpGrants,
  listMcpGrantsForExport,
  revokeMcpGrants,
} from "./mcpOAuthService.js";
import {
  deleteAllApprovedKnowledge,
  listApprovedKnowledgeForExport,
} from "./knowledgeService.js";
import { deletePlanData, exportPlanData } from "./productPlansService.js";
import { createAuthClient, isPublicRegistration } from "./userAuthService.js";
import {
  auditIdentifiersFor,
  deleteAuditEntriesFor,
  listAuditEntriesForExport,
  recordAuditEvent,
} from "./permissionService.js";
import { getAvatarLinkService } from "./avatarLinkService.js";
import { getPersonalTodoService } from "./personalTodoService.js";
import { getBookMemoryService } from "./bookMemoryService.js";
import { getAddonService } from "./addonService.js";
import { getClaudeWorkService } from "./claudeWorkService.js";
import { getAvatarProfileService } from "./avatarProfileService.js";
import { getToolSwitchService } from "./toolSwitchService.js";
import { getGmailExposureService } from "./gmailExposureService.js";
import { disconnectGoogleAccount } from "./googleDriveService.js";
import { createShareService } from "./shareService.js";
import { getProspectiveReminderService } from "./prospectiveReminderService.js";
import { clearTasks, exportTasks } from "./taskManagementService.js";
import { clearTaskRuns, exportTaskRuns } from "./taskRunService.js";
import { getKnowledgeFilesService } from "./knowledgeFilesService.js";
import { getUserLibraryService } from "./userLibraryService.js";
import { getRoutinesService } from "./routinesService.js";
import { getPersonalSkillService } from "./personalSkillService.js";
import { getDailyQuizService } from "./dailyQuizService.js";
import {
  clearCouncilIntents,
  listCouncilIntentsForExport,
} from "./councilIntentService.js";
import { getPushNotificationService } from "./pushNotificationService.js";
import { getDirectMessageService } from "./directMessageService.js";
import {
  getMediaChannelsService,
  mediaChannelHandlesFor,
} from "./mediaChannelsService.js";
import {
  deleteEarlyAccessFor,
  exportEarlyAccessFor,
} from "../routes/earlyAccessRouter.js";
import {
  deleteContactMessagesFor,
  listContactMessagesFor,
} from "../routes/contactRouter.js";
import {
  approveTesterAccess,
  exportTesterAccess,
  forgetTesterAccess,
} from "./testerAccessService.js";
import { logSafeError } from "../utils/safeLogging.js";
import {
  exportActivityMarkers,
  forgetActivityMarkers,
} from "./activityService.js";
import {
  avatarProfileToCognitiveRecords,
  publicCognitiveMemoryRecord,
} from "./cognitiveMemoryRecord.js";

// Self-service GDPR rights for member accounts: a full copy of the data AI
// CORE holds about the account (Art. 15/20) and erasure (Art. 17). Payment
// receipts are not deleted: accounting law requires keeping them.

export const ACCOUNT_DELETE_PHRASE = "ИЗТРИЙ";

// Only removes links here, so it needs no message reader.
let accountShareService;
const shareServiceForAccounts = () => (accountShareService ||= createShareService());

export class AccountDataError extends Error {
  constructor(message, status = 400, code = "ACCOUNT_DATA_INVALID") {
    super(message);
    this.name = "AccountDataError";
    this.status = status;
    this.code = code;
  }
}

function assertMember(identity) {
  if (!identity?.id || !identity?.memoryOwnerId) {
    throw new AccountDataError("Нужен е вход в профила.", 401, "AUTH_REQUIRED");
  }
  if (identity.role === "owner") {
    throw new AccountDataError(
      "Профилът на собственика не се изнася или изтрива от тук.",
      403,
      "OWNER_ACCOUNT_PROTECTED",
    );
  }
}

const list = (value) => (Array.isArray(value) ? value : []);

async function optional(read, fallback) {
  try {
    return await read();
  } catch {
    return fallback;
  }
}

// The person's chats without the ones another account also saved messages
// under: the action log of those cannot be told apart between the two.
async function ownChatSessionIds(ownerId, sessionIds, listSharedSessions) {
  if (!sessionIds.length) return [];
  const shared = new Set(list(await listSharedSessions(ownerId, sessionIds)));
  return sessionIds.filter((id) => !shared.has(id));
}

export async function exportAccountData(
  identity,
  {
    listMemories = listProfileMemories,
    listMessages = listAllConversationMessages,
    loadWorkspace = loadWorkspaceState,
    listSuggestions = listMemorySuggestions,
    listGrants = listMcpGrantsForExport,
    loadAvatarProfile = (ownerId) =>
      getAvatarProfileService().read(ownerId),
    // The plan, its receipts, the AI usage records and the daily counts.
    readPlan = (owner) => exportPlanData(owner),
    listProjects = (ownerId) => getBookMemoryService().exportAll(ownerId),
    // Each of these reads fails the copy when it fails, as memories and
    // messages do, so a copy is never silently missing a part.
    listReminders = (ownerId) =>
      getProspectiveReminderService().exportAll(ownerId),
    listTasks = (ownerId) => exportTasks(ownerId),
    listTaskRuns = (ownerId) => exportTaskRuns(ownerId),
    listKnowledgeFiles = (ownerId) =>
      getKnowledgeFilesService().exportAll(ownerId),
    readLibrary = (ownerId) => getUserLibraryService().read(ownerId),
    listRoutines = (ownerId) => getRoutinesService().list(ownerId),
    listPersonalSkills = (ownerId) => getPersonalSkillService().exportAll(ownerId),
    readDailyQuiz = (ownerId) => getDailyQuizService().exportAll(ownerId),
    listCouncilRequests = (ownerId) => listCouncilIntentsForExport(ownerId),
    listArchiveKnowledge = (ownerId) => listApprovedKnowledgeForExport(ownerId),
    listTodos = (ownerId) => getPersonalTodoService().list(ownerId),
    listAddons = (ownerId) => getAddonService().exportAll(ownerId),
    readAvatarLink = (ownerId) => getAvatarLinkService().exportAll(ownerId),
    listClaudeWorkFiles = (ownerId) => getClaudeWorkService().exportAll(ownerId),
    readToolSwitches = (ownerId) => getToolSwitchService().exportAll(ownerId),
    // When mail shown to a connected app stops marking what it saves
    // (gmailExposureService.js): dates only.
    readGmailExposure = (ownerId) => getGmailExposureService().exportAll(ownerId),
    readDriveFolder = (ownerId) => exportAvatarDriveFolder(ownerId),
    // Videos and channel: handles come from the email and the ids.
    listMedia = (owner) =>
      getMediaChannelsService().exportChannelVideos(mediaChannelHandlesFor(owner)),
    // Forms sent with the account's own (verified) email address.
    readEarlyAccess = (email) => exportEarlyAccessFor(email),
    listContactMessages = (email) => listContactMessagesFor(email),
    readSignInAccess = (owner) => exportTesterAccess(owner),
    listActiveDays = (userId) => exportActivityMarkers(userId),
    listActionLog = (ids) => listAuditEntriesForExport(ids),
    // Chats another account also saved messages under (one browser, two
    // accounts): their log entries cannot be told apart, so they stay out.
    listSharedSessions = (ownerId, sessionIds) =>
      listConversationSessionsSharedWithOthers(ownerId, sessionIds),
    // The person's entry in „Хора в NovariumAI“ and every direct message
    // they sent or received.
    listDirectMessages = (owner) => getDirectMessageService().exportPerson(owner),
    now = () => new Date(),
  } = {},
) {
  assertMember(identity);
  const ownerId = identity.memoryOwnerId;
  const [
    memories,
    messages,
    workspace,
    suggestions,
    grants,
    plan,
    projects,
    avatarProfile,
    reminders,
    tasks,
    taskRuns,
    knowledgeFiles,
    library,
    routines,
    personalSkills,
    dailyQuiz,
    councilRequests,
    archiveKnowledge,
    todos,
    addons,
    avatarLink,
    claudeWorkFiles,
    toolSwitches,
    driveFolder,
    media,
    earlyAccess,
    contactMessages,
    signInAccess,
    activeDays,
    directMessages,
  ] =
    await Promise.all([
      listMemories({
        ownerId,
        includeAutomatic: true,
        includeHistory: true,
        fullExport: true,
      }),
      listMessages(ownerId),
      optional(() => loadWorkspace(ownerId), null),
      optional(() => listSuggestions(ownerId), []),
      // Every connected assistant, also the ones revoked or expired.
      listGrants({ subject: identity.id, memoryOwnerId: ownerId }),
      readPlan(identity),
      // The project memory of every specialist (books, cases, the health
      // diary…), with the full text of each part. A failed read fails the
      // copy, as for memories and messages, so it is never silently empty.
      listProjects(ownerId),
      loadAvatarProfile(ownerId),
      listReminders(ownerId),
      listTasks(ownerId),
      listTaskRuns(ownerId),
      listKnowledgeFiles(ownerId),
      readLibrary(ownerId),
      listRoutines(ownerId),
      listPersonalSkills(ownerId),
      readDailyQuiz(ownerId),
      listCouncilRequests(ownerId),
      listArchiveKnowledge(ownerId),
      listTodos(ownerId),
      listAddons(ownerId),
      readAvatarLink(ownerId),
      listClaudeWorkFiles(ownerId),
      readToolSwitches(ownerId),
      readDriveFolder(ownerId),
      listMedia(identity),
      readEarlyAccess(identity.email),
      listContactMessages(identity.email),
      readSignInAccess(identity),
      listActiveDays(identity.id),
      listDirectMessages(identity),
    ]);
  const gmailConnectorReads = await readGmailExposure(ownerId);
  // The action log: entries under the person's ids and saved chats, except
  // chats another account shares.
  const chatSessionIds = [
    ...new Set(list(messages).map((message) => message?.sessionId).filter(Boolean)),
  ];
  const actionLog = await listActionLog(
    auditIdentifiersFor(
      identity,
      await ownChatSessionIds(ownerId, chatSessionIds, listSharedSessions),
    ),
  );
  const conversations = new Map();
  for (const message of list(messages)) {
    if (!message?.sessionId) continue;
    if (!conversations.has(message.sessionId))
      conversations.set(message.sessionId, []);
    conversations.get(message.sessionId).push({
      role: message.role,
      content: message.content,
      createdAt: message.createdAt,
      ...(message.source ? { source: message.source } : {}),
      externalData: message.externalData === true,
      layer: message.layer,
      kind: message.kind,
      status: message.status,
      confidence: message.confidence,
      sourceRefs: message.sourceRefs,
      indexHints: message.indexHints,
      ...(message.projectId ? { projectId: message.projectId } : {}),
      validFrom: message.validFrom || null,
      validTo: message.validTo || null,
      instructionAuthority: message.instructionAuthority,
      actionAuthority: message.actionAuthority,
    });
  }
  return {
    exportedAt: now().toISOString(),
    service: "NovariumAI · СИНХРОН Х ЕООД",
    account: {
      id: identity.id,
      email: identity.email || null,
      authProvider: identity.authProvider || null,
    },
    memories: (Array.isArray(memories) ? memories : [])
      .filter((item) => item?.source !== "system-canonical")
      .map((item) => publicCognitiveMemoryRecord(item)),
    memorySuggestions: suggestions,
    avatarProfile,
    cognitiveProfileMemory: avatarProfileToCognitiveRecords(avatarProfile),
    conversations: [...conversations.entries()].map(([sessionId, items]) => ({
      sessionId,
      messages: items.sort((a, b) =>
        String(a.createdAt || "").localeCompare(String(b.createdAt || "")),
      ),
    })),
    workspace: workspace?.state || null,
    projects: Array.isArray(projects) ? projects : [],
    reminders: list(reminders),
    tasks: list(tasks),
    taskRuns: list(taskRuns),
    knowledgeFiles: list(knowledgeFiles),
    library: library || null,
    routines: list(routines),
    personalSkills: list(personalSkills),
    dailyQuiz: dailyQuiz || null,
    councilRequests: list(councilRequests),
    archiveKnowledge: list(archiveKnowledge),
    todos: list(todos),
    addons: addons || { addons: [], submitted: [] },
    avatarLink: avatarLink || null,
    claudeWorkFiles: list(claudeWorkFiles),
    toolSwitches: toolSwitches || { off: [], updatedAt: null },
    gmailConnectorReads: gmailConnectorReads || { ends: [] },
    driveFolder: driveFolder || null,
    media: media || null,
    earlyAccess: earlyAccess || null,
    contactMessages: list(contactMessages),
    signInAccess: signInAccess || null,
    activeDays: list(activeDays),
    actionLog: list(actionLog),
    directMessages: directMessages || null,
    plan: plan || null,
    // Client, scopes and times only, never tokens or ids.
    connections: list(grants).map((grant) => ({
      clientId: grant?.clientId ?? null,
      clientName: grant?.clientName ?? null,
      scopes: Array.isArray(grant?.scopes) ? grant.scopes : [],
      issuedAt: grant?.issuedAt ?? null,
      expiresAt: grant?.expiresAt ?? null,
      lastUsedAt: grant?.lastUsedAt ?? null,
      revokedAt: grant?.revokedAt ?? null,
      status: grant?.status ?? null,
    })),
  };
}

// People who sign in with Google, GitHub or another external profile have no
// password. They confirm with a sign-in from the last few minutes instead, the
// same rule Identity Platform applies before it deletes a sign-in account.
export const RECENT_SIGN_IN_SECONDS = 5 * 60;

async function confirmWithPassword(client, identity, password) {
  if (!identity.email) {
    throw new AccountDataError(
      "Въведи паролата си, за да потвърдиш изтриването.",
      400,
      "ACCOUNT_DELETE_PASSWORD_REQUIRED",
    );
  }
  const { data, error } = await client.auth.signInWithPassword({
    email: identity.email,
    password,
  });
  if (error || data?.user?.id !== identity.id || !data?.session?.access_token) {
    throw new AccountDataError(
      "Паролата не е вярна.",
      403,
      "ACCOUNT_DELETE_REAUTH_FAILED",
    );
  }
  return data.session.access_token;
}

function tokenSignInTime(token) {
  try {
    const payload = JSON.parse(
      Buffer.from(String(token).split(".")[1] || "", "base64url").toString("utf8"),
    );
    return Number(payload.auth_time) || 0;
  } catch {
    return 0;
  }
}

async function confirmWithRecentSignIn(client, identity, session, nowMs) {
  let token = session.access_token;
  let user = null;
  if (token && typeof client.auth.getUser === "function") {
    const result = await client.auth.getUser(token);
    if (!result?.error) user = result?.data?.user || null;
  }
  if (!user && session.refresh_token && typeof client.auth.refreshSession === "function") {
    const result = await client.auth.refreshSession({ refresh_token: session.refresh_token });
    if (!result?.error && result?.data?.session?.access_token) {
      token = result.data.session.access_token;
      user = result.data.user || null;
    }
  }
  if (!user || user.id !== identity.id || !token) {
    throw new AccountDataError(
      "Влез отново и опитай пак.",
      403,
      "ACCOUNT_DELETE_REAUTH_FAILED",
    );
  }
  const signedInAt = tokenSignInTime(token);
  if (!signedInAt || nowMs / 1000 - signedInAt > RECENT_SIGN_IN_SECONDS) {
    throw new AccountDataError(
      "За да изтриеш профила, излез, влез отново и го изтрий до 5 минути.",
      403,
      "ACCOUNT_DELETE_SIGN_IN_AGAIN",
    );
  }
  return token;
}

export async function deleteAccount(
  identity,
  { password, confirm, session } = {},
  {
    authClient = () => createAuthClient(),
    now = () => Date.now(),
    clearMemories = clearProfileMemories,
    deleteConversations = deleteAllConversations,
    deleteWorkspace = deleteWorkspaceState,
    deleteSuggestions = (ownerId) => deleteAllMemorySuggestions(ownerId),
    revokeGrants = revokeMcpGrants,
    deleteGrants = deleteMcpGrants,
    audit = recordAuditEvent,
    forgetAvatarLink = (ownerId) => getAvatarLinkService().forget(ownerId),
    clearTodos = (ownerId) => getPersonalTodoService().clear(ownerId),
    clearBooks = (ownerId) => getBookMemoryService().clear(ownerId),
    clearAddons = (ownerId) => getAddonService().clear(ownerId),
    clearClaudeWork = (ownerId) => getClaudeWorkService().clear(ownerId),
    forgetAvatarProfile = (ownerId) => getAvatarProfileService().forget(ownerId),
    forgetDriveFolder = forgetAvatarDriveFolder,
    // „Разкачи“ and „Свържи“ in „Инструменти“ (toolSwitchService.js).
    forgetToolSwitches = (ownerId) => getToolSwitchService().forget(ownerId),
    forgetGmailExposure = (ownerId) => getGmailExposureService().forget(ownerId),
    // The person's Google connection goes with the account, as with
    // „Прекъсни връзката“: every stored Google key is deleted, and access is
    // revoked at Google when no other profile here uses the same Google
    // account (googleDriveService.js).
    disconnectGoogle = (owner) => disconnectGoogleAccount(null, owner),
    // The ids of the person's saved chats, read before they are deleted:
    // the share links and the action log are found through them.
    listSessionIds = listConversationSessionIds,
    listSharedSessions = (ownerId, sessionIds) =>
      listConversationSessionsSharedWithOthers(ownerId, sessionIds),
    // Read-only links to the person's conversations stop, and their copies
    // go with them (shareService.js).
    removeShares = (ownerId, sessionIds) =>
      shareServiceForAccounts().removeAll({ ownerId, sessionIds }),
    clearReminders = (ownerId) => getProspectiveReminderService().clear(ownerId),
    clearTaskList = (ownerId) => clearTasks(ownerId),
    clearTaskRunList = (ownerId) => clearTaskRuns(ownerId),
    clearKnowledgeFiles = (ownerId) => getKnowledgeFilesService().clear(ownerId),
    clearLibrary = (ownerId) => getUserLibraryService().clear(ownerId),
    clearRoutines = (ownerId) => getRoutinesService().clear(ownerId),
    clearPersonalSkills = (ownerId) => getPersonalSkillService().clear(ownerId),
    clearDailyQuiz = (ownerId) => getDailyQuizService().clear(ownerId),
    clearCouncilRequests = (ownerId) => clearCouncilIntents(ownerId),
    // Device tokens are kept under the email, so this takes the identity.
    clearPushTokens = (owner) => getPushNotificationService().clear(owner),
    clearArchiveKnowledge = (ownerId) => deleteAllApprovedKnowledge(ownerId),
    // The person's videos with their files, likes and subscriptions.
    purgeMedia = (owner) =>
      getMediaChannelsService().purgeChannelVideos(mediaChannelHandlesFor(owner)),
    // Forms sent with the account's own (verified) email address.
    deleteEarlyAccess = (email) => deleteEarlyAccessFor(email),
    deleteContactMessages = (email) => deleteContactMessagesFor(email),
    forgetActiveDays = (userId) => forgetActivityMarkers(userId),
    // The plan, AI usage records and daily counts; receipts stay (law).
    clearPlanData = (owner) => deletePlanData(owner),
    deleteActionLog = (ids) => deleteAuditEntriesFor(ids),
    forgetSignInAccess = (owner) => forgetTesterAccess(owner),
    // When the sign-in profile cannot be removed, the person must be able to
    // sign in and try again. In invite mode that needs the access record
    // removed just before; with public sign-up a missing record blocks nobody.
    restoreSignInAccess = (owner) =>
      isPublicRegistration() ? null : approveTesterAccess(owner),
    // The person's entry in „Хора в NovariumAI“; the messages stay, as they
    // are shared with the other person.
    forgetChatPerson = (owner) => getDirectMessageService().forgetPerson(owner),
  } = {},
) {
  assertMember(identity);
  if (confirm !== ACCOUNT_DELETE_PHRASE) {
    throw new AccountDataError(
      `Напиши „${ACCOUNT_DELETE_PHRASE}“, за да потвърдиш.`,
      400,
      "ACCOUNT_DELETE_NOT_CONFIRMED",
    );
  }
  const hasPassword = typeof password === "string" && password.length > 0;
  if (!hasPassword && !session?.refresh_token && !session?.access_token) {
    throw new AccountDataError(
      "Въведи паролата си, за да потвърдиш изтриването.",
      400,
      "ACCOUNT_DELETE_PASSWORD_REQUIRED",
    );
  }
  const client = authClient();
  if (typeof client?.auth?.deleteAccount !== "function") {
    throw new AccountDataError(
      "Изтриването на профила временно не е достъпно.",
      503,
      "ACCOUNT_DELETE_UNAVAILABLE",
    );
  }
  const accessToken = hasPassword
    ? await confirmWithPassword(client, identity, password)
    : await confirmWithRecentSignIn(client, identity, session, now());

  const ownerId = identity.memoryOwnerId;
  // Fence background tasks before disconnecting connectors or deleting auth.
  await clearPersonalSkills(ownerId);
  await revokeGrants({ subject: identity.id });
  await deleteGrants({ subject: identity.id, memoryOwnerId: ownerId });
  await disconnectGoogle(identity);
  // Every suggestion goes, also expired ones and the ones already decided.
  await deleteSuggestions(ownerId);
  const chatSessionIds = list(await listSessionIds(ownerId));
  // The log entries of the person's chats go before the chats themselves:
  // after that, a retry could no longer find them. Chats another account
  // also saved messages under are left out (their entries stay until their
  // year is over), and the person's own ids are cleared once more at the end.
  const actionLogIds = auditIdentifiersFor(
    identity,
    await ownChatSessionIds(ownerId, chatSessionIds, listSharedSessions),
  );
  await deleteActionLog(actionLogIds);
  const memories = await clearMemories(undefined, ownerId);
  await removeShares(ownerId, chatSessionIds);
  const conversations = await deleteConversations(ownerId);
  await deleteWorkspace(ownerId);
  // The public "Питай моя аватар" link must stop with the account.
  await forgetAvatarLink(ownerId);
  await clearTodos(ownerId);
  await clearBooks(ownerId);
  await clearAddons(ownerId);
  await clearClaudeWork(ownerId);
  await forgetAvatarProfile(ownerId);
  await forgetDriveFolder(ownerId);
  await forgetToolSwitches(ownerId);
  await forgetGmailExposure(ownerId);
  await clearReminders(ownerId);
  await clearTaskList(ownerId);
  await clearTaskRunList(ownerId);
  await clearKnowledgeFiles(ownerId);
  await clearLibrary(ownerId);
  await clearRoutines(ownerId);
  await clearDailyQuiz(ownerId);
  await clearCouncilRequests(ownerId);
  await clearPushTokens(identity);
  await forgetChatPerson(identity);
  await clearArchiveKnowledge(ownerId);
  await purgeMedia(identity);
  await deleteEarlyAccess(identity.email);
  await deleteContactMessages(identity.email);
  await forgetActiveDays(identity.id);
  // Last, so that nothing the person still does in another tab is left: a
  // chat turn can add a usage record or a log entry until the sign-in goes.
  await clearPlanData(identity);
  await deleteActionLog(actionLogIds);
  // Whenever the sign-in profile stays, the person must be able to sign in
  // and try again.
  const restoreAccess = async () => {
    try {
      await restoreSignInAccess(identity);
    } catch (error) {
      logSafeError("[Account] Sign-in access restore failure", error);
    }
  };
  try {
    await forgetSignInAccess(identity);
  } catch (error) {
    // Some of the access records may be gone already.
    await restoreAccess();
    throw error;
  }

  let removed;
  try {
    removed = await client.auth.deleteAccount(accessToken);
  } catch (error) {
    removed = { error };
  }
  // A profile that is already gone (two tries at once, or an earlier one
  // whose answer was lost) counts as removed: nothing to sign in to again.
  if (removed?.error && removed.error.upstreamCode !== "USER_NOT_FOUND") {
    await restoreAccess();
    throw new AccountDataError(
      "Данните са изтрити, но профилът за вход не беше премахнат. Опитай отново.",
      503,
      "ACCOUNT_DELETE_INCOMPLETE",
    );
  }
  // A record that an account was deleted, with no id of the person in it.
  try {
    await audit({
      actor: "novarium-account",
      action: "account.delete",
      capability: "account.manage",
      decision: "confirmed",
      outcome: "succeeded",
      resource: "account",
      details: "self_service",
    });
  } catch {
    // The account is already gone; a missing audit entry must not undo it.
  }
  return { deleted: true, memories, conversations };
}
