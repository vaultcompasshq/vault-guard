import { execFileSync, spawnSync } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { PreCommitHook } from '../pre-commit-hook';

/**
 * The Windows `pre-commit.cmd` companion, RUN by cmd.exe against a stub
 * scanner (issue 283). `if errorlevel N` is true for N or greater, so a
 * negative status, which is how Windows reports a crashed process, passed both
 * tests of the 1.15.4 text and reached "no secrets in staged files". The 1.15.4
 * file was also UTF-8 with LF line ends, and on the CI runner cmd.exe lost its
 * place in it: it ran fragments of lines, never the scan, and blocked every
 * commit. So the current text runs here under three code pages.
 *
 * The cases that run the script need cmd.exe, so they are skipped anywhere
 * else; the "test (windows)" CI job runs them. This file's name must not hold
 * the text `pre-commit-hook`: `pnpm test:windows` ignores every path that does.
 * What the script SAYS is checked on every platform in pre-commit-hook.test.ts.
 */
const isWindows = process.platform === 'win32';
const describeWindows = isWindows ? describe : describe.skip;

const fixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'windows-cmd-hook-1.15.4.json'), 'utf8'),
) as { sha256: string; lines: string[] };
const CMD_1_15_4 = fixture.lines.join('\n');
/** The same commands in a form cmd.exe reads as written: no emoji, CRLF line ends. */
const CMD_1_15_4_READABLE = CMD_1_15_4.replace(/[^\x00-\x7F]+ /g, '').replace(/\n/g, '\r\n');

/** 0xC0000005, an access violation, as cmd shows it: a signed 32-bit number. */
const ACCESS_VIOLATION = -1073741819;

