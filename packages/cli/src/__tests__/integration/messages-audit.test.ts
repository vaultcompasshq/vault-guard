import * as fs from 'fs';
import * as path from 'path';
import { scanCommand } from '../../commands/scan';
import { fixCommand } from '../../commands/fix';
import { capture, git, initRepo, tmpDir, write } from './git-fixture';

/**
 * Messages the 2026-12-09 audit (section 4) found wrong or misleading. Each
 * test pins the text a user reads; no exit status and no JSON key changes
 * here.
 *
 * Secret-shaped values are assembled from fragments at run time so no
 * real-looking credential sits in the repository.
 */

const VENDOR_KEY = ['sk-ant-', 'api03-', 'Zg7kP2mQxN4RvT8wYhLs6FjEbDcA9uKp'].join('');
const leakLine = `const k = ${JSON.stringify(VENDOR_KEY)};\n`;

describe('messages from the 2026-12-09 audit, section 4', () => {
  const originalCwd = process.cwd();
  let dir: string;

  beforeEach(() => {
    dir = tmpDir('vg-msg-audit-');
    process.chdir(dir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('(a) a plain scan does not say a commit was blocked', () => {
    it('a directory scan that fails says the scan failed, and names no commit', async () => {
      write(dir, 'prod.ts', leakLine);

      const r = await capture(() => scanCommand('.', 'text'));

      expect(r.code).toBe(1);
      expect(r.log).toContain('❌ BLOCKED: Scan failed -- remove the secrets listed above, then scan again');
      expect(r.log).not.toMatch(/commit/i);
    });

    it('a --staged scan, which is what the hook runs, keeps the commit wording', async () => {
      initRepo(dir);
      write(dir, 'prod.ts', leakLine);
      git(dir, ['add', 'prod.ts']);

      const r = await capture(() => scanCommand('.', 'text', true));

      expect(r.code).toBe(1);
      expect(r.log).toContain('❌ BLOCKED: Commit blocked -- remove secrets before pushing');
      expect(r.log).not.toContain('Scan failed');
    });
  });

  describe('(b) the warning hint names a flag the scan command accepts', () => {
    it('points to --format json, not --json', async () => {
      // An inline directive is a suppression the run reports as a diagnostic.
      write(dir, 'prod.ts', `const k = ${JSON.stringify(VENDOR_KEY)}; // vault-guard: ignore-line\n`);

      const r = await capture(() => scanCommand('.', 'text'));

      expect(r.code).toBe(0);
      expect(r.err).toContain('1 warning(s) -- run with --format json for details');
      expect(r.err).not.toContain('run with --json');
    });
  });

  describe('(c) fix prints no success line after a path it could not find', () => {
    it('a single missing file: the error, then "nothing was checked", never "All files clean"', async () => {
      const r = await capture(() => fixCommand(['cfg.js']));

      expect(r.err).toContain('File not found: cfg.js');
      expect(r.log).not.toContain('All files clean');
      expect(r.log).toContain('Nothing was checked: the file named was not found.');
      // Exit status unchanged in this patch.
      expect(r.code).toBe(0);
    });

    it('one clean file and one missing: says what was and was not checked', async () => {
      write(dir, 'ok.ts', 'export const x = 1;\n');

      const r = await capture(() => fixCommand(['ok.ts', 'missing.ts']));

      expect(r.log).not.toContain('All files clean');
      expect(r.log).toContain('No secrets in the 1 file(s) that exist; 1 path(s) not found and not checked.');
      expect(r.code).toBe(0);
    });

    it('a file with a secret and one missing: the summary says what was and was not checked', async () => {
      write(dir, 'prod.ts', leakLine);

      const r = await capture(() => fixCommand(['prod.ts', 'missing.ts']));

      expect(r.err).toContain('File not found: missing.ts');
      expect(r.log).toContain('Files with secrets: 1');
      expect(r.log).toContain('1 file(s) checked; 1 path(s) not found and not checked.');
      expect(r.code).toBe(1);
    });

    it('every file present and clean still says all files clean', async () => {
      write(dir, 'ok.ts', 'export const x = 1;\n');

      const r = await capture(() => fixCommand(['ok.ts']));

      expect(r.log).toContain('All files clean');
      expect(r.code).toBe(0);
    });
  });

  describe('(d) summary.files and run.files_scanned count different things', () => {
    it('summary.files is the number of files with findings, run.files_scanned the number scanned', async () => {
      write(dir, 'prod.ts', leakLine);
      write(dir, 'a.ts', 'export const a = 1;\n');
      write(dir, path.join('b', 'b.ts'), 'export const b = 2;\n');

      const r = await capture(() => scanCommand('.', 'json'));
      const doc = JSON.parse(r.stdout) as {
        summary: { files: number; secrets: number };
        run: { files_scanned: number };
        results: unknown[];
      };

      expect(doc.run.files_scanned).toBe(3);
      expect(doc.summary.files).toBe(1);
      expect(doc.summary.files).toBe(doc.results.length);
    });
  });
});
