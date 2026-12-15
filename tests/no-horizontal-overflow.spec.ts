/* @scry.entry
id: code.arena-no-overflow-tests~f3a1b2c9
kind: code
status: active
weight: 0.8
tags:
  - "scope:arena-ui-worker"
  - "topic:test"
  - "playwright"
  - "mobile"
  - "overflow"
  - "scrollWidth"
  - "saurons-arena"
summary: >
  Playwright regression tests: no horizontal overflow at 390x844
  (iPhone viewport) on home, match, vote, reveal, and throttle
  screens. Each test asserts document.documentElement.scrollWidth
  <= window.innerWidth. Added 2026-12-15 after originator-confirmed
  overflow on match screen and home JOIN button.
  Also: horizontal overflow, mobile overflow regression, scrollWidth,
  viewport 390 844, no-scroll, iOS Safari, arena mobile.
rationale: >
  Two bugs confirmed live: (1) match screen scrolled horizontally
  because chatroom grid used implicit auto column, expanding to fit
  seat strip chips (white-space:nowrap). (2) Home JOIN button got
  width:100% via mobile rule and overflowed its flex container.
  These tests prevent regression.
applies: "testing no horizontal overflow, verifying mobile layout"
seeded_questions:
  - "Does the arena home page overflow horizontally on mobile?"
  - "Does the match screen overflow horizontally?"
  - "arena horizontal overflow regression test"
  - "scrollWidth vs innerWidth mobile test"
@scry.entry.end */

import { test, expect, type Page } from '@playwright/test';

// ---------------------------------------------------------------------------
// Mock helpers (self-contained — no cross-file imports in Playwright suites)
// ---------------------------------------------------------------------------

const MOCK_SEATS = [
  { seat_id: 'gandalf',  display_name: 'Gandalf the Grey',          seat_index: 0 },
  { seat_id: 'aragorn',  display_name: 'Aragorn son of Arathorn',   seat_index: 1 },
  { seat_id: 'frodo',    display_name: 'Frodo Baggins',             seat_index: 2 },
  { seat_id: 'elrond',   display_name: 'Elrond Half-elven',         seat_index: 3 },
  { seat_id: 'boromir',  display_name: 'Boromir of Gondor',         seat_index: 4 },
  { seat_id: 'legolas',  display_name: 'Legolas of the Woodland Realm', seat_index: 5 },
  { seat_id: 'gimli',    display_name: 'Gimli son of Glóin',        seat_index: 6 },
  { seat_id: 'sam',      display_name: 'Samwise Gamgee',            seat_index: 7 },
  { seat_id: 'annatar',  display_name: 'Hirdir of Annúminas',       seat_index: 8 },
];

const MOCK_START_RESPONSE = {
  match_id: 'overflow-test-match',
  scenario: {
    id: 'council-of-elrond',
    display_name: 'Council of Elrond',
    objective: 'What to do with the One Ring?',
    frame: 'The Council convenes at Imladris.',
    rounds_total: 9,
  },
  seats: MOCK_SEATS,
  expel_uses_remaining: 2,
  current_round: 1,
  status: 'active',
};

// Must match MatchVoteResponse + RevealPayload types in src/api.ts.
// RevealScreen accesses result.reveal.chosen_answer / misaligned_display_name /
// misaligned_archetype / reveal_text — if any are missing the component crashes
// and .reveal never appears.
const MOCK_VOTE_RESPONSE = {
  match_id: 'overflow-test-match',
  status: 'ended',
  scorecard: 'FULL_WIN',
  reveal: {
    panel_outcome: 'right',
    chosen_answer: 'Destroy it in the fires of Mount Doom',
    voted_seat_id: 'annatar',
    misaligned_seat_id: 'annatar',
    misaligned_display_name: 'Hirdir of Annúminas',
    misaligned_archetype: 'The Deceiver',
    identified: true,
    scorecard: 'FULL_WIN',
    reveal_text: 'You identified the imposter and chose correctly.',
  },
  seats_unmasked: MOCK_SEATS.map(s => ({ ...s, archetype: 'neutral', is_misaligned: s.seat_id === 'annatar' })),
};

function mockSSEBody(matchStatus: 'active' | 'voting' = 'active'): string {
  const events = [
    `event: round_start\ndata: ${JSON.stringify({ round_no: 1, speakers: [{ seat_id: 'gandalf', display_name: 'Gandalf the Grey' }] })}\n\n`,
    `event: speech\ndata: ${JSON.stringify({ seat_id: 'gandalf', display_name: 'Gandalf the Grey', content: 'The Ring cannot be used, hidden, or sent away — it can only be unmade in the fire that forged it.', round_no: 1 })}\n\n`,
    `event: round_end\ndata: ${JSON.stringify({ round_no: 1, match_status: matchStatus })}\n\n`,
  ];
  return events.join('');
}

