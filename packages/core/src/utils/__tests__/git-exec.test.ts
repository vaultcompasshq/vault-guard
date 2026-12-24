import childProcess from 'child_process';
import fs from 'fs';
import path from 'path';

import { execGitSync, findGitOnWindowsPath, spawnGit, spawnGitSync, type GitLookup } from '../git-exec';

/**
 * How git is found on Windows, against a fake disk, so it runs on every
 * platform. `windows-git-cwd-search.test.ts` runs the real thing there.
 */
describe('findGitOnWindowsPath', () => {
  const GIT = 'C:\\Program Files\\Git\\cmd\\git.exe';
  const GIT_DIR = 'C:\\Program Files\\Git\\cmd';
  const REPO = 'C:\\work\\repo';

  /** `files` exist (matched without case, as on Windows); `links` maps a directory to its real path. */
  function find(
    pathValue: string,
    files: string[],
    over: Partial<GitLookup> & { links?: Record<string, string> } = {},
  ): string | undefined {
    const { links = {}, ...rest } = over;
    const disk = new Set([`${REPO}\\.git`, ...files].map(f => f.toLowerCase()));
    return findGitOnWindowsPath({
      pathValue,
      cwd: REPO,
      home: 'C:\\Users\\me',
      isFile: f => disk.has(f.toLowerCase()),
      exists: f => disk.has(f.toLowerCase()),
      realpath: d => links[d] ?? d,
      ...rest,
    });
  }

  it('returns the absolute path of the first git on PATH', () => {
    expect(find(`C:\\Windows;${GIT_DIR};D:\\other`, [GIT, 'D:\\other\\git.exe'])).toBe(GIT);
  });

  it('returns undefined when there is none, and for an empty PATH', () => {
    expect(find('C:\\Windows;D:\\other', [`${REPO}\\git.exe`])).toBeUndefined();
    expect(find('', [`${REPO}\\git.exe`])).toBeUndefined();
  });

  it.each([
    ['an empty entry', ''],
    ['"."', '.'],
    ['".."', '..'],
    ['a relative entry', 'node_modules\\.bin'],
    ['a relative entry with a dot', '.\\tools'],
    ['a quoted relative entry', '"tools"'],
    ['a drive-relative entry', 'C:tools'],
    ['an unexpanded variable', '%TOOLS%\\bin'],
  ])('skips %s', (_name, entry) => {
    const planted = ['', '\\node_modules\\.bin', '\\tools'].map(d => `${REPO}${d}\\git.exe`);
    expect(find(`${entry};${GIT_DIR}`, [GIT, 'C:\\work\\git.exe', ...planted])).toBe(GIT);
    expect(find(entry, ['C:\\work\\git.exe', ...planted])).toBeUndefined();
  });

  it.each([
    ['the working directory', REPO],
    ['the working directory in another case, with a trailing separator', 'c:\\WORK\\Repo\\'],
    ['a directory inside the repository', `${REPO}\\node_modules\\.bin`],
    ['a path that climbs back into it', `C:\\Windows\\..\\work\\repo\\tools`],
    ['a rooted path with no drive', '\\work\\repo\\tools'],
  ])('skips an absolute entry that is %s', (_name, entry) => {
    const planted = ['', '\\node_modules\\.bin', '\\tools'].map(d => `${REPO}${d}\\git.exe`);
    expect(find(`${entry};${GIT_DIR}`, [GIT, ...planted])).toBe(GIT);
    expect(find(entry, planted)).toBeUndefined();
  });

  it('skips an entry that reaches the repository through a link', () => {
    const files = [GIT, 'C:\\link\\git.exe'];
    expect(find(`C:\\link;${GIT_DIR}`, files, { links: { 'C:\\link': `${REPO}\\tools` } })).toBe(GIT);
    expect(find(`C:\\link;${GIT_DIR}`, files)).toBe('C:\\link\\git.exe');
  });

  it('skips the whole repository when git runs in a subdirectory, and an outer repository too', () => {
    const files = [GIT, `${REPO}\\git.exe`, 'C:\\work\\git.exe'];
    const value = `${REPO};C:\\work;${GIT_DIR}`;
    expect(find(value, files, { cwd: `${REPO}\\packages\\a` })).toBe('C:\\work\\git.exe');
    expect(find(value, [...files, 'C:\\work\\.git'], { cwd: `${REPO}\\packages\\a` })).toBe(GIT);
  });

  it('does not take a sibling whose name starts with the repository name as inside it', () => {
    expect(find('C:\\work\\repo-tools', ['C:\\work\\repo-tools\\git.exe'])).toBe('C:\\work\\repo-tools\\git.exe');
    expect(find('C:\\work\\..tools', ['C:\\work\\..tools\\git.exe'])).toBe('C:\\work\\..tools\\git.exe');
  });

  it('keeps a per-user git when the home directory is itself a repository, and still skips one inside it', () => {
    const perUser = 'C:\\Users\\me\\AppData\\Local\\Programs\\Git\\cmd';
    const files = ['C:\\Users\\me\\.git', `${perUser}\\git.exe`];
    expect(find(perUser, files, { cwd: 'C:\\Users\\me' })).toBe(`${perUser}\\git.exe`);
    const cloned = 'C:\\Users\\me\\src\\cloned';
    expect(
      find(`${cloned};${perUser}`, [...files, `${cloned}\\.git`, `${cloned}\\git.exe`], { cwd: cloned }),
    ).toBe(`${perUser}\\git.exe`);
  });

  it('reads a quoted entry, which may hold a semicolon', () => {
    expect(find(`"${GIT_DIR}"`, [GIT])).toBe(GIT);
    expect(find('"C:\\a;b";D:\\x', ['C:\\a;b\\git.exe'])).toBe('C:\\a;b\\git.exe');
    expect(find('"C:\\open', ['C:\\open\\git.exe'])).toBe('C:\\open\\git.exe');
  });

  it('looks for git.com, then git.exe, in each entry, and never for a script', () => {
    expect(find(GIT_DIR, [GIT, `${GIT_DIR}\\git.com`])).toBe(`${GIT_DIR}\\git.com`);
    expect(find(`D:\\shims;${GIT_DIR}`, [GIT, 'D:\\shims\\git.cmd', 'D:\\shims\\git.bat'])).toBe(GIT);
    expect(find('D:\\shims', ['D:\\shims\\git.cmd', 'D:\\shims\\git.bat', 'D:\\shims\\git'])).toBeUndefined();
  });
});

