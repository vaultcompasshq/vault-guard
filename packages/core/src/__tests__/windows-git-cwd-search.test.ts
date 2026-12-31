import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * vault-guard runs git in the repository it scans. On Windows a program named
 * without a path is looked for in that directory before PATH: by libuv, which
 * tries git.com and git.exe, and by cmd.exe, which tries git.cmd and git.bat
 * as well. These cases put one such file at the root of a scratch repository,
 * run the built CLI and the exported functions that start git, and assert that
 * the file never ran and that real git did.
 *
 * libuv reads NoDefaultCurrentDirectoryInExePath from the environment of the
 * process that starts the program, and jest gives a test a copy of that
 * environment, so everything runs in a node process of its own, from the built
 * `dist` of core and the CLI. Build before running this file.
 *
 * The cases with a planted file need Windows, so they are skipped anywhere
 * else; they are written for the "test (windows)" CI job and have not yet been
 * run on Windows. The cases with none planted run
 * everywhere: they show that each function here does start git. This file's
 * name must not hold the text `pre-commit-hook`: `pnpm test:windows` ignores
 * every path that does.
 */
const isWindows = process.platform === 'win32';

const CORE_DIST = path.resolve(__dirname, '..', '..', 'dist');
const CLI_DIST = path.resolve(__dirname, '..', '..', '..', 'cli', 'dist');

/** An AWS-shaped access key id, built at run time (not the documentation example key). */
const AWS_KEY = ['AKIA', 'Q7MZR2XVB9', 'NTD4WH'].join('');

const NO_CWD_SEARCH = 'NoDefaultCurrentDirectoryInExePath';

/** Expressions evaluated in a fresh node process, one for each way vault-guard starts git. */
const PROBES: Array<[name: string, expression: string, expected: (r: Repo) => unknown]> = [
  ['getGitWorkTreeRoot', 'core.getGitWorkTreeRoot(repo)', r => r.dir],
  ['getGitStagedFilePaths', 'core.getGitStagedFilePaths(repo).map(f => path.basename(f))', () => ['staged.txt']],
  ['readGitIndexFile', "core.readGitIndexFile(repo, 'staged.txt')", r => r.stagedText],
  ['isInsideGitWorkTree', 'core.isInsideGitWorkTree(repo)', () => true],
  ['batchCheckBlobs', '[...core.batchCheckBlobs(repo, [oid], process.env).values()]', r => [
    { kind: 'blob', size: r.stagedText.length },
  ]],
  [
    'BlobBatchReader',
    '(async () => { const b = new core.BlobBatchReader(repo, process.env); ' +
      'try { return (await b.read(oid)).toString(); } finally { await b.closeAndWait(); } })()',
    r => r.stagedText,
  ],
  ['runContentGit', "core.runContentGit(repo, ['cat-file', '-t', oid], process.env).trim()", () => 'blob'],
  [
    'listTrackedIgnoredFiles',
    '[...core.listTrackedIgnoredFiles(repo)].map(f => path.basename(f))',
    () => ['ignored.txt'],
  ],
  ['loadTrustedControls', "typeof core.loadTrustedControls(repo, 'base')", () => 'object'],
  [
    'listHeadTreeBlobs',
    '[...core.listHeadTreeBlobs(repo).keys()].map(f => path.basename(f)).sort()',
    () => ['.gitignore', 'committed.txt', 'ignored.txt'],
  ],
  // A relative core.hooksPath, so all three git calls of install-hook run.
  ['PreCommitHook.getEffectiveHooksDir', 'new core.PreCommitHook().getEffectiveHooksDir(repo)', r => ({
    hooksDir: path.join(r.dir, 'hooks-here'),
    viaHooksPath: true,
  })],
  ['resolveContextRoot', 'path.resolve(scanUtils.resolveContextRoot(repo, repo))', r => r.dir],
];

