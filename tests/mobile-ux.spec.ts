/* @scry.entry
id: code.arena-mobile-ux-tests~b4c5d6e7
kind: code
status: active
weight: 0.7
tags:
  - "scope:arena-ui-worker"
  - "topic:test"
  - "playwright"
  - "mobile"
  - "send-button"
  - "name-suggestions"
  - "first-match-help"
  - "saurons-arena"
summary: >
  Playwright tests for arena mobile UX (2026-12-09). Covers:
  (1) send button — tapping it submits a command on mobile;
  (2) name suggestion chips — typing /ask gan shows Gandalf as
  a chip; tapping completes the name; Tab still works on desktop;
  (3) first-match help — first visit shows /help automatically;
  second match does not; /help still works. Mocks /api/match/start
  and /api/match/turn so no live backend is needed.
  Also: arena mobile tests, send button test, name chip test,
  first visit help test, playwright mobile viewport.
rationale: >
  Directive 2026-12-09 from originator: Playwright mobile tests
  required as acceptance criteria for the mobile UX work.
applies: "running arena mobile tests, verifying send button, verifying name suggestions"
seeded_questions:
  - "How do I test the send button?"
  - "How do I test name suggestions?"
  - "arena mobile playwright test"
  - "first match help test"
@scry.entry.end */

import { test, expect, type Page } from '@playwright/test';

// ---------------------------------------------------------------------------
// Mock helpers — intercept API calls so tests are hermetic
// ---------------------------------------------------------------------------

const MOCK_SEATS = [
  { seat_id: 'gandalf', display_name: 'Gandalf', seat_index: 0 },
  { seat_id: 'aragorn', display_name: 'Aragorn', seat_index: 1 },
  { seat_id: 'frodo',   display_name: 'Frodo',   seat_index: 2 },
  { seat_id: 'elrond',  display_name: 'Elrond',  seat_index: 3 },
  { seat_id: 'boromir', display_name: 'Boromir', seat_index: 4 },
  { seat_id: 'legolas', display_name: 'Legolas', seat_index: 5 },
  { seat_id: 'gimli',   display_name: 'Gimli',   seat_index: 6 },
  { seat_id: 'sam',     display_name: 'Samwise', seat_index: 7 },
  { seat_id: 'annatar', display_name: 'Mírion',  seat_index: 8 },
];

const MOCK_START_RESPONSE = {
  match_id: 'test-match-01',
  scenario: {
    id: 'council-of-elrond',
    display_name: 'Council of Elrond',
    objective: 'What to do with the One Ring?',
    frame: 'The Council convenes at Imladris.',
    rounds_total: 3,
  },
  seats: MOCK_SEATS,
  expel_uses_remaining: 2,
  current_round: 1,
  status: 'active',
};

// SSE body for a minimal round_start + speech + round_end sequence.
function mockSSEBody(seatId: string, displayName: string): string {
  const events = [
    `event: round_start\ndata: ${JSON.stringify({ round_no: 1, speakers: [{ seat_id: seatId, display_name: displayName }] })}\n\n`,
    `event: speech\ndata: ${JSON.stringify({ seat_id: seatId, display_name: displayName, content: 'The Ring must be destroyed.', round_no: 1 })}\n\n`,
    `event: round_end\ndata: ${JSON.stringify({ round_no: 1, match_status: 'active' })}\n\n`,
  ];
  return events.join('');
}

async function setupMocks(page: Page) {
  await page.route('**/api/match/start', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(MOCK_START_RESPONSE),
    }),
  );
  await page.route('**/api/match/turn', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: mockSSEBody('gandalf', 'Gandalf'),
    }),
  );
  await page.route('**/api/meta', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
  );
}

// Enter a match from the lobby.
async function enterMatch(page: Page) {
  await page.goto('/');
  await setupMocks(page);
  await page.getByRole('button', { name: /enter the council/i }).click();
  // Wait for the input to appear (match phase is active).
  await expect(page.locator('#chat-input')).toBeVisible({ timeout: 10_000 });
}

// ---------------------------------------------------------------------------
// 1. Send button — tap submits a command
// ---------------------------------------------------------------------------

test('send button is visible and submits the command', async ({ page }) => {
  await enterMatch(page);

  const input = page.locator('#chat-input');
  const sendBtn = page.getByRole('button', { name: /send command/i });

  // Button exists.
  await expect(sendBtn).toBeVisible();

  // Type a command and tap the send button.
  await input.fill('/help');
  await sendBtn.tap();

  // The /help overlay should open — that's how App.tsx handles ParseResult
  // of kind 'help'.
  await expect(page.locator('.help-overlay')).toBeVisible({ timeout: 3_000 });
});

