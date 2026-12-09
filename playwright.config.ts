/* @scry.entry
id: code.arena-playwright-config~a1b2c3d4
kind: code
status: active
weight: 0.6
tags:
  - "scope:arena-ui-worker"
  - "topic:test"
  - "playwright"
  - "mobile"
  - "saurons-arena"
summary: >
  Playwright configuration for Sauron's Arena mobile + UX tests.
  Runs against vite preview (dist/) so the tests are build-
  verified, not just source-verified. Covers iPhone 14 and
  Pixel 7 viewports. Also: playwright config, mobile viewport test,
  arena test suite.
rationale: >
  Directive 2026-12-09: Playwright mobile-viewport tests for send
  button and name completion. Config runs against `vite preview`
  so no live backend credentials are needed.
applies: "running arena mobile tests"
seeded_questions:
  - "How do I run the arena mobile tests?"
  - "arena playwright config"
@scry.entry.end */

import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 30_000,
  retries: 1,

  // Start `vite preview` before the tests run, serve the pre-built dist/.
  webServer: {
    command: 'npm run preview -- --port 4173',
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 15_000,
  },

  use: {
    baseURL: 'http://localhost:4173',
    headless: true,
    trace: 'on-first-retry',
  },

  projects: [
    {
      name: 'iPhone 14',
      use: { ...devices['iPhone 14'] },
    },
    {
      name: 'Pixel 7',
      use: { ...devices['Pixel 7'] },
    },
  ],
});
