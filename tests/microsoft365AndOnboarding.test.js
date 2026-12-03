import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getM365Config,
  buildM365AuthUrl,
  evaluateM365Action
} from '../src/services/microsoft365ConnectorService.js';
import {
  getOnboardingState,
  advanceOnboarding,
  getStarCost,
  canUseCouncil,
  recordCouncilUse,
  _clearOnboarding
} from '../src/services/onboardingAndStarsService.js';

test('M365 config е fail-closed без MS_CLIENT_ID', () => {
  const cfg = getM365Config({});
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.failClosed, true);
});

test('M365 строи OAuth URL с тесни scopes', () => {
  const cfg = getM365Config({ MS_CLIENT_ID: 'test-client', MS_REDIRECT_URI: 'https://example.com/cb' });
  assert.equal(cfg.enabled, true);
  const url = buildM365AuthUrl(cfg, 'state123');
  const parsed = new URL(url);
  assert.equal(parsed.hostname, 'login.microsoftonline.com');
  assert.ok(parsed.searchParams.get('client_id') === 'test-client');
  assert.ok(parsed.searchParams.get('scope').includes('Mail.Read'));
  assert.ok(!parsed.searchParams.get('scope').includes('Mail.Send'));
});

test('M365 политика: четене = allow, запис = confirm', () => {
  assert.equal(evaluateM365Action('read-mail'), 'allow');
  assert.equal(evaluateM365Action('read-calendar'), 'allow');
  assert.equal(evaluateM365Action('send-mail'), 'confirm');
  assert.equal(evaluateM365Action('unknown'), 'confirm');
});

test('3-стъпков онбординг', () => {
  _clearOnboarding();
  let state = getOnboardingState('u1');
  assert.equal(state.step, 'welcome');

  state = advanceOnboarding('u1', 'welcome');
  assert.equal(state.step, 'first-memory');

  state = advanceOnboarding('u1', 'first-memory');
  assert.equal(state.step, 'first-robot');

  state = advanceOnboarding('u1', 'first-robot');
  assert.equal(state.completed, true);
});

test('цена в Звезди', () => {
  assert.equal(getStarCost('economy'), 1);
  assert.equal(getStarCost('strong'), 5);
  assert.equal(getStarCost('council'), 15);
  assert.equal(getStarCost('unknown'), 1);
});

test('Free Tier дневен лимит за Съвета (5)', () => {
  _clearOnboarding();
  const before = canUseCouncil('u1', true);
  assert.equal(before.allowed, true);
  assert.equal(before.remaining, 5);

  for (let i = 0; i < 5; i++) recordCouncilUse('u1');
  const after = canUseCouncil('u1', true);
  assert.equal(after.allowed, false);
  assert.equal(after.remaining, 0);
});
