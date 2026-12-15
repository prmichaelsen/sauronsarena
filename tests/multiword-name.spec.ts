/* @scry.entry
id: code.arena-multiword-name-tests~9b32bc79
kind: code
status: active
weight: 0.85
tags:
  - "scope:arena-ui-worker"
  - "topic:test"
  - "playwright"
  - "multiword-name"
  - "epithet"
  - "name-matching"
  - "slash-command"
  - "saurons-arena"
  - "ask-bubble-bug"
  - "regression"
summary: >
  Playwright regression tests for multi-word seat name handling in
  SlashCommandInput. Covers the "Gandalf the Grey the Grey" duplicate
  bug (2026-12-15): when a seat display_name already contains its
  epithet, the /ask echo must not duplicate it. Tests: greedy name
  resolution, tab completion of partial multi-word names, name chips
  shown during mid-name typing, and correct echo on submit. Also:
  multiword name test, epithet duplication, ask bubble double epithet,
  Gandalf the Grey the Grey, greedy name resolution test, arena
  slash-command regression.
rationale: >
  Bug report 2026-12-15: "/ask Gandalf the Grey what do you think?"
  produced echo "Gandalf the Grey the Grey what do you think?" because
  parseCommand took only the first token as the charQuery (yielding
  seat.display_name="Gandalf the Grey") but left "the Grey" as the
  start of the question. Fix: greedy multi-word name resolution.
  This spec is the acceptance test.
applies: >
  verifying multi-word seat name resolution, running arena name
  regression tests, checking /ask epithet duplication is fixed
seeded_questions:
  - "Does /ask Gandalf the Grey duplicate the epithet?"
  - "arena ask bubble epithet duplication regression test"
  - "multi-word seat name tab completion test"
  - "greedy name resolution test Sauron's Arena"
@scry.entry.end */

import { test, expect, type Page } from '@playwright/test';

// ---------------------------------------------------------------------------
// Mock setup — seats use full epithet display_names matching the live game.
// The key seat is "Gandalf the Grey" (3-token name with an epithet).
// ---------------------------------------------------------------------------

const MOCK_SEATS_WITH_EPITHETS = [
  { seat_id: 'gandalf',  display_name: 'Gandalf the Grey',  seat_index: 0 },
  { seat_id: 'aragorn',  display_name: 'Aragorn',           seat_index: 1 },
  { seat_id: 'frodo',    display_name: 'Frodo',             seat_index: 2 },
  { seat_id: 'elrond',   display_name: 'Elrond',            seat_index: 3 },
  { seat_id: 'boromir',  display_name: 'Boromir',           seat_index: 4 },
  { seat_id: 'legolas',  display_name: 'Legolas',           seat_index: 5 },
  { seat_id: 'gimli',    display_name: 'Gimli',             seat_index: 6 },
  { seat_id: 'sam',      display_name: 'Samwise',           seat_index: 7 },
  { seat_id: 'annatar',  display_name: 'Brannor',           seat_index: 8 },
];

const MOCK_START_RESPONSE = {
  match_id: 'test-multiword-01',
  scenario: {
    id: 'council-of-elrond',
    display_name: 'Council of Elrond',
    objective: 'What to do with the One Ring?',
    frame: 'The Council convenes at Imladris.',
    rounds_total: 3,
  },
  seats: MOCK_SEATS_WITH_EPITHETS,
  expel_uses_remaining: 2,
  current_round: 1,
  status: 'active',
};

function mockSSEBody(): string {
  const events = [
    `event: round_start\ndata: ${JSON.stringify({ round_no: 1, speakers: [{ seat_id: 'gandalf', display_name: 'Gandalf the Grey' }] })}\n\n`,
    `event: speech\ndata: ${JSON.stringify({ seat_id: 'gandalf', display_name: 'Gandalf the Grey', content: 'The Ring must be destroyed.', round_no: 1 })}\n\n`,
    `event: round_end\ndata: ${JSON.stringify({ round_no: 1, match_status: 'active' })}\n\n`,
  ];
  return events.join('');
}

function mockASKSSEBody(): string {
  const events = [
    `event: round_start\ndata: ${JSON.stringify({ round_no: 2, speakers: [{ seat_id: 'gandalf', display_name: 'Gandalf the Grey' }] })}\n\n`,
    `event: speech\ndata: ${JSON.stringify({ seat_id: 'gandalf', display_name: 'Gandalf the Grey', content: 'You ask well, young one.', round_no: 2, is_private: true })}\n\n`,
    `event: round_end\ndata: ${JSON.stringify({ round_no: 2, match_status: 'active' })}\n\n`,
  ];
  return events.join('');
}

