import { expect, test } from '@playwright/test';
import {
  navigateToTab,
  seedTourCompletedPro,
  skipTourIfOpen,
  waitForAppReady,
} from './helpers/app-helpers';
import { assertNoLayoutIssues, trackRuntimeErrors } from './helpers/ui-guard';

test('training session planner, templates modal, and hall live mode work cleanly', async ({
  page,
}) => {
  const tracker = trackRuntimeErrors(page);
  await seedTourCompletedPro(page);
  await page.goto('/');
  await waitForAppReady(page);
  await skipTourIfOpen(page);

  // ── DASHBOARD: Training Session Planner ─────────────────────────────────────
  await assertNoLayoutIssues(page, 'planner-initial');

  // Open template manager modal
  const templatesBtn = page.getByRole('button', { name: /Vorlagen \(\d+\)/i }).first();
  await expect(templatesBtn).toBeVisible();
  await templatesBtn.click();
  await assertNoLayoutIssues(page, 'modal-template-manager');
  await page.keyboard.press('Escape');

  // Open print modal from planner if visible
  const printSessionBtn = page.getByRole('button', { name: /Drucken \/ PDF/i }).first();
  if (await printSessionBtn.isVisible().catch(() => false)) {
    await printSessionBtn.click();
    await assertNoLayoutIssues(page, 'modal-print-session');
    const closePrintBtn = page.getByRole('button', { name: /Schließen/i }).first();
    if (await closePrintBtn.isVisible({ timeout: 1_500 }).catch(() => false)) {
      await closePrintBtn.click();
    } else {
      await page.keyboard.press('Escape');
    }
  }

  // Open inline new session form and cancel/verify
  const newSessionBtn = page
    .getByRole('button', { name: /Neues Training \(aus Vorlage\)/i })
    .first();
  if (await newSessionBtn.isVisible().catch(() => false)) {
    await newSessionBtn.click();
    await assertNoLayoutIssues(page, 'planner-new-session-form');
    const cancelBtn = page.getByRole('button', { name: /Abbrechen/i }).first();
    if (await cancelBtn.isVisible().catch(() => false)) {
      await cancelBtn.click();
    }
  }

  // ── HALL_LIVE: Live timer, interval mode, packing list, scoreboard ──────────
  await navigateToTab(page, 'HALL_LIVE');
  await expect(page.getByRole('button', { name: /Intervall \/ Zirkel/i })).toBeVisible();
  await assertNoLayoutIssues(page, 'hall-live-section');

  // Switch to interval / circuit timer
  await page.getByRole('button', { name: /Intervall \/ Zirkel/i }).click();
  await expect(page.getByRole('button', { name: /Intervall Start/i })).toBeVisible();
  await assertNoLayoutIssues(page, 'hall-live-interval');

  // Toggle packing list
  const packingListBtn = page
    .getByRole('button', { name: /Geräteraum-Packliste/i })
    .first();
  if (await packingListBtn.isVisible().catch(() => false)) {
    await packingListBtn.click();
    await assertNoLayoutIssues(page, 'hall-live-packing-list');
    await packingListBtn.click();
  }

  // Toggle scoreboard
  const scoreboardBtn = page
    .getByRole('button', { name: /Punktestand|Spielstand|Score/i })
    .first();
  if (await scoreboardBtn.isVisible().catch(() => false)) {
    await scoreboardBtn.click();
    await assertNoLayoutIssues(page, 'hall-live-scoreboard');
  }

  // Open chalkboard from Hall Live if visible
  const chalkboardBtn = page
    .getByRole('button', { name: /Vollbild & Live-Zeichenstift/i })
    .first();
  if (await chalkboardBtn.isVisible().catch(() => false)) {
    await chalkboardBtn.click();
    await assertNoLayoutIssues(page, 'hall-live-chalkboard');
    await page.keyboard.press('Escape');
  }

  tracker.assertClean();
});
