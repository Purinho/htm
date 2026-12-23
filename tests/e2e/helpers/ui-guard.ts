import { expect, type Page } from '@playwright/test';

export interface RuntimeErrorTracker {
  errors: string[];
  assertClean(): void;
}

/**
 * Tracks console errors, uncaught page errors, and failed HTTP requests (4xx/5xx).
 * Call before navigating to the page.
 */
export function trackRuntimeErrors(page: Page): RuntimeErrorTracker {
  const errors: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push(`console.error: ${msg.text()}`);
    }
  });
  page.on('pageerror', (err) => {
    errors.push(`pageerror: ${err.message}`);
  });
  page.on('response', (res) => {
    if (res.status() >= 400) {
      errors.push(`http ${res.status()}: ${res.url()}`);
    }
  });

  return {
    errors,
    assertClean(): void {
      expect(errors, `Runtime errors detected:\n${errors.join('\n')}`).toEqual([]);
    },
  };
}

/**
 * Programmatic layout checks that replace inspecting screenshots on every step.
 * Checks horizontal overflow and broken images across the active viewport.
 */
export async function assertNoLayoutIssues(page: Page, stepName: string): Promise<void> {
  const issues = await page.evaluate(() => {
    const found: string[] = [];
    const overflowX = document.documentElement.scrollWidth - window.innerWidth;
    if (overflowX > 2) {
      const offenders = Array.from(document.querySelectorAll('*'))
        .filter((el) => {
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') return false;
          if (el.closest('.overflow-x-auto')) return false;
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.right > window.innerWidth + 2;
        })
        .slice(0, 5)
        .map((el) => {
          const rect = el.getBoundingClientRect();
          const cls = typeof el.className === 'string' ? el.className.slice(0, 60) : '';
          return `${el.tagName}(right=${Math.round(rect.right)} class="${cls}")`;
        });
      found.push(
        `horizontal overflow: scrollWidth=${document.documentElement.scrollWidth} innerWidth=${window.innerWidth} | offenders=${offenders.join(', ')}`
      );
    }

    const images = Array.from(document.querySelectorAll('img'));
    for (const img of images) {
      const style = window.getComputedStyle(img);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      if (img.complete && img.naturalWidth === 0) {
        found.push(`broken image: ${img.getAttribute('src') ?? '(no src)'}`);
      }
    }

    return found;
  });

  expect(issues, `Layout issues at "${stepName}":\n${issues.join('\n')}`).toEqual([]);
}
