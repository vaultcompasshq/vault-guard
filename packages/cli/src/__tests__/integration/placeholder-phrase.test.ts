import * as fs from 'fs';

import { scanCommand } from '../../commands/scan';
import { capture, commitAll, git, initRepo, tmpDir, write } from './git-fixture';

/**
 * Issue 230 through the CLI: a value that says it is not a credential is
 * reported at low with the reason and passes the default gate, the same in
 * every mode, and nothing in the scanned tree turns that on or off.
 */

type Mode = 'plain' | 'trust-base' | 'staged';
const MODES: Mode[] = ['plain', 'trust-base', 'staged'];

const LOWERED = {
  'deploy.yml': 'env:\n  REPORT_API_KEY: leave-blank-this-key-is-not-needed\n',
  'src/profile.ts': 'export const profile = {\n  apiKey: "stated-openly-not-a-credential",\n};\n',
};

describe('placeholder-phrase demotion through the CLI', () => {
  const originalCwd = process.cwd();
  const dirs: string[] = [];

  afterEach(() => {
    process.chdir(originalCwd);
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  async function runMode(mode: Mode, files: Record<string, string>, opts: { format?: 'json' | 'text' | 'sarif'; failOn?: string } = {}) {
    const d = tmpDir('vg-phrase-');
    dirs.push(d);
    initRepo(d);
    write(d, 'src/ok.ts', 'export const ok = 1;\n');
    commitAll(d, 'base');
    git(d, ['branch', 'base']);
    for (const [rel, data] of Object.entries(files)) write(d, rel, data);
    if (mode === 'staged') git(d, ['add', '-A', '-f']);
    else commitAll(d, 'head');
    process.chdir(d);
    const format = opts.format ?? 'json';
    return capture(() => scanCommand('.', format, mode === 'staged', opts.failOn, mode === 'trust-base' ? 'base' : undefined));
  }

  it.each(MODES)('%s: both findings are reported at low with the reason, and the default gate passes', async mode => {
    const r = await runMode(mode, LOWERED);
    const doc = JSON.parse(r.stdout);
    const ms = doc.results.flatMap((x: { matches: unknown[] }) => x.matches);
    expect(ms).toHaveLength(2);
    for (const m of ms) {
      expect(m).toMatchObject({ type: 'api-key-generic', severity: 'low', demotion: { from: 'high', reason: 'placeholder-phrase' } });
      expect(m.fingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(m.content_fingerprint).toBeDefined();
    }
    expect(doc.run).toMatchObject({ blocking_matches: 0, demoted_matches: 2 });
    expect(doc.run.demoted_by_reason['placeholder-phrase']).toBe(2);
    expect(r.code).toBe(0);
  });

  it('--fail-on low blocks on them', async () => {
    const r = await runMode('plain', LOWERED, { failOn: 'low' });
    expect(JSON.parse(r.stdout).run.blocking_matches).toBe(2);
    expect(r.code).toBe(1);
  });

  it('severity_overrides critical does not keep them blocking; --fail-on low does', async () => {
    const files = { ...LOWERED, '.vault-guard.json': '{ "severity_overrides": { "api-key-generic": "critical" } }\n' };
    const r = await runMode('plain', files);
    const doc = JSON.parse(r.stdout);
    const ms = doc.results.flatMap((x: { matches: unknown[] }) => x.matches);
    expect(ms).toHaveLength(2);
    for (const m of ms) expect(m).toMatchObject({ severity: 'low', demotion: { from: 'critical', reason: 'placeholder-phrase' } });
    expect(doc.run.blocking_matches).toBe(0);
    expect(r.code).toBe(0);
    process.chdir(originalCwd);
    const strict = await runMode('plain', files, { failOn: 'low' });
    expect(JSON.parse(strict.stdout).run.blocking_matches).toBe(2);
    expect(strict.code).toBe(1);
  });

  it.each(MODES)('%s: "not a real" in hyphen form gives no finding, only a placeholder skip', async mode => {
    const r = await runMode(mode, { 'src/keys.ts': 'export const k = { apiKey: "not-a-real-key-for-local-dev" };\n' });
    const doc = JSON.parse(r.stdout);
    expect(doc.results).toEqual([]);
    expect(doc.run).toMatchObject({ placeholder_skips: 1, demoted_matches: 0, blocking_matches: 0 });
  });

  it.each(MODES)('%s: a word-like value beside them still blocks', async mode => {
    const r = await runMode(mode, { ...LOWERED, 'src/keys.ts': 'export const LOOKUP_SECRET = "weekday-lookup-salt-phrase";\n' });
    const doc = JSON.parse(r.stdout);
    expect(doc.run).toMatchObject({ blocking_matches: 1, demoted_matches: 2 });
    expect(r.code).toBe(1);
  });

  it('text mode says why on the line and in the summary, and does not call it encoded media', async () => {
    const r = await runMode('plain', LOWERED, { format: 'text' });
    expect(r.log).toContain('(demoted from high: the value reads as a placeholder phrase)');
    expect(r.log).toContain('2 finding(s) were demoted to low because the value reads as a placeholder phrase; --fail-on low blocks on them.');
    expect(r.log).not.toContain('encoded media');
    expect(r.code).toBe(0);
  });

  it('a group of them in a data file gives the same reason', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => `${i},user${i},x,api_key="stated-openly-not-a-credential"`).join('\n');
    const r = await runMode('plain', { 'data/rows.csv': `${rows}\n` }, { format: 'text' });
    expect(r.log).toContain('each demoted to low because the value reads as a placeholder phrase');
    expect(r.log).not.toContain('encoded media');
  });

  it('SARIF keeps a result for each, as a note', async () => {
    const r = await runMode('plain', LOWERED, { format: 'sarif' });
    const results = JSON.parse(r.stdout).runs[0].results;
    expect(results).toHaveLength(2);
    for (const x of results) {
      expect(x.level).toBe('note');
      expect(x.properties).toMatchObject({ 'vault-guard/demoted_from': 'high', 'vault-guard/demotion_reason': 'placeholder-phrase' });
    }
  });
});
