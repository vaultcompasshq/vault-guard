import fs from 'fs';
import path from 'path';

import { GitError } from '../errors';

/**
 * Refuse a directory git would take for a repository because of FILES IN IT.
 *
 * Git looks for a `.git` in each directory on the way up, and then asks
 * whether the directory is itself a repository: a `HEAD`, with `objects` and
 * `refs` beside it or where a `commondir` file says. A `.git` cannot be
 * committed. Those can, with a `config` beside them, so a change could supply
 * the repository, and the git configuration, that its own scan is read through.
 *
 * Every git call here also carries `safe.bareRepository=explicit`, which git
 * reads from 2.38. This check does not depend on the git version.
 * `GIT_DIR` names a repository outright and is looked at first by git, so an
 * environment that carries it is left alone.
 */
export function refuseCommittedRepository(dir: string, env: NodeJS.ProcessEnv = process.env): void {
  if (env.GIT_DIR !== undefined && env.GIT_DIR !== '') return;
  let start: string;
  try {
    start = fs.realpathSync.native(dir);
  } catch {
    return;
  }
  const has = (at: string, name: string): boolean => {
    try {
      fs.lstatSync(path.join(at, name));
      return true;
    } catch {
      return false;
    }
  };
  for (let at = start; ; at = path.dirname(at)) {
    if (has(at, '.git')) return;
    // Wider than git's own test on purpose: `commondir` sends the lookup of
    // objects and refs elsewhere, and so do these two variables.
    const elsewhere = has(at, 'commondir') || Boolean(env.GIT_COMMON_DIR);
    if (has(at, 'HEAD') && (has(at, 'refs') || elsewhere)) {
      const rel = path.relative(fs.realpathSync.native(process.cwd()), at).split(path.sep).join('/');
      throw new GitError(
        `vault-guard: "${rel === '' ? '.' : rel}" holds HEAD and refs (or commondir), so git can read it as a ` +
          'repository of its own. A repository made of ordinary files can be part of the change being ' +
          'scanned, so it is not used. Remove those files, or scan from the root of the checkout. ' +
          'Nothing was scanned.',
        'git rev-parse --show-toplevel',
        undefined,
      );
    }
    if (path.dirname(at) === at) return;
  }
}
