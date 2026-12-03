import { createHash } from "node:crypto";
import { resolvePersistenceBackend } from "../config/memoryBackend.js";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

const STEPS = Object.freeze(["welcome", "first-memory", "first-robot"]);
const STAR_COSTS = Object.freeze({ economy: 1, strong: 5, council: 15 });
const FREE_COUNCIL_DAILY = 5;
const DEFAULT_COLLECTION = "synchron-onboarding-stars-v1";

export class OnboardingAndStarsError extends Error {
  constructor(
    message,
    status = 503,
    code = "ONBOARDING_STARS_STORAGE_UNAVAILABLE",
  ) {
    super(message);
    this.name = "OnboardingAndStarsError";
    this.status = status;
    this.code = code;
  }
}

function cleanOwnerId(ownerId) {
  const clean = String(ownerId || "").trim();
  if (!clean) {
    throw new OnboardingAndStarsError(
      "Липсва ownerId.",
      400,
      "ONBOARDING_OWNER_REQUIRED",
    );
  }
  return clean;
}

function todayKey(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

function collectionName(env = process.env) {
  const collection = String(
    env.FIRESTORE_ONBOARDING_STARS_COLLECTION || DEFAULT_COLLECTION,
  ).trim();
  if (!/^[A-Za-z0-9_-]{1,120}$/u.test(collection)) {
    throw new OnboardingAndStarsError(
      "Невалидна Firestore onboarding/stars collection.",
    );
  }
  return collection;
}

function ownerDocumentId(ownerId) {
  return createHash("sha256")
    .update("novarium-onboarding-stars-v1\0")
    .update(ownerId)
    .digest("hex");
}

function normalizeState(record = {}) {
  const step = String(record.onboardingStep || record.step || "welcome");
  const completed = Boolean(record.onboardingCompleted ?? record.completed);
  const normalizedStep =
    step === "completed" ? "completed" : STEPS.includes(step) ? step : "welcome";
  const councilDate = String(record.councilDate || "").slice(0, 10);
  const councilCount = Math.max(0, Number.parseInt(record.councilCount, 10) || 0);
  return {
    step: completed ? "completed" : normalizedStep,
    completed: completed || normalizedStep === "completed",
    updatedAt:
      typeof record.onboardingUpdatedAt === "string"
        ? record.onboardingUpdatedAt
        : typeof record.updatedAt === "string"
          ? record.updatedAt
          : null,
    councilDate,
    councilCount,
  };
}

function persistableState(state, ownerId) {
  return {
    ownerHash: ownerDocumentId(ownerId),
    onboardingStep: state.step,
    onboardingCompleted: state.completed,
    onboardingUpdatedAt: state.updatedAt,
    councilDate: state.councilDate,
    councilCount: state.councilCount,
    updatedAt: state.updatedAt,
  };
}

function defaultState() {
  return {
    step: "welcome",
    completed: false,
    updatedAt: null,
    councilDate: "",
    councilCount: 0,
  };
}

export function createOnboardingAndStarsService({
  env = process.env,
  documentStore,
  now = () => new Date(),
} = {}) {
  const localRecords = new Map();
  const knownOwnerIds = new Set();
  const persistenceBackend = resolvePersistenceBackend(env);
  const useFirestore = persistenceBackend === "firestore";
  const store = useFirestore
    ? documentStore || createFirestoreDocumentStore({ env })
    : null;
  const collection = useFirestore ? collectionName(env) : "";

  async function loadRecord(ownerId) {
    const normalizedOwnerId = cleanOwnerId(ownerId);
    knownOwnerIds.add(normalizedOwnerId);
    if (!useFirestore && localRecords.has(normalizedOwnerId)) {
      return localRecords.get(normalizedOwnerId);
    }

    if (!useFirestore) {
      const state = defaultState();
      localRecords.set(normalizedOwnerId, state);
      return state;
    }

    try {
      const row = await store.get(collection, ownerDocumentId(normalizedOwnerId));
      const state = row ? normalizeState(row) : defaultState();
      localRecords.set(normalizedOwnerId, state);
      return state;
    } catch (error) {
      throw new OnboardingAndStarsError(
        "Онбордингът и Звездите временно не могат да бъдат прочетени.",
      );
    }
  }

  async function saveRecord(ownerId, state) {
    const normalizedOwnerId = cleanOwnerId(ownerId);
    const next = normalizeState(state);
    localRecords.set(normalizedOwnerId, next);
    knownOwnerIds.add(normalizedOwnerId);
    if (!useFirestore) return next;
    try {
      await store.set(
        collection,
        ownerDocumentId(normalizedOwnerId),
        persistableState(next, normalizedOwnerId),
      );
      return next;
    } catch (error) {
      throw new OnboardingAndStarsError(
        "Онбордингът и Звездите временно не могат да бъдат записани.",
      );
    }
  }

  return Object.freeze({
    async getOnboardingState(ownerId) {
      const state = await loadRecord(ownerId);
      return {
        step: state.step,
        completed: state.completed,
        updatedAt: state.updatedAt,
      };
    },

    async advanceOnboarding(ownerId, currentStep) {
      cleanOwnerId(ownerId);
      const step = String(currentStep || "").trim();
      const idx = STEPS.indexOf(step);
      if (idx === -1) {
        throw new OnboardingAndStarsError(
          "Невалидна onboarding стъпка.",
          400,
          "ONBOARDING_STEP_INVALID",
        );
      }

      const next = STEPS[idx + 1] || null;
      const current = await loadRecord(ownerId);
      const state = {
        ...current,
        step: next || "completed",
        completed: !next,
        updatedAt: now().toISOString(),
      };
      return saveRecord(ownerId, state);
    },

    getStarCost(modelTier) {
      return STAR_COSTS[modelTier] ?? STAR_COSTS.economy;
    },

    async canUseCouncil(ownerId, isFreeTier = true) {
      cleanOwnerId(ownerId);
      if (!isFreeTier) return { allowed: true, remaining: Infinity };
      const key = todayKey(now());
      const state = await loadRecord(ownerId);
      const count = state.councilDate === key ? state.councilCount : 0;
      const remaining = Math.max(0, FREE_COUNCIL_DAILY - count);
      return { allowed: remaining > 0, remaining };
    },

    async recordCouncilUse(ownerId) {
      cleanOwnerId(ownerId);
      const key = todayKey(now());
      const current = await loadRecord(ownerId);
      const nextCount =
        current.councilDate === key ? current.councilCount + 1 : 1;
      const state = {
        ...current,
        councilDate: key,
        councilCount: nextCount,
        updatedAt: now().toISOString(),
      };
      await saveRecord(ownerId, state);
      return nextCount;
    },

    async clear() {
      localRecords.clear();
      if (!useFirestore) return;
      await Promise.all(
        [...knownOwnerIds].map(async (ownerId) => {
          try {
            await store.delete(collection, ownerDocumentId(ownerId));
          } catch (error) {
            const status =
              error?.statusCode || error?.status || error?.upstreamStatus;
            if (![404, 410].includes(Number(status))) throw error;
          }
        }),
      );
      knownOwnerIds.clear();
    },
  });
}

let defaultService = null;
function service() {
  return (defaultService ||= createOnboardingAndStarsService());
}

export function setOnboardingAndStarsServiceForTests(value) {
  defaultService = value || null;
}

export function getOnboardingState(ownerId) {
  return service().getOnboardingState(ownerId);
}

export function advanceOnboarding(ownerId, currentStep) {
  return service().advanceOnboarding(ownerId, currentStep);
}

export function getStarCost(modelTier) {
  return service().getStarCost(modelTier);
}

export function canUseCouncil(ownerId, isFreeTier = true) {
  return service().canUseCouncil(ownerId, isFreeTier);
}

export function recordCouncilUse(ownerId) {
  return service().recordCouncilUse(ownerId);
}

export function _clearOnboarding() {
  return service().clear();
}
