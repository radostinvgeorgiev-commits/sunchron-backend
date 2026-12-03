/**
 * Т. 40 / 46 — Публичен отчет „Къде отидоха парите“ (80% каузи)
 * Без реални плащания — само преглед и агрегация.
 */

const CAUSE_SHARE = 0.8; // 80% от нетната печалба

/**
 * @param {{ netProfit: number, period?: string, allocations?: Array<{ causeId, causeName, amount, region? }> }}
 */
export function buildTransparencyReport({
  netProfit = 0,
  period = 'current',
  allocations = []
} = {}) {
  if (typeof netProfit !== 'number' || Number.isNaN(netProfit) || netProfit < 0) {
    throw new Error('netProfit must be a non-negative number');
  }

  const targetCauses = Math.round(netProfit * CAUSE_SHARE * 100) / 100;
  const allocated = (allocations || []).reduce((sum, a) => sum + (Number(a.amount) || 0), 0);
  const remaining = Math.round((targetCauses - allocated) * 100) / 100;

  const byCause = {};
  for (const a of allocations || []) {
    if (!a || !a.causeId) continue;
    if (!byCause[a.causeId]) {
      byCause[a.causeId] = {
        causeId: a.causeId,
        causeName: a.causeName || a.causeId,
        region: a.region || null,
        amount: 0
      };
    }
    byCause[a.causeId].amount += Number(a.amount) || 0;
  }

  return {
    period,
    generatedAt: new Date().toISOString(),
    netProfit,
    causeSharePercent: 80,
    targetForCauses: targetCauses,
    allocatedToCauses: Math.round(allocated * 100) / 100,
    remainingForCauses: remaining,
    causes: Object.values(byCause),
    publicNote: '80% от нетната печалба отива за социални каузи с публична отчетност.'
  };
}

/**
 * Добавя разпределение към кауза (в памет; без реално плащане).
 */
export function addAllocation(allocations, { causeId, causeName, amount, region } = {}) {
  if (!causeId || typeof causeId !== 'string') {
    throw new Error('causeId is required');
  }
  if (typeof amount !== 'number' || amount <= 0) {
    throw new Error('amount must be a positive number');
  }
  const list = Array.isArray(allocations) ? allocations.slice() : [];
  list.push({
    causeId,
    causeName: causeName || causeId,
    amount,
    region: region || null,
    at: new Date().toISOString()
  });
  return list;
}