describe('how git is started', () => {
  const realPlatform = process.platform;
  const calls: Array<{ file: string; options: Record<string, unknown> }> = [];
  const record = (file: string, _args: unknown, options: Record<string, unknown>): never => {
    calls.push({ file, options });
    throw Object.assign(new Error(`spawnSync ${file} ENOENT`), { syscall: `spawnSync ${file}`, path: file });
  };

  beforeEach(() => {
    calls.length = 0;
    for (const name of ['execFileSync', 'spawnSync', 'spawn'] as const) {
      jest.spyOn(childProcess, name).mockImplementation(record as never);
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
    Object.defineProperty(process, 'platform', { value: realPlatform });
  });

  const starts = [
    ['execGitSync', () => execGitSync(['status'], { cwd: '/repo', env: { PATH: '.' } })],
    ['spawnGitSync', () => spawnGitSync(['status'], { cwd: '/repo', env: { PATH: '.' } })],
    ['spawnGit', () => spawnGit(['status'], { cwd: '/repo', env: { PATH: '.' } })],
  ] as const;

  it.each(starts)('%s on Windows never falls back to the bare name, uses no shell, and sets the variable', (_n, start) => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    expect(start).toThrow();
    expect(calls).toEqual([
      {
        // Below a file, where nothing can exist: the start fails as a missing git does.
        file: path.join(process.execPath, 'git'),
        options: {
          cwd: '/repo',
          argv0: 'git',
          env: { PATH: '.', NoDefaultCurrentDirectoryInExePath: '1' },
        },
      },
    ]);
  });

  it('a failed start on Windows is reported with the name git', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    expect(starts[0][1]).toThrow(expect.objectContaining({ message: 'spawnSync git ENOENT', path: 'git' }));
  });

  it.each(starts)('%s elsewhere is the bare name with the options as given', (_n, start) => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    expect(start).toThrow();
    expect(calls).toEqual([{ file: 'git', options: { cwd: '/repo', env: { PATH: '.' } } }]);
  });
});

describe('where child processes are started', () => {
  const PACKAGES = path.resolve(__dirname, '..', '..', '..', '..');

  function sources(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
      if (e.name === '__tests__') return [];
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return sources(p);
      return e.name.endsWith('.ts') ? [p] : [];
    });
  }

  it('only git-exec.ts, and the editor extension, which starts no git, load child_process', () => {
    const users = fs
      .readdirSync(PACKAGES)
      .map(name => path.join(PACKAGES, name, 'src'))
      .filter(src => fs.existsSync(src))
      .flatMap(sources)
      .filter(f => {
        const text = fs.readFileSync(f, 'utf-8').replace(/^import type .*$/gm, '');
        return /['"](node:)?child_process['"]/.test(text);
      })
      .map(f => path.relative(PACKAGES, f).split(path.sep).join('/'))
      .sort();
    expect(users).toEqual(['core/src/utils/git-exec.ts', 'vscode-extension/src/extension.ts']);
  });
});
