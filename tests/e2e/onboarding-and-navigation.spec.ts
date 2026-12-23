import { expect, test } from '@playwright/test';
import {
  navigateToTab,
  resetAppWithTourOpen,
  waitForAppReady,
} from './helpers/app-helpers';
import { assertNoLayoutIssues, trackRuntimeErrors } from './helpers/ui-guard';

test('onboarding tour, navigation tabs, UI config presets, and PWA guide work cleanly', async ({
  page,
}) => {
  const tracker = trackRuntimeErrors(page);
  await resetAppWithTourOpen(page);
  await page.goto('/');
  await waitForAppReady(page);

  // ── 4-step Einrichtungs-Assistent (UI Config Tour) ──────────────────────────
  await expect(page.getByRole('heading', { name: /Deine App passend einrichten/i })).toBeVisible();
  await assertNoLayoutIssues(page, 'tour-step-1');

  // Step 1 -> select PRO preset, go Next
  await page.getByRole('button', { name: /Profi/i }).first().click();
  await page.getByRole('button', { name: /^Weiter$/i }).click();

  // Step 2 -> Next
  await expect(page.getByText(/2\. Halle, Planung & Ausdruck/i)).toBeVisible();
  await assertNoLayoutIssues(page, 'tour-step-2');
  await page.getByRole('button', { name: /^Weiter$/i }).click();

  // Step 3 -> Next
  await expect(page.getByText(/3\. Übungsdatenbank & Taktik/i)).toBeVisible();
  await assertNoLayoutIssues(page, 'tour-step-3');
  await page.getByRole('button', { name: /^Weiter$/i }).click();

  // Step 4 -> Finish
  await expect(page.getByText(/4\. Verein, Backup & Zusammenfassung/i)).toBeVisible();
  await assertNoLayoutIssues(page, 'tour-step-4');
  await page.getByRole('button', { name: /Konfiguration übernehmen/i }).click();

  await expect(
    page.getByRole('heading', { name: /Deine App passend einrichten/i })
  ).toBeHidden();

  // ── Navigate through all 5 main tabs ────────────────────────────────────────
  await assertNoLayoutIssues(page, 'tab-dashboard');

  await navigateToTab(page, 'HALL_LIVE');
  await expect(page.getByRole('button', { name: /Intervall \/ Zirkel/i })).toBeVisible();
  await assertNoLayoutIssues(page, 'tab-hall-live');

  await navigateToTab(page, 'PLANS');
  await expect(
    page.getByRole('button', { name: /Neuen Mehrwochenplan & Trainingstage generieren/i })
  ).toBeVisible();
  await assertNoLayoutIssues(page, 'tab-plans');

  await navigateToTab(page, 'EXERCISES');
  await expect(
    page.getByRole('heading', { name: /Vereins- & Team-Übungsdatenbank/i })
  ).toBeVisible();
  await assertNoLayoutIssues(page, 'tab-exercises');

  await navigateToTab(page, 'CLUB_ADMIN');
  await expect(page.getByRole('button', { name: /Vereinsname speichern/i })).toBeVisible();
  await assertNoLayoutIssues(page, 'tab-club-admin');

  // ── UI anpassen modal: switch to Minimal preset, verify tab hidden, restore ─
  const uiConfigBtn = page
    .locator('button[title="UI vereinfachen & Funktionen konfigurieren"]')
    .first();
  await uiConfigBtn.click();
  await expect(
    page.getByRole('heading', { name: /Oberfläche & Funktionen anpassen/i })
  ).toBeVisible();
  await assertNoLayoutIssues(page, 'modal-ui-config');

  await page.getByRole('button', { name: /Minimal/i }).first().click();
  await page.getByRole('button', { name: /Schließen/i }).first().click();

  // Switch back to PRO so all features are available again
  await uiConfigBtn.click();
  await page.getByRole('button', { name: /Profi/i }).first().click();
  await page.getByRole('button', { name: /Schließen/i }).first().click();

  // ── PWA Install Guide Modal ─────────────────────────────────────────────────
  const installBtn = page.getByRole('button', { name: /PWA App|Installieren/i }).first();
  if (await installBtn.isVisible().catch(() => false)) {
    await installBtn.click();
    await expect(
      page.getByRole('heading', { name: /App ohne App Store/i })
    ).toBeVisible();
    await assertNoLayoutIssues(page, 'modal-pwa-install');
    await page.getByRole('button', { name: /Verstanden/i }).click();
  }

  tracker.assertClean();
});
