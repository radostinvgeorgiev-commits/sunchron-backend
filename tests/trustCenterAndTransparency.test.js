import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDataOverview,
  exportUserDataAsJson,
  requestFullDeletion
} from '../src/services/trustCenterService.js';
import {
  buildTransparencyReport,
  addAllocation
} from '../src/services/causesTransparencyService.js';

test('buildDataOverview изолира по ownerId и маскира тайни', () => {
  const overview = buildDataOverview({
    ownerId: 'user1',
    profile: { name: 'Радко', password: 'secret', token: 'x' },
    memories: [
      { id: 'm1', ownerId: 'user1', title: 'Моя' },
      { id: 'm2', ownerId: 'user2', title: 'Чужд' }
    ],
    conversations: [{ id: 'c1', ownerId: 'user1' }],
    tasks: [{ id: 't1', ownerId: 'user1' }]
  });

  assert.equal(overview.ownerId, 'user1');
  assert.equal(overview.counts.memories, 1);
  assert.equal(overview.counts.conversations, 1);
  assert.equal(overview.counts.tasks, 1);
  assert.equal(overview.profile.name, 'Радко');
  assert.equal(overview.profile.password, undefined);
  assert.equal(overview.profile.token, undefined);
});

test('exportUserDataAsJson връща валиден JSON', () => {
  const overview = buildDataOverview({ ownerId: 'u1', memories: [] });
  const file = exportUserDataAsJson(overview);
  assert.ok(file.filename.includes('novarium-data-u1'));
  assert.equal(file.mimeType, 'application/json; charset=utf-8');
  const parsed = JSON.parse(file.content);
  assert.equal(parsed.ownerId, 'u1');
});

test('requestFullDeletion изисква потвърждение', () => {
  assert.throws(
    () => requestFullDeletion({ ownerId: 'u1', confirmed: false }),
    /Explicit confirmation required/
  );
  const plan = requestFullDeletion({ ownerId: 'u1', confirmed: true });
  assert.equal(plan.action, 'delete-all');
  assert.equal(plan.status, 'pending-execution');
});

test('buildTransparencyReport смята 80%', () => {
  const report = buildTransparencyReport({
    netProfit: 1000,
    period: '2026-Q4',
    allocations: [
      { causeId: 'edu-bg', causeName: 'Образование', amount: 400, region: 'BG' },
      { causeId: 'health', causeName: 'Здраве', amount: 200 }
    ]
  });

  assert.equal(report.causeSharePercent, 80);
  assert.equal(report.targetForCauses, 800);
  assert.equal(report.allocatedToCauses, 600);
  assert.equal(report.remainingForCauses, 200);
  assert.equal(report.causes.length, 2);
});

test('addAllocation добавя запис', () => {
  const list = addAllocation([], {
    causeId: 'ngo-1',
    causeName: 'Местна НПО',
    amount: 50,
    region: 'BG'
  });
  assert.equal(list.length, 1);
  assert.equal(list[0].causeId, 'ngo-1');
  assert.equal(list[0].amount, 50);
});

test('buildTransparencyReport отказва отрицателен netProfit', () => {
  assert.throws(
    () => buildTransparencyReport({ netProfit: -10 }),
    /non-negative/
  );
});