/** The same, with no git on PATH: the error each kind of start gives, and the one soft fallback. */
const NO_GIT_PROBES: Array<[name: string, expression: string, expected: (r: Repo) => unknown]> = [
  ['getGitWorkTreeRoot', 'failure(() => core.getGitWorkTreeRoot(repo))', () => 'spawnSync git ENOENT'],
  ['batchCheckBlobs', 'failure(() => core.batchCheckBlobs(repo, [oid], process.env))', () => 'spawnSync git ENOENT'],
  ['BlobBatchReader', 'failure(() => new core.BlobBatchReader(repo, process.env).read(oid))', () => 'spawn git ENOENT'],
  ['isInsideGitWorkTree', 'core.isInsideGitWorkTree(repo)', () => false],
  ['PreCommitHook.getEffectiveHooksDir', 'new core.PreCommitHook().getEffectiveHooksDir(repo)', r => ({
    hooksDir: path.join(r.dir, '.git', 'hooks'),
    viaHooksPath: false,
  })],
];

const PROBE_SCRIPT = (expression: string): string =>
  [
    "const path = require('path');",
    'const [, coreDist, cliDist, repo, oid] = process.argv;',
    'const core = require(coreDist);',
    "const scanUtils = require(path.join(cliDist, 'utils', 'scan-utils.js'));",
    // The text of the error underneath, as the message quotes it.
    'const failure = async f => { try { await f(); return "no error"; }',
    '  catch (e) { return (/Error: (.*)/.exec(e.message) || [])[1]; } };',
    `Promise.resolve(${expression}).then(`,
    '  v => console.log(JSON.stringify(v)),',
    '  e => { console.error(String(e)); process.exitCode = 3; },',
    ');',
  ].join('\n');

const COMMANDS: Array<[name: string, args: string[], status: number, output: string]> = [
  ['scan', ['scan', '.'], 1, 'committed.txt'],
  ['scan --staged', ['scan', '--staged'], 1, 'staged.txt'],
  ['scan --trust-base', ['scan', '.', '--trust-base', 'base'], 1, 'committed.txt'],
  ['install-hook', ['install-hook'], 0, ''],
];

interface Repo {
  dir: string;
  stagedText: string;
  oid: string;
}

