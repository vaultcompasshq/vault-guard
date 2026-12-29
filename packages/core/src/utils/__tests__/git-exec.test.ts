import childProcess from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { execGitSync, findGitOnWindowsPath, spawnGit, spawnGitSync, type GitLookup } from '../git-exec';

/**
 * How git is found on Windows, against a fake disk, so it runs on every
 * platform. `windows-git-cwd-search.test.ts` is written to run the real thing
 * there.
 *
 * `realpath` is faked here, so nothing in this file shows what Windows answers
 * for a drive made with `subst` or for an 8.3 short name (`C:\PROGRA~1`): both
 * are left to the real `realpath`, and a case here would only test the fake.
 * The same holds for the `\\?\` cases below: they show that the resolved path
 * is the one compared, not that Windows resolves it that way.
 *
 * The `on Windows, with real files` block below uses a real disk. The lookup
 * spells paths with backslashes, which only Windows reads, so elsewhere
 * `fs.statSync` and `fs.realpathSync.native` are wrapped to turn them into
 * slashes. On Windows neither is wrapped: the `test (windows)` CI job runs the
 * same cases against the real functions, except that one case makes the
 * realpath of one file fail, there as everywhere. They have not yet been run
 * on Windows.
 */
describe('findGitOnWindowsPath', () => {
  const GIT = 'C:\\Program Files\\Git\\cmd\\git.exe';
  const GIT_DIR = 'C:\\Program Files\\Git\\cmd';
  const REPO = 'C:\\work\\repo';

  /** `files` exist (matched without case, as on Windows); `links` maps a path to its real path. */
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

  it.each([
    ['the working directory', `${REPO}\\git.exe`, REPO],
    ['a directory inside it', `${REPO}\\tools\\payload.bin`, REPO],
    ['the repository around the working directory', `${REPO}\\tools\\git.exe`, `${REPO}\\packages\\a`],
    ['the repository, in another case', 'c:\\WORK\\Repo\\Tools\\GIT.EXE', REPO],
  ])('skips a git.exe that is a link into %s', (_name, real, cwd) => {
    const over = { cwd, links: { 'C:\\bin\\git.exe': real } };
    const files = [GIT, 'C:\\bin\\git.exe'];
    expect(find(`C:\\bin;${GIT_DIR}`, files, over)).toBe(GIT);
    expect(find('C:\\bin', files, over)).toBeUndefined();
  });

  it('takes a git.exe that is a link to a file outside the repository, by the path found on PATH', () => {
    const links = { 'C:\\bin\\git.exe': 'D:\\store\\git-2.exe' };
    expect(find(`C:\\bin;${GIT_DIR}`, [GIT, 'C:\\bin\\git.exe'], { links })).toBe('C:\\bin\\git.exe');
  });

  it('goes on to the git.exe beside a git.com that is a link into the repository', () => {
    const links = { [`${GIT_DIR}\\git.com`]: `${REPO}\\git.com` };
    expect(find(GIT_DIR, [GIT, `${GIT_DIR}\\git.com`], { links })).toBe(GIT);
  });

  it('takes a link into the user\'s own tree when git runs there, and skips one into a repository below it', () => {
    const files = [GIT, 'C:\\Users\\me\\.git', 'C:\\Users\\me\\src\\cloned\\.git', 'C:\\bin\\git.exe'];
    const value = `C:\\bin;${GIT_DIR}`;
    const own = { 'C:\\bin\\git.exe': 'C:\\Users\\me\\tools\\git.exe' };
    expect(find(value, files, { cwd: 'C:\\Users\\me', links: own })).toBe('C:\\bin\\git.exe');
    const cwd = 'C:\\Users\\me\\src\\cloned';
    expect(find(value, files, { cwd, links: own })).toBe('C:\\bin\\git.exe');
    expect(find(value, files, { cwd, links: { 'C:\\bin\\git.exe': `${cwd}\\git.exe` } })).toBe(GIT);
  });

  it('skips a git.exe whose real path cannot be read', () => {
    const files = [GIT, 'C:\\bin\\git.exe'];
    const realpath = (p: string): string | undefined => (p === 'C:\\bin\\git.exe' ? undefined : p);
    expect(find(`C:\\bin;${GIT_DIR}`, files, { realpath })).toBe(GIT);
    expect(find('C:\\bin', files, { realpath })).toBeUndefined();
  });

  it('compares a directory as written when its real path cannot be read', () => {
    const realpath = (p: string): string | undefined => (/git\.exe$/.test(p) ? p : undefined);
    const files = [GIT, `${REPO}\\tools\\git.exe`];
    expect(find(`${REPO}\\tools;${GIT_DIR}`, files, { realpath })).toBe(GIT);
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

  it('takes an absolute entry inside the working directory when that is the home directory or contains it', () => {
    const tools = 'C:\\Users\\me\\tools';
    const files = ['C:\\Users\\me\\git.exe', `${tools}\\git.exe`];
    // No .git here: only the working directory itself could rule the entry out.
    expect(find('C:\\Users\\me', files, { cwd: 'C:\\Users\\me' })).toBe('C:\\Users\\me\\git.exe');
    expect(find(tools, files, { cwd: 'C:\\Users' })).toBe(`${tools}\\git.exe`);
    // A relative entry is skipped there as anywhere.
    expect(find('.;tools;', files, { cwd: 'C:\\Users\\me' })).toBeUndefined();
    // A directory below home does not contain it, so it is skipped.
    expect(find(tools, files, { cwd: tools })).toBeUndefined();
  });

  it('takes a UNC entry, and skips one inside a repository on that share', () => {
    const share = '\\\\server\\share';
    const files = [`${share}\\git\\git.exe`, `${share}\\repo\\.git`, `${share}\\repo\\tools\\git.exe`];
    expect(find(`${share}\\git`, files)).toBe(`${share}\\git\\git.exe`);
    const cwd = `${share}\\repo\\packages\\a`;
    expect(find(`\\\\SERVER\\Share\\repo\\tools;${share}\\git`, files, { cwd })).toBe(`${share}\\git\\git.exe`);
    expect(find(`${share}\\repo\\tools`, files, { cwd })).toBeUndefined();
  });

  it.each([
    ['a drive', '\\\\?\\C:\\git', '\\\\?\\C:\\work\\repo\\tools', `${REPO}\\tools`, REPO],
    [
      'a share',
      '\\\\?\\UNC\\server\\share\\git',
      '\\\\?\\UNC\\server\\share\\repo\\tools',
      '\\\\server\\share\\repo\\tools',
      '\\\\server\\share\\repo',
    ],
  ])('takes a \\\\?\\ entry on %s, and skips one that resolves into the repository', (_n, outside, inside, real, cwd) => {
    const files = [`${outside}\\git.exe`, `${inside}\\git.exe`];
    const over = { cwd, links: { [inside]: real } };
    expect(find(outside, files, over)).toBe(`${outside}\\git.exe`);
    expect(find(`${inside};${outside}`, files, over)).toBe(`${outside}\\git.exe`);
    expect(find(inside, files, over)).toBeUndefined();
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

  describe('on Windows, with real files', () => {
    const NOT_FOUND = path.join(process.execPath, 'git');
    let base: string;
    let stat: jest.SpyInstance;
    let native: (f: string) => string;

    /** A directory under `base` that holds a git.exe, unless told otherwise. */
    function dir(name: string, withGit = true): string {
      const d = path.join(base, name);
      fs.mkdirSync(d);
      if (withGit) fs.writeFileSync(path.join(d, 'git.exe'), '');
      return d;
    }

    /** The file that would be started, in this platform's own spelling. */
    function started(env: NodeJS.ProcessEnv, cwd: string): string {
      calls.length = 0;
      expect(() => spawnGitSync(['status'], { cwd, env })).toThrow();
      return path.resolve(calls[0].file.split('\\').join('/'));
    }

    beforeEach(() => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      // A directory of its own for each case: found paths are kept for the process.
      base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'vg-git-exec-')));
      const realStat = fs.statSync;
      const realNative = fs.realpathSync.native;
      native = realNative;
      // A plain spy calls the real function; the cache case counts the calls.
      stat = jest.spyOn(fs, 'statSync');
      // `realPlatform`, not `process.platform`, which says win32 by now.
      if (realPlatform === 'win32') return;
      const slashes = (f: string): string => f.split('\\').join('/');
      stat.mockImplementation(((f: string) => realStat(slashes(f))) as never);
      native = f => realNative(slashes(f));
      jest.spyOn(fs.realpathSync, 'native').mockImplementation(native as never);
    });

    afterEach(() => {
      jest.restoreAllMocks();
      fs.rmSync(base, { recursive: true, force: true });
    });

    it('a git.exe that is a broken link, or a link to a directory, does not end the search', () => {
      const work = dir('work', false);
      const good = dir('good');
      const broken = dir('broken', false);
      fs.symlinkSync(path.join(base, 'missing.exe'), path.join(broken, 'git.exe'), 'file');
      const junction = dir('junction', false);
      fs.symlinkSync(good, path.join(junction, 'git.exe'), 'junction');
      expect(started({ PATH: `${broken};${good}` }, work)).toBe(path.join(good, 'git.exe'));
      expect(started({ PATH: `${junction};${good}` }, work)).toBe(path.join(good, 'git.exe'));
      expect(started({ PATH: `${broken};${junction}` }, work)).toBe(NOT_FOUND);
    });

    it('a git.exe that is a link to a file is taken', () => {
      const linked = dir('linked', false);
      fs.symlinkSync(path.join(dir('good'), 'git.exe'), path.join(linked, 'git.exe'), 'file');
      expect(started({ PATH: linked }, dir('work', false))).toBe(path.join(linked, 'git.exe'));
    });

    it('a git.exe that is a link to a file in the working directory is passed over', () => {
      const work = dir('work');
      const good = dir('good');
      const linked = dir('linked', false);
      fs.symlinkSync(path.join(work, 'git.exe'), path.join(linked, 'git.exe'), 'file');
      expect(started({ PATH: `${linked};${good}` }, work)).toBe(path.join(good, 'git.exe'));
      expect(started({ PATH: linked }, work)).toBe(NOT_FOUND);
    });

    it('a git.exe whose real path cannot be read is passed over', () => {
      const work = dir('work', false);
      const [bad, good] = [dir('bad'), dir('good')];
      jest.spyOn(fs.realpathSync, 'native').mockImplementation(((f: string) => {
        if (/bad[\\/]git\.exe$/.test(f)) throw new Error('EIO');
        return native(f);
      }) as never);
      expect(started({ PATH: `${bad};${good}` }, work)).toBe(path.join(good, 'git.exe'));
    });

    it('reads PATH under any spelling, the first in sort order, and the process PATH when there is none', () => {
      const work = dir('work', false);
      const [a, b] = [dir('a'), dir('b')];
      expect(started({ Path: a }, work)).toBe(path.join(a, 'git.exe'));
      expect(started({ Path: a, PATH: b }, work)).toBe(path.join(b, 'git.exe'));
      const saved = process.env.PATH;
      try {
        process.env.PATH = a;
        expect(started({ OTHER: '1' }, work)).toBe(path.join(a, 'git.exe'));
      } finally {
        process.env.PATH = saved;
      }
    });

    it('a found git is kept for the same PATH and working directory only', () => {
      const work = dir('work', false);
      const [a, b] = [dir('a'), dir('b')];
      const both = `${a};${b}`;
      expect(started({ PATH: both }, work)).toBe(path.join(a, 'git.exe'));
      stat.mockClear();
      expect(started({ PATH: both }, work)).toBe(path.join(a, 'git.exe'));
      expect(stat).not.toHaveBeenCalled();
      // The same PATH, run in `a`: the git there is now the repository's own.
      expect(started({ PATH: both }, a)).toBe(path.join(b, 'git.exe'));
      // Another PATH in the same directory.
      expect(started({ PATH: b }, work)).toBe(path.join(b, 'git.exe'));
    });

    it('a git that was not found is looked for again', () => {
      const work = dir('work', false);
      const late = dir('late', false);
      expect(started({ PATH: late }, work)).toBe(NOT_FOUND);
      fs.writeFileSync(path.join(late, 'git.exe'), '');
      expect(started({ PATH: late }, work)).toBe(path.join(late, 'git.exe'));
    });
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