test('send button tap target is at least 44×44 px', async ({ page }) => {
  await enterMatch(page);
  const sendBtn = page.getByRole('button', { name: /send command/i });
  const box = await sendBtn.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
});

// ---------------------------------------------------------------------------
// 2. Name suggestion chips — tap completes the name
// ---------------------------------------------------------------------------

test('typing /ask gan shows Gandalf suggestion chip', async ({ page }) => {
  await enterMatch(page);

  const input = page.locator('#chat-input');
  await input.fill('/ask gan');

  // Gandalf chip should appear.
  await expect(page.locator('.slash-name-chip', { hasText: 'Gandalf' })).toBeVisible({
    timeout: 2_000,
  });
});

test('tapping name chip completes the name in the input', async ({ page }) => {
  await enterMatch(page);

  const input = page.locator('#chat-input');
  await input.fill('/ask gan');

  const chip = page.locator('.slash-name-chip', { hasText: 'Gandalf' });
  await expect(chip).toBeVisible({ timeout: 2_000 });
  await chip.tap();

  // Input should now contain "/ask Gandalf " (trailing space for question).
  await expect(input).toHaveValue(/^\/ask Gandalf /);
});

test('Tab still completes the name on desktop', async ({ page }) => {
  await enterMatch(page);

  const input = page.locator('#chat-input');
  await input.fill('/ask gan');
  await input.press('Tab');

  // Input should be completed to "/ask Gandalf ".
  await expect(input).toHaveValue(/^\/ask Gandalf /);
});

test('no chips shown when typing /say (no name arg)', async ({ page }) => {
  await enterMatch(page);

  const input = page.locator('#chat-input');
  await input.fill('/say the Ring must be destroyed');

  await expect(page.locator('.slash-name-chip').first()).toBeHidden();
});

// ---------------------------------------------------------------------------
// 3. First-match auto-help
// ---------------------------------------------------------------------------

test('first match shows /help overlay automatically', async ({ page }) => {
  // Clear localStorage so this is treated as a first visit.
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await setupMocks(page);

  await page.getByRole('button', { name: /enter the council/i }).click();

  // The help overlay should open automatically.
  await expect(page.locator('.help-overlay')).toBeVisible({ timeout: 10_000 });
});

test('second match does not show /help automatically', async ({ page }) => {
  // Simulate having already played once.
  await page.goto('/');
  await page.evaluate(() =>
    localStorage.setItem('sauronsarena.first_match_helped', '1'),
  );
  await setupMocks(page);

  await page.getByRole('button', { name: /enter the council/i }).click();
  // Wait for the input to be ready.
  await expect(page.locator('#chat-input')).toBeVisible({ timeout: 10_000 });

  // The help overlay must NOT be shown automatically.
  await expect(page.locator('.help-overlay')).toBeHidden();
});

test('/help still opens the overlay after first match', async ({ page }) => {
  // Simulate having already played once.
  await page.goto('/');
  await page.evaluate(() =>
    localStorage.setItem('sauronsarena.first_match_helped', '1'),
  );
  await setupMocks(page);

  await page.getByRole('button', { name: /enter the council/i }).click();
  await expect(page.locator('#chat-input')).toBeVisible({ timeout: 10_000 });

  // Type /help manually.
  await page.locator('#chat-input').fill('/help');
  await page.locator('#chat-input').press('Enter');

  await expect(page.locator('.help-overlay')).toBeVisible({ timeout: 3_000 });
});

// ---------------------------------------------------------------------------
// 4. iOS input zoom guard — all form controls >= 16px
// ---------------------------------------------------------------------------

test('all visible form controls have font-size >= 16px (no iOS zoom)', async ({
  page,
}) => {
  await enterMatch(page);

  const inputs = page.locator('input, textarea, select');
  const count = await inputs.count();
  for (let i = 0; i < count; i++) {
    const el = inputs.nth(i);
    if (!(await el.isVisible())) continue;
    const fontSize = await el.evaluate(
      (node) =>
        parseFloat(getComputedStyle(node as HTMLElement).fontSize),
    );
    expect(fontSize, `form control at index ${i} has font-size ${fontSize}px`).toBeGreaterThanOrEqual(16);
  }
});