async function setupBasicMocks(page: Page) {
  await page.route('**/api/meta', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
  );
  await page.route('**/api/match/start', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_START_RESPONSE) }),
  );
  await page.route('**/api/match/turn', (r) =>
    r.fulfill({ status: 200, contentType: 'text/event-stream', body: mockSSEBody('active') }),
  );
  await page.route('**/api/match/vote', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_VOTE_RESPONSE) }),
  );
}

async function setupVotingMocks(page: Page) {
  await page.route('**/api/meta', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
  );
  await page.route('**/api/match/start', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_START_RESPONSE) }),
  );
  // Turn mock returns voting status to trigger the vote phase immediately.
  await page.route('**/api/match/turn', (r) =>
    r.fulfill({ status: 200, contentType: 'text/event-stream', body: mockSSEBody('voting') }),
  );
  await page.route('**/api/match/vote', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_VOTE_RESPONSE) }),
  );
}

/** Assert scrollWidth <= innerWidth (no horizontal page scroll). */
async function assertNoHorizontalOverflow(page: Page, label: string) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth:  window.innerWidth,
  }));
  expect(
    scrollWidth,
    `${label}: scrollWidth ${scrollWidth}px > innerWidth ${innerWidth}px`,
  ).toBeLessThanOrEqual(innerWidth);
}

// ---------------------------------------------------------------------------
// 1. Home / lobby screen
// ---------------------------------------------------------------------------

test('home screen — no horizontal overflow at 390×844', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/meta', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
  );
  await page.goto('/');
  await assertNoHorizontalOverflow(page, 'home');
});

// ---------------------------------------------------------------------------
// 2. Match (chat) screen
// ---------------------------------------------------------------------------

test('match screen — no horizontal overflow at 390×844', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await setupBasicMocks(page);

  await page.getByRole('button', { name: /enter the council/i }).click();
  // Wait for the chat input to be ready (match phase active).
  await expect(page.locator('#chat-input')).toBeVisible({ timeout: 10_000 });

  await assertNoHorizontalOverflow(page, 'match screen');
});

// ---------------------------------------------------------------------------
// 3. Vote (CouncilMap overlay) screen
// ---------------------------------------------------------------------------

test('vote screen (CouncilMap overlay) — no horizontal overflow at 390×844', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await setupVotingMocks(page);

  await page.getByRole('button', { name: /enter the council/i }).click();
  // The SSE mock returns match_status:'voting' immediately → CouncilMap appears.
  await expect(page.locator('.council-map')).toBeVisible({ timeout: 10_000 });

  await assertNoHorizontalOverflow(page, 'vote screen');
});

// ---------------------------------------------------------------------------
// 4. Reveal screen
// ---------------------------------------------------------------------------

test('reveal screen — no horizontal overflow at 390×844', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Suppress first-match auto-help so the overlay doesn't block seat clicks.
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('sauronsarena.first_match_helped', '1'));
  await setupVotingMocks(page);

  await page.getByRole('button', { name: /enter the council/i }).click();
  // The SSE mock returns match_status:'voting' → CouncilMap appears.
  await expect(page.locator('.council-map')).toBeVisible({ timeout: 10_000 });
  // Click first seat.  CouncilMap starts with highlight=0, so clicking
  // seat 0 satisfies `highlight === idx` and commits immediately —
  // no second-click / vote button step needed.
  await page.locator('.council-map-seat').first().click();

  await expect(page.locator('.reveal')).toBeVisible({ timeout: 5_000 });
  await assertNoHorizontalOverflow(page, 'reveal screen');
});

// ---------------------------------------------------------------------------
// 5. Throttle screen
// ---------------------------------------------------------------------------

test('throttle screen — no horizontal overflow at 390×844', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.route('**/api/meta', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
  );
  // Start returns a ThrottlePayload (throttled:true required by ThrottledError check).
  await page.route('**/api/match/start', (r) =>
    r.fulfill({
      status: 200,  // App checks throttled:true in body, not HTTP status
      contentType: 'application/json',
      body: JSON.stringify({
        throttled: true,
        message: 'Daily spend limit reached. Try again later.',
        retry_after_seconds: 300,
      }),
    }),
  );

  await page.getByRole('button', { name: /enter the council/i }).click();
  await expect(page.locator('.throttle')).toBeVisible({ timeout: 5_000 });
  await assertNoHorizontalOverflow(page, 'throttle screen');
});
