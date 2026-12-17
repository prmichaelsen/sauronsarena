/* @scry.entry
id: code.arena-sample-playthrough-tests~4a7c1e52
kind: code
status: active
weight: 0.7
tags:
  - "scope:arena-ui-worker"
  - "topic:test"
  - "playwright"
  - "saurons-arena"
  - "sample-playthrough"
  - "demo-page"
summary: >
  Playwright tests for the public /sample page (council playthrough demo)
  and its home page link. Checks the home page shows "See a sample
  playthrough" linking to /sample, /sample renders the council replay
  with a link back to /, and neither page overflows horizontally.
  Also: sample playthrough test, /sample route, demo page link,
  council playthrough live page, no horizontal overflow, arena home link.
rationale: >
  Directive 2026-12-17: put the approved council playthrough on the live
  site behind a "See a sample playthrough" link; phone shape must not
  overflow.
applies: "changing the home page lobby, editing public/sample/index.html, deploying sauronsarena.com"
seeded_questions:
  - "Is the sample playthrough link on the arena home page?"
  - "arena /sample page test"
@scry.entry.end */

import { test, expect } from '@playwright/test';

test('home shows the sample playthrough link and it opens /sample', async ({ page }) => {
  await page.goto('/');
  const link = page.getByRole('link', { name: 'See a sample playthrough' });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', '/sample/');
  await link.click();
  await expect(page).toHaveURL(/\/sample\/?$/);
  await expect(page.locator('.chatroom-title')).toHaveText('The Council of Elrond');
});

test('home page does not overflow horizontally with the link', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'See a sample playthrough' })).toBeVisible();
  const { sw, iw } = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
  }));
  expect(sw).toBeLessThanOrEqual(iw);
});

test('/sample replays the council and links back home without overflow', async ({ page }) => {
  await page.goto('/sample/');
  await expect(page.locator('.chatroom-title')).toHaveText('The Council of Elrond');
  // replay produces chat turns
  await expect(page.locator('.speech-turn').first()).toBeVisible({ timeout: 15_000 });
  const { sw, iw } = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
  }));
  expect(sw).toBeLessThanOrEqual(iw);
  const back = page.getByRole('link', { name: /Back to Sauron's Arena/ });
  await expect(back).toBeVisible();
  await back.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('link', { name: 'See a sample playthrough' })).toBeVisible();
});