async function setupMocks(page: Page) {
  let turnCount = 0;
  await page.route('**/api/match/start', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(MOCK_START_RESPONSE),
    }),
  );
  await page.route('**/api/match/turn', (route) => {
    turnCount++;
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: turnCount === 1 ? mockSSEBody() : mockASKSSEBody(),
    });
  });
  await page.route('**/api/meta', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
  );
}

async function enterMatch(page: Page) {
  await page.goto('/');
  await setupMocks(page);
  await page.getByRole('button', { name: /enter the council/i }).click();
  await expect(page.locator('#chat-input')).toBeVisible({ timeout: 10_000 });
  // Wait for the initial START round to complete so the input is active.
  await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 10_000 });
}

// ---------------------------------------------------------------------------
// 1. Regression — no epithet duplication in the ask echo
// ---------------------------------------------------------------------------

test('submitting /ask Gandalf the Grey <q> does not duplicate the epithet in the echo', async ({ page }) => {
  await enterMatch(page);
  const input = page.locator('#chat-input');
  await input.fill('/ask Gandalf the Grey what do you think of Brannor?');
  await input.press('Enter');

  // The input clears after submit.
  await expect(input).toHaveValue('');

  // The player echo turn should appear in the stream with the correct text.
  // It must NOT contain "the Grey the Grey".
  const echoTurn = page.locator('.speech-turn-player .speech-turn-body-cmd code');
  await expect(echoTurn).toBeVisible({ timeout: 3_000 });
  const echoText = await echoTurn.innerText();
  expect(echoText).not.toContain('the Grey the Grey');
  expect(echoText).toContain('Gandalf the Grey');
  expect(echoText).toContain('what do you think of Brannor?');
});

// ---------------------------------------------------------------------------
// 2. Single-token prefix still works (backward compat)
// ---------------------------------------------------------------------------

test('submitting /ask Gandalf <q> resolves to Gandalf the Grey without duplication', async ({ page }) => {
  await enterMatch(page);
  const input = page.locator('#chat-input');
  await input.fill('/ask Gandalf what do you think?');
  await input.press('Enter');
  await expect(input).toHaveValue('');

  const echoTurn = page.locator('.speech-turn-player .speech-turn-body-cmd code');
  await expect(echoTurn).toBeVisible({ timeout: 3_000 });
  const echoText = await echoTurn.innerText();
  expect(echoText).not.toContain('the Grey the Grey');
  // The resolved seat name appears exactly once in the echo.
  expect(echoText).toContain('Gandalf the Grey');
  expect(echoText).toContain('what do you think?');
});

// ---------------------------------------------------------------------------
// 3. Tab completion of partial multi-word name
// ---------------------------------------------------------------------------

test('Tab completion of "/ask Gandalf the" yields "/ask Gandalf the Grey "', async ({ page }) => {
  await enterMatch(page);
  const input = page.locator('#chat-input');
  await input.fill('/ask Gandalf the');
  await input.press('Tab');
  await expect(input).toHaveValue('/ask Gandalf the Grey ');
});

test('Tab completion of "/ask Gandalf" yields "/ask Gandalf the Grey "', async ({ page }) => {
  await enterMatch(page);
  const input = page.locator('#chat-input');
  await input.fill('/ask Gandalf');
  await input.press('Tab');
  await expect(input).toHaveValue('/ask Gandalf the Grey ');
});

// ---------------------------------------------------------------------------
// 4. Name chips shown while typing the second word of a multi-word name
// ---------------------------------------------------------------------------

test('typing /ask Gandalf the shows "Gandalf the Grey" suggestion chip', async ({ page }) => {
  await enterMatch(page);
  await page.locator('#chat-input').fill('/ask Gandalf the');
  await expect(
    page.locator('.slash-name-chip', { hasText: 'Gandalf the Grey' }),
  ).toBeVisible({ timeout: 2_000 });
});

// ---------------------------------------------------------------------------
// 5. No chips shown once the user is past the name (into the question)
// ---------------------------------------------------------------------------

test('no name chips shown when user has moved into the question body', async ({ page }) => {
  await enterMatch(page);
  // After the full name + space + question word, chips should be gone.
  await page.locator('#chat-input').fill('/ask Gandalf the Grey what');
  await expect(
    page.locator('.slash-name-chip'),
  ).toHaveCount(0, { timeout: 2_000 });
});