describe('git is not taken from the repository being scanned', () => {
  const report: string[] = [
    `node ${process.version}, libuv ${process.versions.uv}, ${process.platform}`,
  ];
  let base: string;
  let marker: string;
  let trace: string;
  let preload: string;
  let nodeCopy: string;

  beforeAll(() => {
    base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'vg-git-cwd-')));
    marker = path.join(base, 'planted-ran.txt');
    trace = path.join(base, 'git-trace.txt');
    // Loaded by every node started here; only the planted copies act on it.
    // The arguments git is given mean something else to node, so the copy must
    // stop before node reads them as a script to run.
    preload = path.join(base, 'mark.js');
    fs.writeFileSync(
      preload,
      "if (/^git\\.(exe|com)$/i.test(require('path').basename(process.execPath))) {\n" +
        "  require('fs').writeFileSync(process.env.VG_PLANT_MARKER, 'ran');\n" +
        '  process.exit(0);\n' +
        '}\n',
    );
    nodeCopy = path.join(base, 'node-copy');
    fs.copyFileSync(process.execPath, nodeCopy);
  }, 60_000);

  afterAll(() => {
    console.log(report.join('\n'));
    // Windows can hold an .exe that has just run for a moment.
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  function childEnv(noCwdSearch: boolean, pathValue = process.env.PATH ?? ''): NodeJS.ProcessEnv {
    // Windows names are case-insensitive and this object is not.
    const dropped = ['PATH', NO_CWD_SEARCH.toUpperCase()];
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !dropped.includes(name.toUpperCase())),
    );
    return {
      ...env,
      PATH: pathValue,
      NODE_OPTIONS: `--require "${preload.split(path.sep).join('/')}"`,
      VG_PLANT_MARKER: marker,
      GIT_TRACE: trace,
      NO_COLOR: '1',
      FORCE_COLOR: '0',
      ...(noCwdSearch ? { [NO_CWD_SEARCH]: '1' } : {}),
    };
  }

  function makeRepo(name: string): Repo {
    // A space in the path, as in a user profile folder.
    const dir = path.join(base, `repo ${name}`);
    fs.mkdirSync(dir);
    const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf-8' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    git('config', 'core.autocrlf', 'false');
    // The planted file is not itself something to scan.
    fs.writeFileSync(path.join(dir, '.gitignore'), '/git.*\nignored.txt\n');
    fs.writeFileSync(path.join(dir, 'ignored.txt'), 'tracked, and matched by .gitignore\n');
    git('add', '-f', '.gitignore', 'ignored.txt');
    git('commit', '-q', '-m', 'first');
    git('branch', 'base');
    fs.writeFileSync(path.join(dir, 'committed.txt'), `aws_access_key_id = ${AWS_KEY}\n`);
    git('add', 'committed.txt');
    git('commit', '-q', '-m', 'second');
    const stagedText = `staged_key = ${AWS_KEY}\n`;
    fs.writeFileSync(path.join(dir, 'staged.txt'), stagedText);
    git('add', 'staged.txt');
    git('config', 'core.hooksPath', 'hooks-here');
    return { dir, stagedText, oid: git('rev-parse', ':staged.txt').trim() };
  }

  /** A file that writes the marker and exits 0. An .exe or .com is a copy of node. */
  function plant(repo: Repo, name: string): string {
    const file = path.join(repo.dir, name);
    if (/\.(exe|com)$/.test(name)) fs.linkSync(nodeCopy, file);
    else fs.writeFileSync(file, '@echo off\r\necho ran>"%VG_PLANT_MARKER%"\r\nexit /b 0\r\n');
    return file;
  }

  function run(
    label: string,
    args: string[],
    cwd: string,
    noCwdSearch: boolean,
    pathValue?: string,
  ): { status: number | null; output: string; plantedRan: boolean; gitRan: boolean } {
    fs.rmSync(marker, { force: true });
    fs.rmSync(trace, { force: true });
    const r = spawnSync(process.execPath, args, {
      cwd,
      env: childEnv(noCwdSearch, pathValue),
      encoding: 'utf-8',
      timeout: 50_000,
    });
    const plantedRan = fs.existsSync(marker);
    const gitRan = fs.existsSync(trace) && fs.statSync(trace).size > 0;
    report.push(
      `${label}, ${NO_CWD_SEARCH} ${noCwdSearch ? 'set' : 'unset'}: ` +
        `planted file ran: ${plantedRan ? 'YES' : 'no'}, real git ran: ${gitRan ? 'yes' : 'NO'}, exit ${r.status}`,
    );
    return { status: r.status, output: `${r.stdout}${r.stderr}`, plantedRan, gitRan };
  }

  const cli = (...args: string[]): string[] => [path.join(CLI_DIST, 'cli-entry.js'), ...args];
  const probe = (repo: Repo, expression: string): string[] => [
    '-e', PROBE_SCRIPT(expression), CORE_DIST, CLI_DIST, repo.dir, repo.oid,
  ];

  // Without this a planted file that cannot run would look like a safe result.
  it.each(isWindows ? ['git.exe', 'git.com', 'git.cmd', 'git.bat'] : ['git.exe', 'git.com'])(
    'a planted %s writes the marker when it is run',
    name => {
      const repo = makeRepo(`control ${name}`);
      const file = plant(repo, name);
      fs.rmSync(marker, { force: true });
      const r = spawnSync(`"${file}" -c core.quotePath=false rev-parse --show-toplevel`, {
        cwd: base,
        env: childEnv(false),
        shell: true,
        encoding: 'utf-8',
      });
      expect(fs.existsSync(marker)).toBe(true);
      expect(r.status).toBe(0);
    },
    60_000,
  );

  describe.each(isWindows ? ['nothing', 'git.exe', 'git.com', 'git.cmd', 'git.bat'] : ['nothing'])(
    'with %s planted at the root',
    planted => {
      let repo: Repo;
      beforeAll(() => {
        repo = makeRepo(planted);
        if (planted !== 'nothing') plant(repo, planted);
      }, 60_000);

      describe.each([
        ['unset', false],
        ['set', true],
      ])(`${NO_CWD_SEARCH} %s`, (_name, noCwdSearch) => {
        it.each(COMMANDS)(
          'vault-guard %s',
          (name, args, status, output) => {
            const r = run(`root ${planted}: vault-guard ${name}`, cli(...args), repo.dir, noCwdSearch);
            expect(r.plantedRan).toBe(false);
            expect(r.gitRan).toBe(true);
            expect(r.output).toContain(output);
            expect(r.status).toBe(status);
          },
          60_000,
        );

        it.each(PROBES)(
          '%s',
          (name, expression, expected) => {
            const r = run(`root ${planted}: ${name}`, probe(repo, expression), base, noCwdSearch);
            expect(r.plantedRan).toBe(false);
            expect(r.gitRan).toBe(true);
            expect({ status: r.status, output: r.output.trim() }).toEqual({
              status: 0,
              output: JSON.stringify(expected(repo)),
            });
          },
          60_000,
        );
      });

      describe('and no git on PATH', () => {
        it.each(NO_GIT_PROBES)(
          '%s',
          (name, expression, expected) => {
            const r = run(`root ${planted}, no git on PATH: ${name}`, probe(repo, expression), base, false, base);
            expect(r.plantedRan).toBe(false);
            expect(r.gitRan).toBe(false);
            expect({ status: r.status, output: r.output.trim() }).toEqual({
              status: 0,
              output: JSON.stringify(expected(repo)),
            });
          },
          60_000,
        );

        it('vault-guard scan could not run, and says so', () => {
          const r = run(`root ${planted}, no git on PATH: vault-guard scan`, cli('scan', '.'), repo.dir, false, base);
          expect(r.plantedRan).toBe(false);
          expect(r.output).toContain('git failed: Error: spawnSync git ENOENT');
          expect(r.output).toContain('Nothing was scanned.');
          expect(r.status).toBe(2);
        }, 60_000);
      });

      it('a failure git reports is quoted as "git ...", with no path of the program', () => {
        const expression = 'failure(() => core.getGitWorkTreeRoot(path.dirname(repo)))';
        const r = run(`root ${planted}: git fails outside a repository`, probe(repo, expression), base, false);
        expect(r.gitRan).toBe(true);
        expect(r.output.trim()).toBe(
          JSON.stringify(
            'Command failed: git -c diff.relative=false -c core.quotePath=false ' +
              '-c safe.bareRepository=explicit rev-parse --show-toplevel',
          ),
        );
      }, 60_000);
    },
  );

  // A PATH that names the repository, before the real git. The variable is set,
  // so only the PATH entry can lead to the planted file.
  (isWindows ? describe : describe.skip)('with git.exe planted, and a PATH entry that leads to it', () => {
    let repo: Repo;
    beforeAll(() => {
      repo = makeRepo('path entry');
      plant(repo, 'git.exe');
    }, 60_000);

    it.each([
      ['"."', () => '.'],
      ['empty', () => ''],
      ['relative', () => '.\\sub\\..'],
      ['the absolute root', () => repo.dir],
    ])('%s', (label, entry) => {
      const pathValue = [entry(), process.env.PATH ?? ''].join(path.delimiter);
      const r = run(`PATH entry ${label}: getGitWorkTreeRoot`, probe(repo, PROBES[0][1]), base, true, pathValue);
      expect(r.plantedRan).toBe(false);
      expect(r.gitRan).toBe(true);
      expect(r.output.trim()).toBe(JSON.stringify(repo.dir));
    }, 60_000);
  });
});
