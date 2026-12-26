/**
 * Pull-request mode: read every control input from the base ref.
 *
 * The defect this closes, stated plainly. Every input that decides what
 * vault-guard reports was read out of the tree it was judging, and on a
 * pull-request run that tree belongs to the pull request. One commit could add
 * a real provider key and, beside it, `"ignore": {"paths": ["**"]}`, or
 * `severity_overrides` turning the matching rule off, or `"fail_on": "none"`,
 * or a `.vault-guard.local.json` the base never had, or a rewritten
 * `.vault-guard.baseline.json` carrying the fingerprint of the very finding it
 * was adding, or a `.gitignore` covering the file the key sits in, or simply
 * the key placed under a directory named `vendor`. Measured on a scratch
 * repository, every one of those turned exit 1 into exit 0 with no line of
 * output saying anything had been muted.
 *
 * The fix is not a heuristic about which edits look suspicious. It is base
 * versus head, and it is plain git: on a pull-request run the CONTROL INPUTS
 * come from the base ref, and the head tree is the thing under judgment. A
 * control input that differs between the two never takes effect for the run,
 * and the report says it was proposed. Outside pull-request mode nothing
 * changes, because a pre-commit hook and a direct CLI run are already inside
 * the trust boundary.
 *
 * Three rules hold everything here together, and they are the same three the
 * sibling gate settled on, deliberately:
 *
 *  - READS ONLY, AND NEVER INTO THE REPOSITORY. `git ls-tree`, `git cat-file`,
 *    `git ls-files` and `git rev-parse`, all of which only read. No checkout
 *    switch, no stash, no temporary worktree, no write of any kind. A scanner
 *    that moved the user's HEAD to do its job would be a worse bug than the
 *    one it fixes.
 *
 *  - FAIL CLOSED ON THE REF. A ref that will not resolve is could-not-run and
 *    exits 2. It is never a reason to fall back to the head, because falling
 *    back to the head is precisely the behaviour being removed, and it would
 *    be reachable by anyone who could make the base ref unfetchable.
 *
 *  - A MISSING PATH AT THE BASE IS NOT A FAILURE. A branch that adopts
 *    vault-guard for the first time has no config at the base, and that means
 *    "no control input", which the scanner already knows how to handle: it
 *    runs on its defaults. The ref is verified first precisely so this case
 *    can be told apart from a broken ref.
 */

import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

import { ConfigError } from './errors';
import { listConfigSearchDirs, parseConfigText, type VaultGuardConfig } from './config';
import { BASELINE_FILENAME, parseBaselineText, type BaselineEntry } from './baseline';
import { DEFAULT_ENTROPY_THRESHOLD } from './utils/entropy';
import { DEFAULT_FAIL_ON, isFailOnThreshold, type FailOnThreshold } from './utils/fail-on';
import { refuseCommittedRepository } from './utils/committed-repository';
import { GIT_PINS, fileSetGitEnv } from './utils/git-env';
import { climbsOut } from './utils/dot-dot';
import { isSubmoduleGitDir, linkInWorkingTree, shellRouteTo } from './utils/moved-path';
import {
  PathListingError,
  decodeListing,
  decodePathBytes,
  escapePathBytes,
  escapePathText,
} from './utils/git-paths';

/**
 * Repository config that must never decide what vault-guard reads, prepended
 * to every git command here for the same reason `utils/git-utils.ts` does it:
 * a gate whose inputs can be changed by a line in `.git/config` is not a gate.
 */
const FORCED_GIT_CONFIG = [
  '-c',
  'diff.relative=false',
  '-c',
  'core.quotePath=false',
  ...GIT_PINS,
];

/** The two config filenames, in the order {@link loadConfig} tries them. */
const CONFIG_FILENAMES = ['.vault-guard.json', '.vault-guard.local.json'] as const;

/**
 * A base ref this scanner cannot judge against, described for a user. The CLI
 * catches this class, prints the one line, and exits 2 having scanned nothing.
 */
export class TrustBaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TrustBaseError';
  }
}

/** The one line a report prints when the head proposes a different config. */
export const CONFIG_PROPOSAL_LINE = 'config changed in this pull request';

/** The one line a report prints when the head proposes a different baseline. */
export const BASELINE_PROPOSAL_LINE = 'baseline changed in this pull request';

/** The proposal line for any `.gitattributes` change between the base ref and HEAD. */
export const ATTRIBUTES_PROPOSAL_LINE = '.gitattributes changed in this pull request';

/** The grey line text output prints after the first attributes proposal. */
export const ATTRIBUTES_NOTE_LINE =
  'Committed content is read from git, so attribute changes do not alter what this run scanned.';

/** The head carries a config the base ref does not. The run uses its defaults. */
export const CONFIG_ADDED_LINE = 'config added in this pull request';

/** The head carries a baseline the base ref does not. Nothing is suppressed. */
export const BASELINE_ADDED_LINE = 'baseline added in this pull request';

/**
 * Prefix of the proposal line naming every OTHER config or baseline file the
 * head added, removed, modified or retyped: a `.vault-guard.local.json` the
 * committed config shadows, a nested config or baseline off this run's search
 * walk. None of them decides this run, but each decides some plain run (a scan
 * from another directory, a developer's hook, a later pull request that
 * deletes the file shadowing it), so a reviewer has to see that it appeared.
 */
export const OTHER_CONTROL_FILES_LINE = 'other control files changed in this pull request';

function runGit(cwd: string, args: string[]): string | null {
  try {
    // A clean git environment: a pull-request run judges a real checkout,
    // never a repository reached through GIT_DIR (design 2026-10-12, 6).
    return execFileSync('git', [...FORCED_GIT_CONFIG, ...args], {
      cwd,
      env: fileSetGitEnv(),
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: HEAD_TREE_LISTING_MAX_BYTES,
    });
  } catch {
    return null;
  }
}

/**
 * What a rev resolves to, or null when it does not resolve here.
 *
 * `--quiet` suppresses git's own explanation, so there is nothing worth
 * forwarding on failure: handing the user `Command failed: git rev-parse
 * --verify --quiet origin/nope` gives them a command line to run rather than a
 * thing to fix. Null, and the caller writes the sentence.
 */