describe('Windows pre-commit.cmd companion', () => {
  let dir: string;
  let repo: string;
  let hooksDir: string;
  let cmdPath: string;
  const hook = new PreCommitHook();

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vg-cmd-hook-')));
    // A space in the path, as in a user profile folder.
    repo = path.join(dir, 'my repo');
    hooksDir = path.join(repo, '.git', 'hooks');
    cmdPath = path.join(hooksDir, 'pre-commit.cmd');
    fs.mkdirSync(repo);
    execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore' });
    fs.mkdirSync(hooksDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('the 1.15.4 fixture is the published bytes', () => {
    expect(createHash('sha256').update(CMD_1_15_4, 'utf8').digest('hex')).toBe(fixture.sha256);
  });

  describe('install-hook over the 1.15.4 companion', () => {
    it('replaces it when the POSIX hook is one vault-guard wrote, though the hook is reported as already installed', () => {
      expect(hook.install({ cwd: repo }).success).toBe(true);
      const current = fs.readFileSync(cmdPath, 'utf8');
      fs.writeFileSync(cmdPath, CMD_1_15_4);

      const again = hook.install({ cwd: repo });

      expect(again.success).toBe(true);
      expect(again.message).toContain('Hook already installed (POSIX + Windows .cmd companion)');
      expect(current).not.toBe(CMD_1_15_4);
      expect(fs.readFileSync(cmdPath, 'utf8')).toBe(current);
    });

    it('leaves it when the POSIX hook was edited after install: install refuses, and --force replaces both', () => {
      expect(hook.install({ cwd: repo }).success).toBe(true);
      const current = fs.readFileSync(cmdPath, 'utf8');
      fs.appendFileSync(path.join(hooksDir, 'pre-commit'), 'npm run lint-staged\n');
      fs.writeFileSync(cmdPath, CMD_1_15_4);

      const refused = hook.install({ cwd: repo });
      expect(refused.success).toBe(false);
      expect(refused.message).toContain('--force');
      expect(fs.readFileSync(cmdPath, 'utf8')).toBe(CMD_1_15_4);

      expect(hook.install({ cwd: repo, force: true }).success).toBe(true);
      expect(current).not.toBe(CMD_1_15_4);
      expect(fs.readFileSync(cmdPath, 'utf8')).toBe(current);
    });
  });

  describeWindows('run by cmd.exe against a stub vault-guard.cmd', () => {
    const report: string[] = [];

    /**
     * Run the hook file with a stub scanner whose last line is `end`, or with
     * none on the PATH. With a code page, the run gets a console of its own
     * and sets it there first; without one it runs as the job's console is.
     */
    function runHook(
      label: string,
      end: string | null,
      { codePage, extraEnv = {} }: { codePage?: number; extraEnv?: NodeJS.ProcessEnv } = {},
    ): { status: number | null; output: string; lines: string[] } {
      const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
      const system32 = path.join(systemRoot, 'System32');
      const binDir = path.join(dir, 'bin');
      fs.mkdirSync(binDir, { recursive: true });
      if (end !== null) {
        fs.writeFileSync(
          path.join(binDir, 'vault-guard.cmd'),
          `@echo off\r\necho stub vault-guard ran: %*\r\n${end}\r\n`,
        );
      }
      // Windows names are case-insensitive and this object is not: drop every
      // spelling of PATH, or the real one could win over the stub's.
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !['PATH', 'ERRORLEVEL'].includes(name.toUpperCase())),
      );
      const command = codePage === undefined ? `"${cmdPath}"` : `chcp ${codePage} & call "${cmdPath}"`;
      const r = spawnSync(path.join(system32, 'cmd.exe'), ['/d', '/s', '/c', `"${command}"`], {
        cwd: repo,
        env: { ...env, PATH: [binDir, system32].join(path.delimiter), ...extraEnv },
        encoding: 'utf8',
        windowsVerbatimArguments: true,
        windowsHide: codePage !== undefined,
      });
      const output = `${r.stdout}${r.stderr}`;
      const lines = output.split(/\r?\n/).filter(line => line.trim() !== '');
      const where = codePage === undefined ? "the job's code page" : `code page ${codePage}`;
      report.push(`--- ${label} (${where}): hook exit code ${r.status}`, ...lines.map(line => `    ${line}`));
      return { status: r.status, output, lines };
    }

    // What each stub made the hook print, so the job log shows it.
    afterAll(() => {
      console.log(report.join('\n'));
    });

    describe.each([
      ["the job's code page", undefined],
      ['code page 437', 437],
      ['code page 65001', 65001],
    ] as const)('the current text, under %s', (_name, codePage) => {
      beforeEach(() => {
        expect(hook.install({ cwd: repo }).success).toBe(true);
      });

      it('status 0 passes, and says no secrets', () => {
        const r = runHook('stub exits 0', 'exit /b 0', { codePage });

        expect(r.output).toContain('stub vault-guard ran: scan --staged');
        expect(r.output).toContain('vault-guard: no secrets in staged files');
        expect(r.output).not.toContain('COMMIT BLOCKED');
        expect(r.output).not.toContain('is not recognized');
        expect(r.status).toBe(0);
      });

      it('status 1 blocks as findings', () => {
        const r = runHook('stub exits 1', 'exit /b 1', { codePage });

        expect(r.output).toContain('stub vault-guard ran: scan --staged');
        expect(r.output).toContain('COMMIT BLOCKED: secrets detected in staged files');
        expect(r.output).not.toContain('no secrets in staged files');
        expect(r.output).not.toContain('could not');
        expect(r.status).toBe(1);
      });

      it('status 2 blocks as a scan that could not complete', () => {
        const r = runHook('stub exits 2', 'exit /b 2', { codePage });

        expect(r.output).toContain('stub vault-guard ran: scan --staged');
        expect(r.output).toContain('COMMIT BLOCKED: vault-guard could not complete the scan');
        expect(r.output).not.toContain('secrets detected');
        expect(r.output).not.toContain('no secrets in staged files');
        expect(r.output).not.toContain('could not run');
        expect(r.status).toBe(1);
      });

      const expectCouldNotRun = (r: ReturnType<typeof runHook>, status: number): void => {
        expect(r.output).toContain('stub vault-guard ran: scan --staged');
        expect(r.output).toContain('COMMIT BLOCKED: vault-guard could not run');
        expect(r.lines[r.lines.length - 1]).toContain(
          `vault-guard: the scan could not run (exit status ${status}), so nothing was checked.`,
        );
        expect(r.output).not.toContain('secrets detected');
        expect(r.output).not.toContain('no secrets in staged files');
        expect(r.output).not.toContain('could not complete');
        expect(r.output).not.toContain('--no-verify');
        expect(r.status).toBe(1);
      };

      it.each([3, 9009, ACCESS_VIOLATION])('status %i blocks and says the scan could not run', status => {
        expectCouldNotRun(runHook(`stub exits ${status}`, `exit /b ${status}`, { codePage }), status);
      });

      it('a real process that ends with status 0xC0000005 blocks and says the scan could not run', () => {
        const end = `"${process.execPath}" -e "process.exit(${ACCESS_VIOLATION})"`;

        expectCouldNotRun(
          runHook('stub runs a process that ends with 0xC0000005', end, { codePage }),
          ACCESS_VIOLATION,
        );
      });

      it.each([1, ACCESS_VIOLATION])(
        'a variable named ERRORLEVEL=0 in the environment does not hide status %i',
        status => {
          const r = runHook(`stub exits ${status}, with ERRORLEVEL=0 in the environment`, `exit /b ${status}`, {
            codePage,
            extraEnv: { ERRORLEVEL: '0' },
          });

          expect(r.output).toContain('stub vault-guard ran: scan --staged');
          expect(r.output).not.toContain('no secrets in staged files');
          expect(r.status).toBe(1);
        },
      );

      it('blocks when vault-guard is not on the PATH', () => {
        const r = runHook('no vault-guard on the PATH', null, { codePage });

        expect(r.output).toContain('vault-guard: command not found');
        expect(r.output).not.toContain('no secrets in staged files');
        expect(r.status).toBe(1);
      });
    });

    // The defect itself, so the cases above are known to be able to fail here.
    describe('the 1.15.4 commands, in a form cmd.exe reads as written', () => {
      beforeEach(() => {
        fs.writeFileSync(cmdPath, CMD_1_15_4_READABLE);
      });

      it('let a negative status through as "no secrets" (issue 283)', () => {
        const r = runHook(`1.15.4 commands, stub exits ${ACCESS_VIOLATION}`, `exit /b ${ACCESS_VIOLATION}`);

        expect(r.output).toContain('stub vault-guard ran: scan --staged');
        expect(r.output).toContain('vault-guard: no secrets in staged files');
        expect(r.status).toBe(0);
      });

      it('said a status of 9009 was a scan that could not complete', () => {
        const r = runHook('1.15.4 commands, stub exits 9009', 'exit /b 9009');

        expect(r.output).toContain('vault-guard could not complete the scan');
        expect(r.status).toBe(1);
      });
    });

    // What cmd.exe makes of the shipped bytes depends on the code page and on
    // where its read buffer falls, so it is printed in the job log and only
    // the run itself is asserted.
    it.each([undefined, 437, 65001])('prints what the 1.15.4 bytes do, as shipped (code page %s)', codePage => {
      fs.writeFileSync(cmdPath, CMD_1_15_4);

      for (const status of [0, ACCESS_VIOLATION]) {
        const r = runHook(`1.15.4 bytes as shipped, stub exits ${status}`, `exit /b ${status}`, { codePage });
        expect(r.status).not.toBeNull();
      }
    });
  });
});
