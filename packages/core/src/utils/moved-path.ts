import fs from 'fs';
import path from 'path';

import { climbsOut } from './dot-dot';

/** A path that needs more links than this to resolve is not followed further. */
const MAX_LINK_HOPS = 40;

function isOnDisk(at: string): boolean {
  try {
    fs.lstatSync(at);
    return true;
  } catch {
    return false;
  }
}

/** The working tree `dir` is in: the one the run reads, or any with a `.git` above. */
function workingTreeOf(dir: string, repoRoot: string): string | null {
  const below = path.relative(repoRoot, dir);
  if (!climbsOut(below) && !path.isAbsolute(below)) return repoRoot;
  for (let at = dir; ; at = path.dirname(at)) {
    if (isOnDisk(path.join(at, '.git'))) return at;
    if (path.dirname(at) === at) return null;
  }
}

/**
 * The first symlink inside a git working tree on the way to `given`, or null.
 *
 * One hop at a time: a link outside every working tree (a temp directory, a
 * linked home) is replaced by its target, and the parts of that are looked at
 * like the rest.
 */
export function linkInWorkingTree(given: string, repoRoot: string): string | null {
  const partsOf = (p: string): string[] => p.split(path.sep).filter(part => part !== '' && part !== '.');
  let at = path.parse(given).root;
  let rest = partsOf(given.slice(at.length));
  let hops = 0;
  while (rest.length > 0) {
    const part = rest[0];
    rest = rest.slice(1);
    if (part === '..') {
      at = path.dirname(at);
      continue;
    }
    const next = path.join(at, part);
    if (!fs.lstatSync(next).isSymbolicLink()) {
      at = next;
      continue;
    }
    const tree = workingTreeOf(at, repoRoot);
    if (tree !== null) return path.relative(tree, next).split(path.sep).join('/');
    hops += 1;
    if (hops > MAX_LINK_HOPS) return next;
    const target = fs.readlinkSync(next);
    if (path.isAbsolute(target)) {
      at = path.parse(target).root;
      rest = [...partsOf(target.slice(at.length)), ...rest];
    } else {
      rest = [...partsOf(target), ...rest];
    }
  }
  return null;
}

/**
 * The way the shell came to `dir`, when PWD still tells. A process's own
 * working directory has every link resolved, so this is the only trace of one.
 */
export function shellRouteTo(dir: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const shell = env.PWD;
  if (!shell || !path.isAbsolute(shell)) return null;
  try {
    return fs.realpathSync.native(shell) === fs.realpathSync.native(dir) ? shell : null;
  } catch {
    return null;
  }
}

/** Whether a git directory is one a submodule has inside the outer repository. */
export function isSubmoduleGitDir(gitDir: string): boolean {
  return /[\\/]\.git[\\/](?:worktrees[\\/][^\\/]+[\\/])?modules[\\/]/.test(gitDir);
}