function resolve(repoRoot: string, rev: string, kind: 'commit' | 'tree'): string | null {
  const out = runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${rev}^{${kind}}`]);
  return out === null ? null : out.trim();
}

/** Resolve symlinks so `path.relative` against git's physical root holds. */
function canonicalDir(dir: string): string {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    return dir;
  }
}

/**
 * A directory as an error message names it: relative to the current directory
 * with forward slashes, `"."` for the current directory itself, and absolute
 * only when no relative spelling exists (another drive on Windows). A message
 * that says which checkout was consulted should not also publish the home
 * directory and user name the absolute path would carry.
 */
export function directoryLabel(dir: string): string {
  const base = canonicalDir(process.cwd());
  const rel = path.relative(base, canonicalDir(dir));
  if (path.isAbsolute(rel)) return `"${dir.split(path.sep).join('/')}"`;
  if (rel === '') return '"." (the current directory)';
  return `"${rel.split(path.sep).join('/')}"`;
}

/** The sentence fragment naming the repository a refusal consulted. */
export function repositoryLabel(repoRoot: string): string {
  return `the repository at ${directoryLabel(repoRoot)}`;
}

/**
 * The worktree root, which every path in this module is expressed relative to.
 *
 * Running git at the root and passing root-relative paths keeps `..` out of
 * the pathspecs entirely, which matters because the config search walks
 * UPWARD from the scan directory: anchored anywhere else, half of the
 * candidate paths would be `../../.vault-guard.json`.
 */
function repoRootOf(startDir: string, ref: string): string {
  try {
    refuseCommittedRepository(startDir, fileSetGitEnv());
  } catch (err) {
    throw new TrustBaseError(err instanceof Error ? err.message : String(err));
  }
  const out = runGit(startDir, ['rev-parse', '--show-toplevel']);
  const root = out === null ? '' : out.trim();
  if (!root) {
    throw new TrustBaseError(
      `vault-guard: cannot read control inputs from base ref "${ref}": ` +
        `${directoryLabel(startDir)} is not inside a git worktree, so there is no base ref to ` +
        'read from. Pull-request mode needs a git checkout. Nothing was scanned.',
    );
  }
  return canonicalDir(root);
}

/**
 * Whether a path relative to the worktree root is a directory, or a submodule,
 * in the base commit. A git call that fails counts as yes, so the caller stops.
 */
export function isDirectoryAtBase(controls: Pick<TrustedControls, 'repoRoot' | 'baseCommit'>, name: string): boolean {
  const at = name.split(path.sep).join('/');
  const out = runGit(controls.repoRoot, ['ls-tree', '-d', '-z', '--full-tree', controls.baseCommit, '--', at]);
  return out === null || out !== '';
}

/**
 * Refuse a directory the change can point somewhere else.
 *
 * The config and the baseline are looked for from the run's directory upward.
 * A symlink inside the checkout, or a submodule, is content of the head: it
 * decides which directory that is, or which repository and so which base.
 */
function refuseMovedDirectory(startDir: string, repoRoot: string): void {
  const stop = (why: string, fix: string): TrustBaseError =>
    new TrustBaseError(
      `vault-guard: refusing to scan from ${directoryLabel(startDir)} in pull-request mode: ${why}, so the change ` +
        `being judged can decide which rules apply. ${fix} Nothing was scanned.`,
    );
  for (const route of [path.resolve(startDir), shellRouteTo(startDir)]) {
    const link = route === null ? null : linkInWorkingTree(route, repoRoot);
    if (link !== null) {
      throw stop(`it was reached through "${link}", a symlink in the checkout`, 'Run it from the directory that points to.');
    }
  }
  const outer = runGit(startDir, ['rev-parse', '--show-superproject-working-tree']);
  const gitDir = runGit(startDir, ['rev-parse', '--absolute-git-dir']);
  if (outer === null || gitDir === null) {
    throw stop('git could not say whether it is a submodule', 'Check the checkout.');
  }
  if (outer.trim() !== '' || isSubmoduleGitDir(gitDir.trim())) {
    throw stop('it is a submodule', "Scan it in its own repository's pull requests.");
  }
}

/**
 * Refuse the run unless the ref names a commit that is NOT the one being
 * judged.
 *
 * Two separate refusals, and the second is the one that matters.
 *
 * Resolving the ref at all is verified BEFORE any path is read, which is what
 * lets a path that is simply absent at the base be read as "no control input"
 * rather than as a broken setup. Without this order the two are the same
 * non-zero exit from git.
 *
 * The ref must then differ from HEAD, because a trust base that IS the head
 * commit puts the whole boundary back where it started: every control input
 * comes from the tree under judgment, no config change can ever differ from
 * its own base, and the run reports pull-request mode while scanning the pull
 * request against its own muting. Nothing about that state is visible in a
 * green tick.
 *
 * It is not a hypothetical typo. A workflow author writing
 * `--trust-base ${{ github.sha }}` gets exactly this, because on a
 * pull_request event with the default actions/checkout that SHA is the merge
 * commit, which is HEAD. The comparison is on the RESOLVED COMMITS rather than
 * on the spelling, since the same commit reached through a branch name, a tag
 * or a raw SHA is the same hole.
 *
 * AND THE TREES MUST DIFFER TOO, which the commit comparison alone does not
 * give. Two different commits can carry one identical tree, and then every
 * control input still comes from the tree under judgment while the commit
 * check waves it through. This is not a curiosity: what GitHub publishes as
 * refs/pull/N/merge is a merge commit whose tree, when the base has not moved
 * since the fork, IS the head branch's tree, and actions/checkout leaves that
 * commit checked out. A workflow passing
 * `--trust-base ${{ github.event.pull_request.head.sha }}` then names a
 * different commit holding the same tree, and the muting passes.
 *
 * Merging the base into the branch changes the head's tree, so a pull request
 * that does that is judged normally rather than swallowed by this rule.
 */
export function assertTrustBaseResolvable(repoRoot: string, ref: string): void {
  resolveTrustBase(repoRoot, ref);
}

/** The trust base of one run, resolved once. */
export interface ResolvedTrustBase {
  /** The name the run was given, for messages. */
  name: string;
  /** The commit id every base read of the run uses. */
  commit: string;
  /**
   * The full ref name the given name stood for, or null when it was a commit
   * id or an expression that names no ref.
   */
  refName: string | null;
}

/** A full object id, SHA-1 or SHA-256. */
const FULL_OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/** What may follow the name: parent steps and a peel to a commit, in any number. */
const ACCEPTED_SUFFIX = /^(?:~\d*|\^\d*|\^\{commit\})*$/;

const PASS_A_FULL_NAME =
  'Pass the full ref name (for example refs/remotes/origin/main) or the full commit id.';

function refuse(ref: string, why: string): TrustBaseError {
  return new TrustBaseError(`vault-guard: refusing "${ref}" as the trust base: ${why} Nothing was scanned.`);
}

interface ListedRef {
  refName: string;
  oid: string;
  /** The ref this one points at, or empty when it is not a symbolic ref. */
  symref: string;
}

/**
 * Those of the full ref names in `wanted` that exist, spelled exactly so.
 *
 * From the listing, never by looking a name up: git's lookup tries several
 * places in turn, so what it answers depends on which other refs exist.
 * Throws when git cannot list, which is not the same as no such ref.
 */
function listRefs(repoRoot: string, ref: string, wanted: string[]): ListedRef[] {
  const out = runGit(repoRoot, [
    'for-each-ref',
    '--format=%(objectname) %(refname) %(symref)',
    ...wanted,
  ]);
  if (out === null) {
    throw new TrustBaseError(
      `vault-guard: cannot read control inputs from base ref "${ref}": git could not list ` +
        `the refs of ${repositoryLabel(repoRoot)}. Nothing was scanned.`,
    );
  }
  const found: ListedRef[] = [];
  for (const line of out.split('\n')) {
    const [oid, refName, symref = ''] = line.split(' ');
    // A pattern also matches refs below it (refs/heads/a matches refs/heads/a/b).
    if (oid && refName && wanted.includes(refName)) found.push({ refName, oid, symref });
  }
  return found;
}

/**
 * The commit HEAD is at, or null when it has none. Not a plain lookup of
 * "HEAD": before the first commit that falls through to a tag of that name.
 */
function headCommit(repoRoot: string, ref: string): string | null {
  const branch = spawnSync('git', [...FORCED_GIT_CONFIG, 'symbolic-ref', '-q', 'HEAD'], {
    cwd: repoRoot,
    env: fileSetGitEnv(),
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // Exit 1 is git's answer for "HEAD is detached"; anything else is a failure.
  if (branch.status === 1) return resolve(repoRoot, 'HEAD', 'commit');
  if (branch.status !== 0) {
    throw new TrustBaseError(
      `vault-guard: cannot read control inputs from base ref "${ref}": git could not read HEAD in ` +
        `${repositoryLabel(repoRoot)}. Nothing was scanned.`,
    );
  }
  // The full name, and no other place. Not the listing: on a disk that ignores
  // case, HEAD can spell its branch differently from the way it is listed.
  const oid = runGit(repoRoot, ['show-ref', '--verify', '--hash', branch.stdout.trim()]);
  return oid === null ? null : resolve(repoRoot, oid.trim(), 'commit');
}

/** `refs/remotes/<remote>/HEAD` as a plain ref is a branch somebody named HEAD. */
function refusePlainRemoteHead(ref: string, found: ListedRef): void {
  if (/^refs\/remotes\/.+\/HEAD$/.test(found.refName) && found.symref === '') {
    throw refuse(
      ref,
      `${found.refName} is not a symbolic ref, so it is a branch named HEAD and not the ` +
        `default branch. ${PASS_A_FULL_NAME}`,
    );
  }
}

/**
 * The object the name part stands for and the ref it came from, or null when
 * there is no such thing.
 *
 * What is accepted is listed here, and everything else is refused. The other
 * way round, refusing each spelling that could be steered, was tried first,
 * and every review of it found another one.
 */
function resolveName(
  repoRoot: string,
  ref: string,
  name: string,
  head: string,
): { oid: string; refName: string | null } | null {
  if (name === 'HEAD') return { oid: head, refName: null };

  if (FULL_OBJECT_ID.test(name)) {
    // The other length is not an id here, and git would look it up as a name.
    if (name.length !== head.length) {
      throw refuse(
        ref,
        `it has ${name.length} digits, and commit ids in this repository have ${head.length}. ` +
          PASS_A_FULL_NAME,
      );
    }
    return { oid: name.toLowerCase(), refName: null };
  }

  if (name.startsWith('refs/')) {
    const [exact] = listRefs(repoRoot, ref, [name]);
    if (exact === undefined) return null;
    refusePlainRemoteHead(ref, exact);
    return { oid: exact.oid, refName: exact.refName };
  }

  // Before any ref is listed: a branch may carry any of these names, and must
  // not be what they mean.
  if (name === '@') {
    throw refuse(ref, 'it is another spelling of HEAD. Pass HEAD, with a parent step such as HEAD~1.');
  }
  if (/^[A-Z0-9_]*_HEAD$/.test(name) || /^(?:heads|tags|remotes)\//.test(name)) {
    throw refuse(ref, `git looks for "${name}" in more than one place. ${PASS_A_FULL_NAME}`);
  }
  const remoteList = runGit(repoRoot, ['remote']);
  if (remoteList === null) {
    throw refuse(ref, `git could not list the remotes of ${repositoryLabel(repoRoot)}.`);
  }
  const remotes = remoteList.split('\n').filter(remote => remote.length > 0);
  if (remotes.includes(name)) {
    throw refuse(ref, `it is the name of a remote, not of a branch. ${PASS_A_FULL_NAME}`);
  }

  const found = listRefs(repoRoot, ref, [
    `refs/heads/${name}`,
    `refs/remotes/${name}`,
    `refs/tags/${name}`,
  ]);
  if (found.length === 0) {
    const remote = `refs/remotes/origin/${name}`;
    if (listRefs(repoRoot, ref, [remote]).length > 0) {
      throw refuse(ref, `no local branch has that name here. The remote branch is ${remote}: pass that.`);
    }
    return null;
  }
  if (found.length > 1) {
    throw refuse(
      ref,
      `the name is ambiguous in ${repositoryLabel(repoRoot)}. It matches ${found.length} refs ` +
        `(${found.map(f => f.refName).join(', ')}), and git picks between them by namespace ` +
        `order, not by which one is the base branch. ${PASS_A_FULL_NAME}`,
    );
  }
  const [only] = found;
  const notFetched =
    'In CI, fetch the base branch (actions/checkout with fetch-depth: 0). ' +
    `If that is the one you mean, pass ${only.refName}.`;
  if (only.refName.startsWith('refs/tags/')) {
    throw refuse(
      ref,
      `the only match is the tag ${only.refName}, and a tag can stand in for a branch that ` +
        `was not fetched. ${notFetched}`,
    );
  }
  // `origin` whether or not it is configured: a job can fetch by URL alone.
  const likeRemote = ['origin', ...remotes].some(remote => name.startsWith(`${remote}/`));
  if (only.refName.startsWith('refs/heads/') && likeRemote) {
    throw refuse(
      ref,
      `it is written like a remote branch, and the only match is the local branch ` +
        `${only.refName}. ${notFetched}`,
    );
  }
  refusePlainRemoteHead(ref, only);
  return { oid: only.oid, refName: only.refName };
}

/**
 * Resolve the trust base ONCE, to a commit id, from a name that can mean one
 * thing only.
 *
 * Every later read of the base (the config, the baseline, the listings) takes
 * the commit id this returns, never the name again: a name is looked up each
 * time it is used, and the run's inputs must all come from one commit.
 *
 * Accepted: a full commit id, a full ref name (`refs/...`), a short name that
 * is one branch or one remote branch and no tag, and `HEAD`. Each may be
 * followed by parent steps (`~1`, `^2`), which are applied to the object id and
 * never to the name. Everything else is refused.
 */
export function resolveTrustBase(repoRoot: string, ref: string): ResolvedTrustBase {
  // A ref beginning with a dash would be handed to git as an OPTION rather
  // than as a revision.
  if (ref.startsWith('-')) {
    throw refuse(
      ref,
      'a ref may not begin with a dash, because git would read it as an option rather than as a revision.',
    );
  }
  if (ref.includes(':')) {
    // `rev:path` names a file, and `:/text` searches commit messages across
    // every ref, the pull request's own commits included.
    throw refuse(
      ref,
      `a revision with a colon names a path or a commit-message search, not a base commit. ${PASS_A_FULL_NAME}`,
    );
  }
  const cut = ref.search(/[\^~]/);
  const name = cut === -1 ? ref : ref.slice(0, cut);
  const suffix = cut === -1 ? '' : ref.slice(cut);
  if (name === '' || /[\s\p{Cc}\\]|\.\.|@\{/u.test(ref) || !ACCEPTED_SUFFIX.test(suffix)) {
    throw refuse(
      ref,
      'it is not a branch, a full ref name or a full commit id, with at most parent steps such ' +
        `as ~1 after it. ${PASS_A_FULL_NAME}`,
    );
  }

  const head = headCommit(repoRoot, ref);
  if (head === null) {
    // No head commit to compare against, so the one property that makes
    // pull-request mode mean anything cannot be established. Fail closed:
    // this is could-not-run, not a quiet downgrade to trusting the head.
    throw new TrustBaseError(
      `vault-guard: cannot resolve HEAD to compare against base ref "${ref}": ` +
        `${repositoryLabel(repoRoot)} has no commit at HEAD. Pull-request mode needs ` +
        'both a base commit and a head commit. Nothing was scanned.',
    );
  }

  const named = resolveName(repoRoot, ref, name, head);
  const base = named === null ? null : resolve(repoRoot, `${named.oid}${suffix}`, 'commit');

  if (named === null || base === null) {
    throw new TrustBaseError(
      `vault-guard: cannot read control inputs from base ref "${ref}": it does ` +
        `not resolve to a commit in ${repositoryLabel(repoRoot)}, the checkout this ` +
        'run consulted. Nothing was scanned. In CI, ' +
        'fetch the base branch (actions/checkout with fetch-depth: 0) before ' +
        'running the gate. A shortened commit id is not accepted: pass the full one.',
    );
  }

  if (base === head) {
    throw new TrustBaseError(
      `vault-guard: refusing "${ref}" as the trust base: it resolves to ${head}, ` +
        'the same commit as HEAD, so every control input would come from the tree ' +
        'being scanned and pull-request mode would be off while still reporting as ' +
        'on. Pass the base branch (for example refs/remotes/origin/main), not the head commit: ' +
        'on a pull_request event github.sha is the merge commit, which is HEAD. ' +
        'Nothing was scanned.',
    );
  }

  // By commit id on both sides: the names were resolved above and are not
  // looked up again.
  const baseTree = resolve(repoRoot, base, 'tree');
  const headTree = resolve(repoRoot, head, 'tree');
  if (baseTree === null || headTree === null) {
    throw new TrustBaseError(
      `vault-guard: cannot read control inputs from base ref "${ref}": git could not read the tree of ` +
        `the base commit or of HEAD in ${repositoryLabel(repoRoot)}. Nothing was scanned.`,
    );
  }
  if (baseTree === headTree) {
    throw new TrustBaseError(
      `vault-guard: refusing "${ref}" as the trust base: it is a different ` +
        `commit from HEAD but carries an identical tree (${headTree}), so every ` +
        'control input would come from the tree being scanned and there would be ' +
        'nothing for pull-request mode to compare. A pull request\'s merge ref ' +
        'looks exactly like this when the base has not moved. Pass the base ' +
        'branch (for example refs/remotes/origin/main), not the head or merge commit. ' +
        'Nothing was scanned.',
    );
  }
  return { name: ref, commit: base, refName: named.refName };
}

export interface ControlFile {
  /** Path relative to the worktree root, as it exists at that side. */
  path: string;
  /** Blob contents. For a symlink this is the LINK TARGET, not the file. */
  text: string;
  /**
   * The git file mode: 100644 a regular file, 100755 an executable one,
   * 120000 a symlink, 160000 a submodule, 040000 a directory.
   *
   * Carried because the CONTENT of a control input is not the whole of it.
   * Replacing the config with a symlink whose target holds the base config's
   * exact bytes changes nothing a content comparison can see, and that is the
   * first half of a two-step: land the link, then edit the link target in a
   * later pull request where the config path never appears in the diff at all.
   */
  mode: string;
  /** The git object type: blob, tree, or commit. */
  type: string;
}

/** True for the two modes that mean an ordinary file git will hand back. */
export function isRegularFileMode(mode: string): boolean {
  return mode === '100644' || mode === '100755';
}

/**
 * The tree entry for one path at a ref, or null when the ref has no such path.
 *
 * ls-tree rather than `git show` alone, because `git show ref:path` on a
 * symlink prints the link target and says nothing about the entry being a
 * link. The mode is the only place that fact lives.
 *
 * Every caller passes a commit that already resolved, so a listing git cannot
 * give is a refusal, never an absent file.
 */
function treeEntry(
  repoRoot: string,
  ref: string,
  relativePath: string,
): { mode: string; type: string; id: string } | null {
  const out = runGit(repoRoot, ['ls-tree', ref, '--', `./${relativePath}`]);
  if (out === null) throw unreadableControlFile(repoRoot, ref, relativePath);
  const line = out.split('\n').find(candidate => candidate.trim().length > 0);
  if (line === undefined) return null;
  const [mode, type, id] = line.split(/\s+/);
  if (!mode || !type || !id) throw unreadableControlFile(repoRoot, ref, relativePath);
  return { mode, type, id };
}

/** A control file git lists, or should list, and cannot read. */
function unreadableControlFile(repoRoot: string, ref: string, relativePath: string): TrustBaseError {
  return new TrustBaseError(
    `vault-guard: could not read ${relativePath} at "${ref}" in ${repositoryLabel(repoRoot)}, so what ` +
      'it says there is not known. Nothing was scanned. In CI, check out the full history ' +
      '(actions/checkout with fetch-depth: 0); locally, git fsck names a missing or damaged object.',
  );
}

/**
 * One file's contents at a ref, or null when the ref does not carry it.
 *
 * The `./` is load-bearing. It keeps the argument out of git's revision
 * grammar, where a path is otherwise free to be read as a stage reference,
 * and it anchors resolution at the directory git is run in. The `--` says the
 * argument is a revision: a checkout can hold a file whose own path is this
 * spec, and without it git refuses to choose. The control files themselves are
 * read by object id instead, in {@link controlFileAt}.
 */
export function readFileAtRef(
  repoRoot: string,
  ref: string,
  relativePath: string,
): string | null {
  return runGit(repoRoot, ['show', `${ref}:./${relativePath}`, '--']);
}

function controlFileAt(
  repoRoot: string,
  ref: string,
  relativePath: string,
): ControlFile | null {
  const entry = treeEntry(repoRoot, ref, relativePath);
  if (entry === null) return null;
  // A non-blob (a directory, a submodule) has no contents to read, and the
  // empty string keeps it distinguishable from a missing entry while the mode
  // carries what it actually is.
  const text = entry.type === 'blob' ? runGit(repoRoot, ['cat-file', 'blob', entry.id]) : '';
  if (text === null) throw unreadableControlFile(repoRoot, ref, relativePath);
  return { path: relativePath, text, mode: entry.mode, type: entry.type };
}

/**
 * The nearest control file on the same search walk `loadConfig` uses, read at
 * a ref rather than off disk.
 *
 * BOTH sides of the comparison go through this, base and head alike. Reading
 * the head from the working tree instead would follow symlinks: the base side
 * would then hold a link target string while the head side held the linked
 * file's contents, the two would compare equal, and a pull request that turned
 * the config into a symlink would be reported as having changed no control
 * input at all. One reader for both sides is the only way the two can be
 * compared on equal terms. It also means an uncommitted local edit is not
 * mistaken for something the pull request proposes.
 */
function findControlFileAtRef(
  repoRoot: string,
  ref: string,
  searchDirs: string[],
  filenames: readonly string[],
): ControlFile | null {
  for (const dir of searchDirs) {
    for (const filename of filenames) {
      const rel = path.posix.join(dir, filename);
      const found = controlFileAt(repoRoot, ref, rel);
      if (found !== null) return found;
    }
  }
  return null;
}

/**
 * The config search directories, as worktree-root-relative posix paths,
 * nearest to the scan directory first.
 *
 * Derived from {@link listConfigSearchDirs} so the walk policy has exactly one
 * definition: never above the repository root, nearest directory wins. What
 * changes here is only where each directory is LOOKED UP, which is a git tree
 * rather than the filesystem, so a directory that exists in one and not the
 * other is handled by the lookup returning nothing.
 */
function searchDirsRelativeToRoot(startDir: string, repoRoot: string): string[] {
  const out: string[] = [];
  for (const dir of listConfigSearchDirs(canonicalDir(startDir))) {
    const rel = path.relative(repoRoot, canonicalDir(dir)).split(path.sep).join('/');
    if (climbsOut(rel) || path.isAbsolute(rel)) continue;
    out.push(rel === '' ? '.' : rel);
  }
  return out;
}

/**
 * Whether two control documents differ in what they SAY.
 *
 * Compared as parsed documents rather than as bytes, so a reflowed array or a
 * changed indent is not reported as a proposal to loosen the gate; a report
 * that cries wolf on whitespace is a report reviewers learn to skip. When
 * either side will not parse, the raw text is compared instead, which is the
 * fail-closed direction: an unparseable head config is reported as a change
 * rather than quietly matching.
 */
function documentsDiffer(base: string | null, head: string | null): boolean {
  if (base === null && head === null) return false;
  if (base === null || head === null) return true;
  try {
    return JSON.stringify(JSON.parse(base) ?? null) !== JSON.stringify(JSON.parse(head) ?? null);
  } catch {
    return base !== head;
  }
}

/** What kind of file the head made a control input into, when that changed. */
export type ControlShapeChange = 'symlink' | 'not-a-file' | 'removed' | 'mode';

/**
 * How the head changed the SHAPE of a control input, or null when it did not.
 *
 * Distinct from a content change because the shape is the part a content
 * comparison is blind to, and because each of these deserves its own sentence
 * in the report: "the config is now a link" and "the config now has the
 * execute bit" are not the same news.
 */
function shapeChange(
  base: ControlFile | null,
  head: ControlFile | null,
): ControlShapeChange | null {
  if (head === null) return base === null ? null : 'removed';
  if (head.mode === '120000') return 'symlink';
  if (!isRegularFileMode(head.mode)) return 'not-a-file';
  if (base !== null && base.mode !== head.mode) return 'mode';
  return null;
}

/** One line naming a shape change, for the proposals list. */
function shapeProposal(input: string, change: ControlShapeChange): string {
  switch (change) {
    case 'symlink':
      return `${input} is a symlink at the head commit, not a regular file`;
    case 'not-a-file':
      return `${input} is not a regular file at the head commit`;
    case 'removed':
      return `${input} removed in this pull request`;
    case 'mode':
      return `${input} file mode changed in this pull request`;
  }
}

function asObject(text: string | null): Record<string, unknown> | null {
  if (text === null) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [];
}

/**
 * The ignore entries, each tagged with the list it sits in, so an entry moved
 * from `patterns` to `paths` counts as added there: the two lists match
 * different things, and a move is a change in what is muted.
 */
function ignoreEntries(config: Record<string, unknown> | null): string[] {
  if (config === null) return [];
  const ignore = config.ignore;
  if (ignore === null || typeof ignore !== 'object' || Array.isArray(ignore)) return [];
  const o = ignore as Record<string, unknown>;
  return [
    ...stringList(o.paths).map(p => `paths\0${p}`),
    ...stringList(o.patterns).map(p => `patterns\0${p}`),
  ];
}

/** The top-level keys a valid config may carry, in the order the summary names them. */
const KNOWN_CONFIG_KEYS: readonly string[] = [
  'ignore',
  'fail_on',
  'severity_overrides',
  'extra_patterns',
  'entropy_threshold',
  'extra_patterns_unsafe',
];

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

const FAIL_ON_STRICTNESS: Record<FailOnThreshold, number> = {
  low: 4,
  medium: 3,
  high: 2,
  critical: 1,
  none: 0,
};

function failOnOf(config: Record<string, unknown> | null): FailOnThreshold {
  const v = config?.fail_on;
  return isFailOnThreshold(v) ? v : DEFAULT_FAIL_ON;
}

/** Severity order for overrides; `off` mutes the rule, so it is the lowest. */
const OVERRIDE_RANK: Record<string, number> = { off: 0, low: 1, medium: 2, high: 3, critical: 4 };

/**
 * How the head's severity overrides differ from the base's, per rule id: an
 * override added or removed, an existing one moved down (toward `off`, a
 * loosening) or up, or changed to something that is not a severity at all.
 */
function overrideChanges(
  base: unknown,
  head: unknown,
): { added: number; removed: number; lowered: number; raised: number; changed: number } {
  const asRecord = (v: unknown): Record<string, unknown> =>
    v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const b = asRecord(base);
  const h = asRecord(head);
  const own = (o: Record<string, unknown>, k: string): boolean =>
    Object.prototype.hasOwnProperty.call(o, k);
  const out = { added: 0, removed: 0, lowered: 0, raised: 0, changed: 0 };
  for (const [key, value] of Object.entries(h)) {
    if (!own(b, key)) {
      out.added++;
      continue;
    }
    if (b[key] === value) continue;
    const from = typeof b[key] === 'string' && own(OVERRIDE_RANK, b[key] as string) ? OVERRIDE_RANK[b[key] as string] : null;
    const to = typeof value === 'string' && own(OVERRIDE_RANK, value) ? OVERRIDE_RANK[value] : null;
    if (from === null || to === null) out.changed++;
    else if (to < from) out.lowered++;
    else out.raised++;
  }
  for (const key of Object.keys(b)) if (!own(h, key)) out.removed++;
  return out;
}

/**
 * What changed in one top-level config key, as summary phrases. Never empty
 * for a key whose value differs: when no specific phrase fits, the key is
 * named as changed. Values are printed only where they are numbers.
 */
function keyChangePhrases(
  key: string,
  base: Record<string, unknown> | null,
  head: Record<string, unknown>,
): string[] {
  const out: string[] = [];
  switch (key) {
    case 'ignore': {
      const b = new Set(ignoreEntries(base));
      const h = new Set(ignoreEntries(head));
      const added = [...h].filter(p => !b.has(p)).length;
      const removed = [...b].filter(p => !h.has(p)).length;
      if (added > 0) out.push(`${plural(added, 'pattern', 'patterns')} added to ignore`);
      if (removed > 0) out.push(`${plural(removed, 'pattern', 'patterns')} removed from ignore`);
      break;
    }
    case 'fail_on': {
      const b = FAIL_ON_STRICTNESS[failOnOf(base)];
      const h = FAIL_ON_STRICTNESS[failOnOf(head)];
      if (h < b) out.push('fail_on lowered');
      else if (h > b) out.push('fail_on raised');
      break;
    }
    case 'severity_overrides': {
      const c = overrideChanges(base?.severity_overrides, head.severity_overrides);
      const say = (n: number, verb: string): void => {
        if (n > 0) out.push(`${plural(n, 'severity override', 'severity overrides')} ${verb}`);
      };
      say(c.added, 'added');
      say(c.lowered, 'lowered');
      say(c.raised, 'raised');
      say(c.changed, 'changed');
      say(c.removed, 'removed');
      break;
    }
    case 'extra_patterns': {
      const b = Array.isArray(base?.extra_patterns) ? base.extra_patterns.length : 0;
      const h = Array.isArray(head.extra_patterns) ? head.extra_patterns.length : 0;
      if (h > b) out.push(`${plural(h - b, 'extra pattern', 'extra patterns')} added`);
      else if (h < b) out.push(`${plural(b - h, 'extra pattern', 'extra patterns')} removed`);
      break;
    }
    case 'entropy_threshold': {
      const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
      const num = (v: unknown): number => (isNum(v) ? v : DEFAULT_ENTROPY_THRESHOLD);
      const b = num(base?.entropy_threshold);
      const raw = head.entropy_threshold;
      if (raw !== undefined && raw !== null && !isNum(raw)) {
        // An invalid head value is not a move to the default: say what it is.
        out.push(`entropy_threshold changed (not a number at the head; the base rules use ${b})`);
        break;
      }
      const h = num(raw);
      if (h > b) out.push(`entropy_threshold raised from ${b} to ${h}`);
      else if (h < b) out.push(`entropy_threshold lowered from ${b} to ${h}`);
      break;
    }
    case 'extra_patterns_unsafe': {
      const b = base?.extra_patterns_unsafe === true;
      const h = head.extra_patterns_unsafe === true;
      if (h && !b) out.push('extra_patterns_unsafe turned on');
      else if (b && !h) out.push('extra_patterns_unsafe turned off');
      break;
    }
  }
  if (out.length === 0) out.push(`${key} changed`);
  return out;
}

/**
 * A short parenthetical for the config proposal line, or the empty string.
 *
 * Complete at the level of the top-level key: every key whose value differs
 * between the base and the head is named, with a count or a direction where
 * one is cheap to give, and as "changed" where it is not (audit 2026-10-27
 * NB2: the summary used to name four levers, so a raised entropy_threshold
 * printed a line a reviewer would read as the whole story). An unrecognised
 * key is counted, never echoed, because its name is head-controlled text.
 * The phrases are a reading aid; the full diff is one `git diff` away and is
 * the authority.
 */
function summariseConfigChange(
  baseText: string | null,
  headText: string | null,
  basePath: string | null,
  headPath: string | null,
): string {
  const parts: string[] = [];
  if (basePath !== null && headPath !== null && basePath !== headPath) {
    parts.push(
      `read from ${printablePath(headPath)} at the head instead of ${printablePath(basePath)}`,
    );
  }

  const base = asObject(baseText);
  const head = asObject(headText);
  if (head === null) {
    if (headText !== null) parts.push('not a JSON object at the head, so nothing more could be summarised');
    return parts.length === 0 ? '' : ` (${parts.join(', ')})`;
  }

  for (const key of KNOWN_CONFIG_KEYS) {
    if (!sameJson(base?.[key], head[key])) parts.push(...keyChangePhrases(key, base, head));
  }

  const unknown = new Set(
    [...Object.keys(base ?? {}), ...Object.keys(head)].filter(k => !KNOWN_CONFIG_KEYS.includes(k)),
  );
  const unknownChanged = [...unknown].filter(k => !sameJson(base?.[k], head[k])).length;
  if (unknownChanged > 0) {
    parts.push(`${plural(unknownChanged, 'unrecognised top-level key', 'unrecognised top-level keys')} changed`);
  }

  return parts.length === 0 ? '' : ` (${parts.join(', ')})`;
}

/**
 * The same, for the baseline: how many keys the head added or dropped. When
 * either side carries an `entries` list the entries are what is counted,
 * since that is what a 1.10 reader matches on; otherwise the positional
 * fingerprints.
 */
function summariseBaselineChange(baseText: string | null, headText: string | null): string {
  if (headText === null) return '';
  const baseDoc = parseBaselineText(baseText ?? '{}');
  const headDoc = parseBaselineText(headText);
  const useEntries = baseDoc.entries !== null || headDoc.entries !== null;
  const keys = (d: typeof baseDoc): Set<string> =>
    useEntries ? new Set((d.entries ?? []).map(e => e.fingerprint)) : d.fingerprints;
  const base = keys(baseDoc);
  const head = keys(headDoc);
  let added = 0;
  for (const fp of head) if (!base.has(fp)) added++;
  let removed = 0;
  for (const fp of base) if (!head.has(fp)) removed++;
  const parts: string[] = [];
  if (added > 0) parts.push(`${added} baseline entr${added === 1 ? 'y' : 'ies'} added`);
  if (removed > 0) parts.push(`${removed} baseline entr${removed === 1 ? 'y' : 'ies'} removed`);
  return parts.length === 0 ? '' : ` (${parts.join(', ')})`;
}

export interface TrustedControls {
  /** The ref every control input was taken from, as the run was given it. */
  ref: string;
  /** The commit id that name resolved to, once: what every base read used. */
  baseCommit: string;
  /** The full ref name `ref` stood for, or null for a commit id or an expression naming no ref. */
  baseRefName: string | null;
  /** The worktree root, which `trackedFiles` and the control paths are anchored to. */
  repoRoot: string;
  /** The base ref's config, validated, or `{}` when the base ref carries none. */
  config: VaultGuardConfig;
  /** Worktree-root-relative path the base config came from, or null. */
  configPath: string | null;
  /** The base ref's baseline fingerprints. Empty when the base carries none. */
  baseline: Set<string>;
  /**
   * The base ref's baseline `entries` list, or null when it has none (then
   * `baseline` is matched positionally). The reader must be handed this, not
   * only the positional set: a 1.10 baseline is matched on its entries alone.
   */
  baselineEntries: BaselineEntry[] | null;
  /** Worktree-root-relative path the base baseline came from, or null. */
  baselinePath: string | null;
  /** Set when the BASE baseline exists but does not parse. Reported, not fatal. */
  baselineParseError: string | null;
  /** True when the head proposes a different config, in content or in shape. */
  configChanged: boolean;
  /** True when the head proposes a different baseline. */
  baselineChanged: boolean;
  /** How the head changed the config file's type or mode, or null. */
  configShapeChange: ControlShapeChange | null;
  /** The same for the baseline file. */
  baselineShapeChange: ControlShapeChange | null;
  /** One line per control input the head proposes to change. */
  proposals: string[];
  /**
   * Every regular file in the HEAD tree, absolute. The file set a pull-request
   * run scans is this filtered the way the walk filters, so a `.gitignore` the
   * head added cannot remove a committed file from it.
   */
  headTreeFiles: string[];
  /** The HEAD tree blob of each file in {@link headTreeFiles}: what the run reads. */
  headBlobs: Map<string, string>;
  /** True when any `.gitattributes`, at any depth, differs between the base ref and HEAD. */
  attributesChanged: boolean;
  /** Those paths, sorted, root-relative. */
  attributesPaths: string[];
}

/**
 * Characters JSON.stringify leaves raw that still change how a line reads:
 * C1 controls, and the bidi marks, embeddings, overrides and isolates that
 * can make a path display in a different order from its bytes.
 */
const INVISIBLE_LAYOUT = /[\u0080-\u009f؜‎‏‪-‮⁦-⁩]/g;

/**
 * A path for a proposal line: JSON-escaped when it holds a C0 or C1 control
 * character, DEL or a bidi control, with the ones JSON.stringify would leave
 * raw written as \u escapes. The path is head-controlled text.
 */
function printablePath(p: string): string {
  // eslint-disable-next-line no-control-regex
  if (!/[\u0000-\u001f\u007f]/.test(p) && !new RegExp(INVISIBLE_LAYOUT.source).test(p)) return p;
  return JSON.stringify(p).replace(
    INVISIBLE_LAYOUT,
    c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/**
 * Every `.gitattributes` the head added, removed, modified or retyped against
 * the base commit (design 2026-10-12, section 3). `**` matches zero or more
 * directories, so the root file is included; `icase` errs toward reporting a
 * `.GitAttributes` a case-insensitive checkout would honour. Throws
 * {@link TrustBaseError} when git fails: a run that cannot tell is could-not-run.
 */
function attributesChanges(
  repoRoot: string,
  base: ResolvedTrustBase,
): Array<{ path: string; newMode: string; status: string }> {
  return changedPathsAgainstBase(repoRoot, base, ['.gitattributes'], '.gitattributes');
}

/**
 * Every config or baseline file, at any depth, the head added, removed,
 * modified or retyped against the base commit. The same diff, the same `icase`
 * and the same fail-closed handling as {@link attributesChanges}: a
 * `.Vault-Guard.json` is what a case-insensitive checkout would read.
 */
function controlFileChanges(
  repoRoot: string,
  base: ResolvedTrustBase,
): Array<{ path: string; newMode: string; status: string }> {
  return changedPathsAgainstBase(
    repoRoot,
    base,
    [...CONFIG_FILENAMES, BASELINE_FILENAME],
    'the vault-guard config and baseline files',
  );
}

/** A listing failure as the could-not-run error pull-request mode reports. */
function asTrustBaseError(e: unknown): never {
  if (e instanceof PathListingError) throw new TrustBaseError(e.message);
  throw e;
}

function changedPathsAgainstBase(
  repoRoot: string,
  base: ResolvedTrustBase,
  basenames: readonly string[],
  what: string,
): Array<{ path: string; newMode: string; status: string }> {
  // The base by the commit id the run resolved, never by name a second time.
  const argv = [
    ...FORCED_GIT_CONFIG,
    'diff-tree', '-r', '-z', '--raw', '--no-abbrev', '--no-renames',
    base.commit, 'HEAD', '--', ...basenames.map(name => `:(glob,icase)**/${name}`),
  ];
  // Bytes, decoded only once they are known to be valid UTF-8 (utils/git-paths.ts).
  const r = spawnSync('git', argv, {
    cwd: repoRoot,
    env: fileSetGitEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: HEAD_TREE_LISTING_MAX_BYTES,
  });
  if (r.error !== undefined || r.status !== 0) {
    const stderr = Buffer.isBuffer(r.stderr) ? r.stderr.toString('utf-8').trim() : '';
    throw new TrustBaseError(
      `vault-guard: could not compare ${what} between base ref "${base.name}" and HEAD: ` +
        `${stderr.length > 0 ? stderr : String(r.error ?? `git exited with status ${String(r.status)}`)}. ` +
        'Nothing was scanned.',
    );
  }
  const listing = `the comparison of ${what} between base ref "${base.name}" and HEAD`;
  try {
    return parseRawDiff(decodeListing(r.stdout, listing), listing);
  } catch (e) {
    return asTrustBaseError(e);
  }
}

/**
 * Parse `git diff-tree --raw -z --no-renames` output: `:<old mode> <new mode>
 * <old id> <new id> <status>` NUL `<path>` NUL per change. Every record is
 * accounted for: one that is not in that shape throws, since a parser that
 * stops at the first record it does not expect returns a short list that
 * reads like a complete one.
 */
export function parseRawDiff(
  text: string,
  listing: string,
): Array<{ path: string; newMode: string; status: string }> {
  const parts = text.split('\0');
  // Each record ends with a NUL, so a well-formed listing splits into pairs
  // followed by one empty string.
  if (parts.pop() !== '') throw new PathListingError('malformed', escapePathText(text.slice(-80)), listing);
  if (parts.length % 2 !== 0) {
    throw new PathListingError('malformed', escapePathText(parts[parts.length - 1] ?? ''), listing);
  }
  const out: Array<{ path: string; newMode: string; status: string }> = [];
  const seen = new Set<string>();
  for (let i = 0; i < parts.length; i += 2) {
    const meta = parts[i];
    const fields = meta.startsWith(':') ? meta.slice(1).split(' ') : [];
    const p = parts[i + 1];
    if (fields.length !== 5 || fields[4].length !== 1 || p.length === 0) {
      throw new PathListingError('malformed', escapePathText(meta), listing);
    }
    if (seen.has(p)) throw new PathListingError('duplicate', escapePathText(p), listing);
    seen.add(p);
    out.push({ path: p, newMode: fields[1], status: fields[4] });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * The proposal line for control files the config and baseline lines do not
 * already describe, or none. A path the run compared as its config or its
 * baseline, on either side, has its own line and is left out here.
 */
function otherControlFilesProposals(
  changes: Array<{ path: string }>,
  described: ReadonlySet<string>,
): string[] {
  const rest = changes.filter(c => !described.has(c.path));
  if (rest.length === 0) return [];
  const names = rest.slice(0, 3).map(c => printablePath(c.path));
  const more = rest.length > 3 ? `, and ${rest.length - 3} more` : '';
  return [
    `${OTHER_CONTROL_FILES_LINE} (${plural(rest.length, 'file', 'files')}: ${names.join(', ')}${more})`,
  ];
}

/** The proposal lines for the attributes changes, or none. */
function attributesProposals(changes: Array<{ path: string; newMode: string }>): string[] {
  if (changes.length === 0) return [];
  const names = changes.slice(0, 3).map(c => printablePath(c.path));
  const more = changes.length > 3 ? `, and ${changes.length - 3} more` : '';
  const lines = [
    `${ATTRIBUTES_PROPOSAL_LINE} (${changes.length} file${changes.length === 1 ? '' : 's'}: ${names.join(', ')}${more})`,
  ];
  for (const c of changes) {
    if (c.newMode === '000000' || isRegularFileMode(c.newMode)) continue;
    const input = `.gitattributes at ${printablePath(c.path)}`;
    lines.push(shapeProposal(input, c.newMode === '120000' ? 'symlink' : 'not-a-file'));
  }
  return lines;
}

/**
 * Every regular file in the HEAD tree, absolute.
 *
 * `ls-tree -r HEAD`, not `ls-files`. `ls-files` reports the INDEX, which is
 * local state the ref being judged says nothing about, and it is the wrong
 * side of the boundary in both directions:
 *
 *  - `git rm --cached src/leak.ts` drops a path from the index while leaving
 *    the file on disk and in HEAD. Read from the index, the scan lost it.
 *    That is a mute costing one command, with the file exactly where it was.
 *  - A staged but uncommitted file is in the index and not in the head tree,
 *    so reading the index scans something this pull request has not proposed.
 *    `scan --staged` is the command that reads the index; it is a different
 *    gate with a different job.
 *
 * The mode and type are read here rather than inferred later, so a symlink
 * (120000) and a submodule gitlink (160000) never enter the list at all.
 *
 * `-z` gives NUL-separated, unquoted, verbatim paths, so entries are used
 * exactly as git produced them; trimming would corrupt the legal if unusual
 * filename with leading or trailing whitespace into a path that does not
 * exist. Each record is `<mode> SP <type> SP <object> TAB <path>`.
 */
export function listHeadTreeFiles(repoRoot: string): string[] {
  return [...listHeadTreeBlobs(repoRoot).keys()];
}

/** The `maxBuffer` of the HEAD tree listing, the same 512 MiB the plain file set allows. */
export const HEAD_TREE_LISTING_MAX_BYTES = 512 * 1024 * 1024;

/**
 * {@link listHeadTreeFiles} with each file's blob object id, which is what a
 * pull-request run reads its content from (design 2026-10-12, 2.3).
 *
 * Throws {@link TrustBaseError} when `ls-tree` fails, including output over
 * its buffer. It used to return `[]`, and only the zero-files backstop turned
 * that into exit 2, and only when no other target scanned a file.
 *
 * `options.maxBytes` is internal: production always uses
 * {@link HEAD_TREE_LISTING_MAX_BYTES}; the tests pass a small limit so the
 * overflow case does not need half a gigabyte of listing.
 */
export function listHeadTreeBlobs(
  repoRoot: string,
  options: { maxBytes?: number } = {},
): Map<string, string> {
  const maxBytes = options.maxBytes ?? HEAD_TREE_LISTING_MAX_BYTES;
  // Read as bytes and parsed record by record: a listing near the buffer
  // limit is longer than the longest string the engine can build, so the
  // whole output is never turned into one string.
  const r = spawnSync('git', [...FORCED_GIT_CONFIG, 'ls-tree', '-r', '-z', 'HEAD'], {
    cwd: repoRoot,
    env: fileSetGitEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: maxBytes,
  });
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOBUFS') {
    const limit = maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / 1024 / 1024)} MiB` : `${maxBytes} bytes`;
    throw new TrustBaseError(
      'vault-guard: the HEAD tree listing (git ls-tree -r HEAD) was too large to read: it ' +
        `is over ${limit}. Nothing was scanned.`,
    );
  }
  if (r.error !== undefined || r.status !== 0) {
    const stderr = Buffer.isBuffer(r.stderr) ? r.stderr.toString('utf-8').trim() : '';
    throw new TrustBaseError(
      `vault-guard: could not list the HEAD tree (git ls-tree -r HEAD): ` +
        `${stderr.length > 0 ? stderr : String(r.error ?? `git exited with status ${String(r.status)}`)}. ` +
        'Nothing was scanned.',
    );
  }
  try {
    return parseTreeListing(r.stdout, repoRoot);
  } catch (e) {
    return asTrustBaseError(e);
  }
}

