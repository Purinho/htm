import fs from 'node:fs';
import path from 'node:path';
import type {
  FullConfig,
  FullResult,
  Reporter,
  TestCase,
  TestResult,
} from '@playwright/test/reporter';

const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*m`, 'g');

interface SummaryEntry {
  project: string;
  test: string;
  status: TestResult['status'];
  durationMs: number;
  error?: string;
  screenshot?: string;
}

class CompactReporter implements Reporter {
  private entries: SummaryEntry[] = [];
  private outputDir = 'test-results';

  onBegin(config: FullConfig): void {
    this.outputDir = config.projects[0]?.outputDir ?? 'test-results';
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const project = test.parent.project()?.name ?? 'default';
    const screenshot = result.attachments.find((a) =>
      a.contentType.startsWith('image/')
    )?.path;
    const rawError = result.error?.message;
    const cleanError = rawError
      ? rawError
          .replace(ANSI_ESCAPE_RE, '')
          .split('\n')
          .slice(0, 6)
          .join(' | ')
          .slice(0, 360)
      : undefined;

    this.entries.push({
      project,
      test: test.titlePath().slice(2).join(' > '),
      status: result.status,
      durationMs: result.duration,
      ...(cleanError ? { error: cleanError } : {}),
      ...(screenshot ? { screenshot } : {}),
    });
  }

  onEnd(result: FullResult): void {
    const passed = this.entries.filter((e) => e.status === 'passed').length;
    const failed = this.entries.filter(
      (e) => e.status !== 'passed' && e.status !== 'skipped'
    ).length;
    const skipped = this.entries.filter((e) => e.status === 'skipped').length;

    fs.mkdirSync(this.outputDir, { recursive: true });
    const summaryPath = path.join(this.outputDir, 'summary.json');
    fs.writeFileSync(
      summaryPath,
      JSON.stringify(
        {
          overall: result.status,
          passed,
          failed,
          skipped,
          durationMs: Math.round(result.duration),
          failures: this.entries.filter(
            (e) => e.status !== 'passed' && e.status !== 'skipped'
          ),
        },
        null,
        2
      ),
      'utf8'
    );

    const lines = [
      `E2E ${result.status.toUpperCase()} | passed=${passed} failed=${failed} skipped=${skipped} | ${Math.round(result.duration)}ms`,
    ];
    for (const f of this.entries) {
      if (f.status === 'passed' || f.status === 'skipped') continue;
      lines.push(`FAIL [${f.project}] ${f.test}`);
      if (f.error) lines.push(`  error: ${f.error}`);
      if (f.screenshot) lines.push(`  screenshot: ${f.screenshot}`);
    }
    process.stdout.write(`${lines.join('\n')}\n`);
  }
}

export default CompactReporter;
