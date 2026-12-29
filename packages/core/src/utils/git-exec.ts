/* eslint-disable no-redeclare -- TypeScript overloads, which the base rule reads as redeclarations */
import {
  execFileSync,
  spawn,
  spawnSync,
  type ChildProcessWithoutNullStreams,
  type ExecFileSyncOptions,
  type ExecFileSyncOptionsWithStringEncoding,
  type SpawnOptionsWithoutStdio,
  type SpawnSyncOptions,
  type SpawnSyncOptionsWithStringEncoding,
  type SpawnSyncReturns,
} from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { climbsOut } from './dot-dot';

/**
 * The only place vault-guard starts git.
 *
 * On Windows a program started by bare name is looked for in the child's
 * working directory before PATH, and vault-guard's git runs in the repository
 * being scanned, so a `git.exe` committed at its root could run in place of
 * git. There git is found here, on PATH alone, and started by absolute path
 * with no shell. Everywhere else the bare name is kept: the working directory
 * is searched only when PATH itself names it.
 */

const win = path.win32;

/** What {@link findGitOnWindowsPath} asks of the machine, so it can be tested on any platform. */
export interface GitLookup {
  /** The value of PATH. */
  pathValue: string;
  /** Absolute directory git will run in. */
  cwd: string;
  /** The user's home directory, or `''` when it is not known. */
  home: string;
  /** Whether a regular file is there, links followed. False for a broken link or a link to a directory. */
  isFile(file: string): boolean;
  exists(file: string): boolean;
  /** Symlinks and short names resolved; undefined when that is not possible. */
  realpath(file: string): string | undefined;
}