const HEAD_TREE = 'the HEAD tree';

/**
 * Parse `git ls-tree -r -z` output into the absolute path and blob id of
 * every regular file.
 *
 * Three things stop the listing, each a {@link PathListingError}:
 *
 *  - a path that is not valid UTF-8. The map is keyed by the decoded path,
 *    and decoding replaces a bad sequence with U+FFFD, so such a path can
 *    decode to the same string as another entry's. Every entry is checked,
 *    whatever its type, since a directory, link or submodule under such a
 *    name is as much a path the run cannot name;
 *  - two entries with one path, however that came about (the same name twice
 *    in one tree object, a component that resolves to another entry's path);
 *  - a record that is not `<mode> SP <type> SP <object> TAB <path>`.
 *
 * Exported for the tests, which build listings no checkout could produce.
 */
export function parseTreeListing(out: Buffer, repoRoot: string): Map<string, string> {
  const files = new Map<string, string>();
  const seen = new Set<string>();
  for (let start = 0; start < out.length; ) {
    let end = out.indexOf(0, start);
    if (end === -1) end = out.length;
    const record = out.subarray(start, end);
    start = end + 1;
    if (record.length === 0) continue;
    const tab = record.indexOf(0x09);
    const meta = tab === -1 ? [] : record.toString('latin1', 0, tab).split(' ');
    if (tab === -1 || tab === record.length - 1 || meta.length !== 3 || !/^[0-7]{6}$/.test(meta[0]) || !FULL_OBJECT_ID.test(meta[2])) {
      throw new PathListingError('malformed', escapePathBytes(record), HEAD_TREE);
    }
    const rel = decodePathBytes(record.subarray(tab + 1), HEAD_TREE);
    const abs = path.resolve(repoRoot, rel);
    if (seen.has(abs)) throw new PathListingError('duplicate', escapePathText(rel), HEAD_TREE);
    seen.add(abs);
    const [mode, type, oid] = meta;
    if (type !== 'blob' || !isRegularFileMode(mode)) continue;
    files.set(abs, oid);
  }
  return files;
}

