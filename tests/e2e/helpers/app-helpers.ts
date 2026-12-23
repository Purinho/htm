import { expect, type Page } from '@playwright/test';

export type AppNavTab = 'DASHBOARD' | 'HALL_LIVE' | 'PLANS' | 'EXERCISES' | 'CLUB_ADMIN';

const SIDEBAR_LABELS: Record<AppNavTab, RegExp> = {
  DASHBOARD: /Trainings-Editor & Tag/i,
  HALL_LIVE: /Sporthallen-Modus \(Live\)/i,
  PLANS: /Mehrwochenplan \(Mesozyklus\)/i,
  EXERCISES: /Übungsdatenbank/i,
  CLUB_ADMIN: /Verein, Teams & Trainer/i,
};

const BOTTOM_NAV_LABELS: Record<AppNavTab, RegExp> = {
  DASHBOARD: /^Planer$/i,
  HALL_LIVE: /^Halle Live$/i,
  PLANS: /^Wochenplan$/i,
  EXERCISES: /^Übungen$/i,
  CLUB_ADMIN: /^Verein$/i,
};

/**
 * Clears localStorage before the app boots so every test starts with a clean demo club state.
 */
export async function resetAppWithTourOpen(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.localStorage.clear();
  });
}

/**
 * Pre-marks the UI configuration tour as completed with all features enabled (PRO)
 * so feature tests can jump straight into the app UI.
 */
export async function seedTourCompletedPro(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.localStorage.clear();
    const prefs = {
      version: 1,
      tourCompleted: true,
      activePreset: 'PRO',
      features: {
        hallLiveMode: true,
        multiWeekPlans: true,
        printExport: true,
        aiImport: true,
        tacticAnimation: true,
        advancedFilters: true,
        exerciseVariants: true,
        favorites: true,
        clubAdmin: true,
        backupExport: true,
      },
      updatedAt: new Date().toISOString(),
    };
    window.localStorage.setItem('handball_ui_preferences_v1', JSON.stringify(prefs));
  });
}

/**
 * Waits until the local Dexie demo database has seeded and the main shell is visible.
 */
export async function waitForAppReady(page: Page): Promise<void> {
  await expect(page.locator('header')).toBeVisible({ timeout: 12_000 });
}

/**
 * Dismisses the initial Einrichtungs-Assistent modal if it happens to be open.
 */
export async function skipTourIfOpen(page: Page): Promise<void> {
  const skipBtn = page.getByRole('button', { name: /Überspringen \(Alles aktiv\)/i });
  if (await skipBtn.isVisible({ timeout: 1_000 }).catch(() => false)) {
    await skipBtn.click();
    await expect(skipBtn).toBeHidden({ timeout: 5_000 });
  }
}

/**
 * Navigates to one of the 5 main tabs using the sidebar (lg+) or bottom navigation (<lg).
 */
export async function navigateToTab(page: Page, tab: AppNavTab): Promise<void> {
  const sidebar = page.locator('aside');
  const isDesktopLayout = await sidebar.isVisible().catch(() => false);
  if (isDesktopLayout) {
    await sidebar.getByRole('button', { name: SIDEBAR_LABELS[tab] }).click();
  } else {
    const bottomNav = page.locator('nav').last();
    await bottomNav.getByRole('button', { name: BOTTOM_NAV_LABELS[tab] }).click();
  }
}
