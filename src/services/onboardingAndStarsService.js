const STEPS = Object.freeze(['welcome', 'first-memory', 'first-robot']);
const STAR_COSTS = Object.freeze({ economy: 1, strong: 5, council: 15 });
const FREE_COUNCIL_DAILY = 5;

const onboarding = new Map(); // ownerId -> { step, completedAt }
const councilUsage = new Map(); // ownerId -> { date, count }

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

export function getOnboardingState(ownerId) {
  if (!ownerId) throw new Error('ownerId is required');
  return onboarding.get(ownerId) || { step: 'welcome', completed: false };
}

export function advanceOnboarding(ownerId, currentStep) {
  if (!ownerId) throw new Error('ownerId is required');
  const idx = STEPS.indexOf(currentStep);
  if (idx === -1) throw new Error('Invalid step');

  const next = STEPS[idx + 1] || null;
  const state = {
    step: next || 'completed',
    completed: !next,
    updatedAt: new Date().toISOString()
  };
  onboarding.set(ownerId, state);
  return state;
}

export function getStarCost(modelTier) {
  return STAR_COSTS[modelTier] ?? STAR_COSTS.economy;
}

export function canUseCouncil(ownerId, isFreeTier = true) {
  if (!isFreeTier) return { allowed: true, remaining: Infinity };
  const key = todayKey();
  const usage = councilUsage.get(ownerId) || { date: key, count: 0 };
  if (usage.date !== key) {
    usage.date = key;
    usage.count = 0;
  }
  const remaining = Math.max(0, FREE_COUNCIL_DAILY - usage.count);
  return { allowed: remaining > 0, remaining };
}

export function recordCouncilUse(ownerId) {
  const key = todayKey();
  const usage = councilUsage.get(ownerId) || { date: key, count: 0 };
  if (usage.date !== key) {
    usage.date = key;
    usage.count = 0;
  }
  usage.count += 1;
  councilUsage.set(ownerId, usage);
  return usage.count;
}

export function _clearOnboarding() {
  onboarding.clear();
  councilUsage.clear();
}