/**
 * Every control input for one pull-request run, taken from the base ref.
 *
 * Throws TrustBaseError when the ref will not resolve or names the tree being
 * scanned, and ConfigError when the BASE config will not parse or validate.
 * Both are could-not-run: exit 2, nothing scanned. A base config that does not
 * validate cannot be waved through by falling back to the defaults, because
 * the defaults may be looser than what the project committed, and a gate that
 * silently loosens itself when a file is malformed is a gate anyone can
 * loosen.
 */
export function loadTrustedControls(startDir: string, ref: string): TrustedControls {
  const repoRoot = repoRootOf(startDir, ref);
  refuseMovedDirectory(startDir, repoRoot);
  // Resolved once. From here the base is `base.commit`, a commit id: the
  // name is used again only inside messages.
  const base = resolveTrustBase(repoRoot, ref);
  const attributes = attributesChanges(repoRoot, base);

  const searchDirs = searchDirsRelativeToRoot(startDir, repoRoot);

  const baseConfig = findControlFileAtRef(repoRoot, base.commit, searchDirs, CONFIG_FILENAMES);
  const headConfig = findControlFileAtRef(repoRoot, 'HEAD', searchDirs, CONFIG_FILENAMES);
  const baseBaseline = findControlFileAtRef(repoRoot, base.commit, searchDirs, [BASELINE_FILENAME]);
  const headBaseline = findControlFileAtRef(repoRoot, 'HEAD', searchDirs, [BASELINE_FILENAME]);

  assertBaseSideIsRegularFile(ref, 'config', baseConfig);
  assertBaseSideIsRegularFile(ref, 'baseline', baseBaseline);

  const config =
    baseConfig === null ? {} : parseConfigText(baseConfig.text, `${ref}:${baseConfig.path}`);

  const baselineRead: { fingerprints: Set<string>; entries: BaselineEntry[] | null; parseError?: string } =
    baseBaseline === null
      ? { fingerprints: new Set<string>(), entries: null }
      : parseBaselineText(baseBaseline.text);

  const configShapeChange = shapeChange(baseConfig, headConfig);
  const baselineShapeChange = shapeChange(baseBaseline, headBaseline);

  // Content OR shape OR the path it was found at. A symlink whose target holds
  // the base config's exact bytes has identical content by every measure a
  // text comparison can make, and a config the head added in a subdirectory
  // NEARER the scan root than the base's is a different file entirely even
  // when the bytes match.
  const configChanged =
    documentsDiffer(baseConfig?.text ?? null, headConfig?.text ?? null) ||
    configShapeChange !== null ||
    (baseConfig?.path ?? null) !== (headConfig?.path ?? null);
  const baselineChanged =
    documentsDiffer(baseBaseline?.text ?? null, headBaseline?.text ?? null) ||
    baselineShapeChange !== null ||
    (baseBaseline?.path ?? null) !== (headBaseline?.path ?? null);

  const proposals: string[] = [];
  if (configChanged) {
    proposals.push(
      baseConfig === null && headConfig !== null
        ? CONFIG_ADDED_LINE
        : CONFIG_PROPOSAL_LINE +
            summariseConfigChange(
              baseConfig?.text ?? null,
              headConfig?.text ?? null,
              baseConfig?.path ?? null,
              headConfig?.path ?? null,
            ),
    );
  }
  if (configShapeChange !== null) proposals.push(shapeProposal('config', configShapeChange));
  if (baselineChanged) {
    proposals.push(
      baseBaseline === null && headBaseline !== null
        ? BASELINE_ADDED_LINE
        : BASELINE_PROPOSAL_LINE +
            summariseBaselineChange(baseBaseline?.text ?? null, headBaseline?.text ?? null),
    );
  }
  if (baselineShapeChange !== null) proposals.push(shapeProposal('baseline', baselineShapeChange));
  const described = new Set(
    [baseConfig, headConfig, baseBaseline, headBaseline]
      .filter((f): f is ControlFile => f !== null)
      .map(f => f.path),
  );
  proposals.push(...otherControlFilesProposals(controlFileChanges(repoRoot, base), described));
  proposals.push(...attributesProposals(attributes));

  const headBlobs = listHeadTreeBlobs(repoRoot);
  return {
    ref,
    baseCommit: base.commit,
    baseRefName: base.refName,
    repoRoot,
    config,
    configPath: baseConfig?.path ?? null,
    baseline: baselineRead.fingerprints,
    baselineEntries: baselineRead.entries,
    baselinePath: baseBaseline?.path ?? null,
    baselineParseError: baselineRead.parseError ?? null,
    configChanged,
    baselineChanged,
    configShapeChange,
    baselineShapeChange,
    proposals,
    headTreeFiles: [...headBlobs.keys()],
    headBlobs,
    attributesChanged: attributes.length > 0,
    attributesPaths: attributes.map(a => a.path),
  };
}

/**
 * A control input at the BASE ref that is not a regular file is could-not-run.
 *
 * The head side of that is a proposal, reported and ignored, because the head
 * is what is under judgment. The base side is different: it is the state this
 * run's decisions are supposed to rest on, and a link or a directory there
 * means the run has no approved control input to rest on at all. Reading the
 * link target as if it were the file would let a base-side link decide the
 * run from outside the tree.
 */
function assertBaseSideIsRegularFile(
  ref: string,
  input: string,
  file: ControlFile | null,
): void {
  if (file === null || isRegularFileMode(file.mode)) return;
  throw new TrustBaseError(
    `vault-guard: cannot read control inputs from base ref "${ref}": ${file.path} ` +
      `is not a regular file there (git mode ${file.mode}), so the ${input} this ` +
      'run would rest on is a link or a directory rather than a document. ' +
      'Nothing was scanned.',
  );
}

/** Re-exported so a caller can narrow a thrown control-input failure. */
export { ConfigError };
