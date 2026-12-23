import { expect, test } from '@playwright/test';
import {
  navigateToTab,
  seedTourCompletedPro,
  skipTourIfOpen,
  waitForAppReady,
} from './helpers/app-helpers';
import { assertNoLayoutIssues, trackRuntimeErrors } from './helpers/ui-guard';

test('exercises catalog, filters, favorites, chalkboard, print, create, and AI JSON import', async ({
  page,
}) => {
  const tracker = trackRuntimeErrors(page);
  await seedTourCompletedPro(page);
  await page.goto('/');
  await waitForAppReady(page);
  await skipTourIfOpen(page);

  await navigateToTab(page, 'EXERCISES');
  await expect(
    page.getByRole('heading', { name: /Vereins- & Team-Übungsdatenbank/i })
  ).toBeVisible();
  await assertNoLayoutIssues(page, 'exercises-list');

  // ── Toggle favorite on first card and test search ───────────────────────────
  const firstFavBtn = page
    .locator('button[title="Als Favorit anheften"], button[title="Favorit entfernen"]')
    .first();
  await expect(firstFavBtn).toBeVisible();
  await firstFavBtn.click();

  const searchInput = page.getByPlaceholder(
    /Übung, Schwerpunkt, Ablauf oder Variante suchen/i
  );
  await searchInput.fill('Kreuz');
  await page.waitForTimeout(150);
  await searchInput.fill('');

  // ── Open first exercise detail (on mobile-landscape this opens slide-over) ──
  const firstCard = page.locator('[role="button"]').filter({ hasText: /Min ·/ }).first();
  await firstCard.click();

  const backToListBtn = page.getByRole('button', { name: /Zurück zur Liste/i });
  const isMobileSlideOver = await backToListBtn.isVisible({ timeout: 2_000 }).catch(() => false);
  await assertNoLayoutIssues(page, 'exercise-detail');

  // ── Full-screen chalkboard modal ────────────────────────────────────────────
  const fullscreenBtn = page.getByRole('button', { name: /Vollbild/i }).first();
  if (await fullscreenBtn.isVisible().catch(() => false)) {
    await fullscreenBtn.click();
    await assertNoLayoutIssues(page, 'modal-chalkboard');
    await page.keyboard.press('Escape');
  }

  // ── PDF / Drucken modal ─────────────────────────────────────────────────────
  const printBtn = page.getByRole('button', { name: /PDF \/ Drucken|^PDF$/i }).first();
  if (await printBtn.isVisible().catch(() => false)) {
    await printBtn.click();
    await assertNoLayoutIssues(page, 'modal-print-exercise');
    await page.keyboard.press('Escape');
    const closePrintBtn = page.getByRole('button', { name: /Schließen/i }).first();
    if (await closePrintBtn.isVisible({ timeout: 1_000 }).catch(() => false)) {
      await closePrintBtn.click();
    }
  }

  if (isMobileSlideOver && (await backToListBtn.isVisible().catch(() => false))) {
    await backToListBtn.click();
  }

  // ── Create a new exercise manually ──────────────────────────────────────────
  const newExerciseBtn = page.getByRole('button', { name: /^Neue Übung$/i }).first();
  await newExerciseBtn.click();
  const titleInput = page.getByPlaceholder(/Kreuzen RM-RL mit Kreiskooperation/i);
  await expect(titleInput).toBeVisible();
  await assertNoLayoutIssues(page, 'modal-exercise-editor');

  const createdTitle = 'E2E Testübung Konterlauf';
  await titleInput.fill(createdTitle);
  await page.getByPlaceholder(/Positionen, Hütchen, Gruppengröße/i).fill('2 Tore, 6 Hütchen');
  await page.getByPlaceholder(/1\. RL stößt auf die Nahtstelle/i).fill('1. Pass auf LA\n2. Sprint');
  await page.getByPlaceholder(/Tiefgang mit Wurfarm oben/i).fill('- Schneller erster Schritt');
  await page.getByRole('button', { name: /Übung in Datenbank speichern/i }).click();

  await expect(page.getByText(createdTitle).first()).toBeVisible({ timeout: 8_000 });

  // ── Close slide-over on mobile after save if open ───────────────────────────
  if (await backToListBtn.isVisible({ timeout: 1_000 }).catch(() => false)) {
    await backToListBtn.click();
  }

  // ── AI JSON Import modal: prompt tab + load sample JSON + import ────────────
  await page.getByRole('button', { name: /KI-JSON Import/i }).first().click();
  await expect(
    page.getByRole('button', { name: /Beispiel-KI-Übung laden/i })
  ).toBeVisible();
  await assertNoLayoutIssues(page, 'modal-ai-import');

  // Switch to prompt tab and back
  await page
    .getByRole('button', { name: /2\. KI-System-Prompt/i })
    .click();
  await page
    .getByRole('button', { name: /1\. KI-JSON einfügen/i })
    .click();

  await page.getByRole('button', { name: /Beispiel-KI-Übung laden/i }).click();
  const confirmImportBtn = page.getByRole('button', { name: /Übung.*importieren/i }).last();
  await expect(confirmImportBtn).toBeEnabled({ timeout: 5_000 });
  await confirmImportBtn.click();

  await expect(
    page.getByText(/Kreuzen RM-RL mit Sperre-Absetzen am Kreis gegen 6:0/i).first()
  ).toBeVisible({ timeout: 8_000 });

  tracker.assertClean();
});
