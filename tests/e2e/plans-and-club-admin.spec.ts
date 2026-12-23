import { expect, test } from '@playwright/test';
import {
  navigateToTab,
  seedTourCompletedPro,
  skipTourIfOpen,
  waitForAppReady,
} from './helpers/app-helpers';
import { assertNoLayoutIssues, trackRuntimeErrors } from './helpers/ui-guard';

test('multi-week plans and club/team administration work cleanly', async ({ page }) => {
  const tracker = trackRuntimeErrors(page);
  await seedTourCompletedPro(page);
  await page.goto('/');
  await waitForAppReady(page);
  await skipTourIfOpen(page);

  // ── PLANS: Multi-Week Plan Manager ──────────────────────────────────────────
  await navigateToTab(page, 'PLANS');
  const createPlanToggle = page.getByRole('button', {
    name: /Neuen Mehrwochenplan & Trainingstage generieren/i,
  });
  await expect(createPlanToggle).toBeVisible();
  await assertNoLayoutIssues(page, 'plans-overview');

  await createPlanToggle.click();
  await assertNoLayoutIssues(page, 'plans-create-form');

  const generateSubmitBtn = page.locator('form button[type="submit"]').first();
  if (await generateSubmitBtn.isVisible().catch(() => false)) {
    await generateSubmitBtn.click();
    await assertNoLayoutIssues(page, 'plans-after-generate');
  }

  // ── CLUB_ADMIN: Club, Teams & Coaches ───────────────────────────────────────
  await navigateToTab(page, 'CLUB_ADMIN');
  await expect(page.getByRole('button', { name: /Vereinsname speichern/i })).toBeVisible();
  await assertNoLayoutIssues(page, 'club-admin-overview');

  // Create a new team
  const teamNameInput = page.getByPlaceholder(/weibliche C-Jugend/i);
  await expect(teamNameInput).toBeVisible();
  await teamNameInput.fill('E2E Testmannschaft');

  const createTeamForm = teamNameInput.locator('xpath=ancestor::form');
  const ageGroupSelect = createTeamForm.locator('select').first();
  await ageGroupSelect.selectOption({ index: 1 });
  await createTeamForm.getByRole('button', { name: /Mannschaft anlegen/i }).click();

  await expect(page.locator('main').getByText('E2E Testmannschaft').first()).toBeVisible({
    timeout: 8_000,
  });
  await assertNoLayoutIssues(page, 'club-admin-after-team-create');

  tracker.assertClean();
});