/** PATH split the way libuv splits it: an entry may be quoted, and may then hold a `;`. */
function splitWindowsPath(value: string): string[] {
  const entries: string[] = [];
  for (let at = 0; at <= value.length; ) {
    let from = at;
    if (value[at] === '"' || value[at] === "'") {
      const close = value.indexOf(value[at], at + 1);
      from = close === -1 ? value.length : close;
    }
    const semicolon = value.indexOf(';', from);
    const end = semicolon === -1 ? value.length : semicolon;
    entries.push(value.slice(at, end).replace(/^["']/, '').replace(/["']$/, ''));
    at = end + 1;
  }
  return entries;
}

function isInside(dir: string, target: string): boolean {
  const rel = win.relative(dir, target);
  return rel === '' || (!climbsOut(rel, win) && !win.isAbsolute(rel));
}

/**
 * The directories whose content the scanned repository decides: the working
 * directory, and every directory at or above it that holds a `.git`. One that
 * contains the user's home directory is left out: that is the user's own tree
 * (dotfiles kept in git), and a per-user Git for Windows is installed below it.
 *
 * That holds for the working directory too, with or without a `.git`: when git
 * runs in the home directory, or in one that contains it, an absolute PATH
 * entry inside that directory is taken. An empty or relative entry is still
 * skipped, and so is a repository below home.
 */
function repositoryDirs(lookup: GitLookup): string[] {
  const start = lookup.realpath(lookup.cwd) ?? lookup.cwd;
  const dirs = [start];
  for (let dir = start; ; ) {
    if (lookup.exists(win.join(dir, '.git'))) dirs.push(dir);
    const up = win.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  if (lookup.home === '') return dirs;
  const home = lookup.realpath(lookup.home) ?? lookup.home;
  return dirs.filter(dir => !isInside(dir, home));
}

/**
 * Absolute path of the git a bare `git` would find on PATH, or undefined.
 *
 * Empty and relative entries are skipped, and so is an entry inside the
 * repository. So is a file that is a link into the repository, and one whose
 * real path cannot be read, since where it leads is then unknown. The path
 * returned is the one found on PATH, not the one it resolves to.
 *
 * Only `git.com` and `git.exe` are looked for, in that order, as libuv does
 * whatever PATHEXT says: a `git.cmd` cannot be started without a shell, and
 * taking one would hide the `git.exe` in a later entry.
 */
export function findGitOnWindowsPath(lookup: GitLookup): string | undefined {
  let repository: string[] | undefined;
  for (const entry of splitWindowsPath(lookup.pathValue)) {
    if (!win.isAbsolute(entry)) continue;
    // `\tools` is absolute but names no drive; it is on the working directory's.
    const dir = win.resolve(lookup.cwd, entry);
    for (const file of [win.join(dir, 'git.com'), win.join(dir, 'git.exe')]) {
      if (!lookup.isFile(file)) continue;
      const realFile = lookup.realpath(file);
      if (realFile === undefined) continue;
      const places = [dir, lookup.realpath(dir) ?? dir, realFile];
      repository ??= repositoryDirs(lookup);
      if (repository.some(r => places.some(p => isInside(r, p)))) continue;
      return file;
    }
  }
  return undefined;
}

function realpath(file: string): string | undefined {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return undefined;
  }
}

function homeDir(): string {
  try {
    return os.homedir();
  } catch {
    return '';
  }
}

/** Found git paths, keyed by PATH and working directory. A miss is looked up again. */
const found = new Map<string, string>();

function windowsGit(cwd: string, env: NodeJS.ProcessEnv): string {
  // A copied environment is case-sensitive; Node passes on the first spelling in sort order.
  const name = Object.keys(env).sort().find(k => k.toUpperCase() === 'PATH');
  const pathValue = (name === undefined ? process.env.PATH : env[name]) ?? '';
  const key = `${pathValue}\0${cwd}`;
  let file = found.get(key);
  if (file === undefined) {
    file = findGitOnWindowsPath({
      pathValue,
      cwd,
      home: homeDir(),
      // Follows links: a broken link or a junction named git.exe is not git,
      // and must not end the search before the real one.
      isFile: f => {
        try {
          return fs.statSync(f).isFile();
        } catch {
          return false;
        }
      },
      exists: f => fs.existsSync(f),
      realpath,
    });
    // Nothing can exist below a file, so this fails with ENOENT, as a bare
    // `git` that is nowhere does. The bare name would search `cwd` again.
    if (file === undefined) return path.join(process.execPath, 'git');
    found.set(key, file);
  }
  return file;
}

/**
 * The file to start, and the options that go with it. On Windows `argv0`
 * keeps git's own argv and Node's "Command failed: git ..." text as they are
 * for a bare name, and the variable turns the working-directory search off for
 * whatever git itself starts.
 */
function gitStart<O extends { cwd: string; env?: NodeJS.ProcessEnv }>(options: O): { file: string; options: O } {
  if (process.platform !== 'win32') return { file: 'git', options };
  const env = options.env ?? process.env;
  return {
    file: windowsGit(path.resolve(options.cwd), env),
    options: { ...options, argv0: 'git', env: { ...env, NoDefaultCurrentDirectoryInExePath: '1' } },
  };
}

/** Name the program `git` in a failed start's error, as a bare-name start does. */
function nameAsGit(error: unknown, file: string): void {
  const e = error as NodeJS.ErrnoException | undefined;
  if (file === 'git' || typeof e?.syscall !== 'string' || !e.syscall.includes(file)) return;
  e.message = e.message.replace(file, 'git');
  e.syscall = e.syscall.replace(file, 'git');
  e.path = 'git';
}

/** `execFileSync('git', args, options)`, without the working-directory search on Windows. */
export function execGitSync(
  args: readonly string[],
  options: ExecFileSyncOptionsWithStringEncoding & { cwd: string },
): string;
export function execGitSync(args: readonly string[], options: ExecFileSyncOptions & { cwd: string }): Buffer;
export function execGitSync(
  args: readonly string[],
  options: ExecFileSyncOptions & { cwd: string },
): string | Buffer {
  const start = gitStart(options);
  try {
    return execFileSync(start.file, args, start.options);
  } catch (error) {
    nameAsGit(error, start.file);
    throw error;
  }
}

/** `spawnSync('git', args, options)`, without the working-directory search on Windows. */
export function spawnGitSync(
  args: readonly string[],
  options: SpawnSyncOptionsWithStringEncoding & { cwd: string },
): SpawnSyncReturns<string>;
export function spawnGitSync(
  args: readonly string[],
  options: SpawnSyncOptions & { cwd: string },
): SpawnSyncReturns<Buffer>;
export function spawnGitSync(
  args: readonly string[],
  options: SpawnSyncOptions & { cwd: string },
): SpawnSyncReturns<string | Buffer> {
  const start = gitStart(options);
  const result = spawnSync(start.file, args, start.options);
  nameAsGit(result.error, start.file);
  return result;
}

/** `spawn('git', args, options)`, without the working-directory search on Windows. */
export function spawnGit(
  args: readonly string[],
  options: SpawnOptionsWithoutStdio & { cwd: string },
): ChildProcessWithoutNullStreams {
  const start = gitStart(options);
  const proc = spawn(start.file, args, start.options);
  // The first listener, so every later one sees the error already named.
  if (start.file !== 'git') proc.on('error', error => nameAsGit(error, start.file));
  return proc;
}
