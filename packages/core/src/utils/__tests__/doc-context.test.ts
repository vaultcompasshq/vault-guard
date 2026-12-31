import {
  isDocumentationPath,
  isAlgoliaSearchOnlyKey,
  isInsidePythonTripleQuoted,
  pythonTripleQuotedRegions,
  shouldSuppressDocContextMatch,
} from '../doc-context';
import { SecretScanner } from '../../scanners/secret-scanner';

describe('pythonTripleQuotedRegions', () => {
  /** The text of each region found. */
  const inside = (content: string): string[] =>
    pythonTripleQuotedRegions(content).map(r => content.slice(r.start, r.end));

  it('finds both quote styles, raw strings and empty strings, in order', () => {
    expect(inside(`a = """one"""\nb = '''two'''\nc = r"""three"""\nd = R'''four'''\ne = """"""\n`)).toEqual([
      'one',
      'two',
      'three',
      'four',
      '',
    ]);
  });

  it('the other quote style inside a string does not open or close one', () => {
    expect(inside(`"""a ''' b"""'''c """ d'''`)).toEqual([`a ''' b`, 'c """ d']);
  });

  it('does not read a backslash as an escape', () => {
    expect(inside('"""a \\""" b"""c"""')).toEqual(['a \\', 'c']);
  });

  it('four quotes open at the first three', () => {
    expect(inside('""""a"""')).toEqual(['"a']);
  });

  it('a string that is never closed is no region, and ends the search', () => {
    expect(inside(`"""a"""\n"""b\n'''c'''\n`)).toEqual(['a']);
    expect(inside('"""')).toEqual([]);
    expect(inside('')).toEqual([]);
  });

  it('counts offsets in UTF-16 units and keeps carriage returns', () => {
    expect(inside('\u00e9\ud83d\ude00 """x\r\n\u4e16"""\r\n')).toEqual(['x\r\n\u4e16']);
  });

  it('isInsidePythonTripleQuoted holds from the first character after the quotes to the last before them', () => {
    const content = 'x = """ab"""';
    const at = [...content].map((_, i) => isInsidePythonTripleQuoted(content, i));
    expect(at.flatMap((yes, i) => (yes ? [i] : []))).toEqual([7, 8]);
  });

  it('the scanner skips only the generic matches inside a string', () => {
    const hit = 'api_key="weekday-lookup-salt-phrase"';
    const content = `${hit}\n"""\n${hit}\n${hit}\n"""\n${hit}\n'''\n${hit}\n'''\n${hit}\n`;
    const lines = new SecretScanner().scanContent(content, { filePath: 'src/a.py' }).map(m => m.line);
    expect(lines).toEqual([1, 6, 10]);
  });
});

describe('the search-config words on a line', () => {
  it('suppress the matches of that line only', () => {
    const hit = 'api_key="weekday-lookup-salt-phrase"';
    const content = [`${hit} ${hit}`, `${hit} ALGOLIA ${hit}`, `${hit} ${hit}`, `appId: 1, ${hit}`, hit].join('\n');
    const lines = new SecretScanner().scanContent(content, { filePath: 'docs/a.md' }).map(m => m.line);
    expect(lines).toEqual([1, 1, 3, 3, 5]);
    // Outside documentation the words mean nothing.
    expect(new SecretScanner().scanContent(content, { filePath: 'src/a.ts' })).toHaveLength(8);
  });
});

describe('isDocumentationPath', () => {
  it('recognizes docs/ and website/ trees', () => {
    expect(isDocumentationPath('pydantic/docs/extra/algolia.js')).toBe(true);
    expect(isDocumentationPath('prettier/website/docusaurus.config.js')).toBe(true);
  });

  it('recognizes markdown under docs/', () => {
    expect(isDocumentationPath('gatsby/docs/tutorial/part-4/index.md')).toBe(true);
  });

  it('recognizes root README and CLAUDE markdown', () => {
    expect(isDocumentationPath('example-app/README.md')).toBe(true);
    expect(isDocumentationPath('example-app/CLAUDE.md')).toBe(true);
    expect(isDocumentationPath('example-app/SETUP.md')).toBe(true);
  });

  it('does not mark production source', () => {
    expect(isDocumentationPath('src/config.ts')).toBe(false);
  });
});

describe('isAlgoliaSearchOnlyKey', () => {
  it('matches 32-char hex keys', () => {
    expect(isAlgoliaSearchOnlyKey('ecfff8a35d82ecff7e911d57d7be8510')).toBe(true);
  });

  it('rejects non-hex or wrong length', () => {
    expect(isAlgoliaSearchOnlyKey('not-a-real-api-key-value-here')).toBe(false);
    expect(isAlgoliaSearchOnlyKey('abc123')).toBe(false);
  });
});

describe('shouldSuppressDocContextMatch', () => {
  it('suppresses Algolia search keys in docs config', () => {
    const line = '  apiKey: "ecfff8a35d82ecff7e911d57d7be8510",';
    expect(
      shouldSuppressDocContextMatch(
        'api-key-generic',
        'prettier/website/docusaurus.config.js',
        'ecfff8a35d82ecff7e911d57d7be8510',
        line,
        line,
      ),
    ).toBe(true);
  });

  it('suppresses your_*_key placeholders in markdown docs', () => {
    expect(
      shouldSuppressDocContextMatch(
        'api-key-generic',
        'example-app/GUIDE.md',
        'your_example_api_key',
        'your_example_api_key',
        'export const KEY = "your_example_api_key";',
      ),
    ).toBe(true);
  });

  it('does not suppress the same key outside docs paths', () => {
    const line = 'apiKey = "ecfff8a35d82ecff7e911d57d7be8510"';
    expect(
      shouldSuppressDocContextMatch(
        'api-key-generic',
        'src/config.ts',
        'ecfff8a35d82ecff7e911d57d7be8510',
        line,
        line,
      ),
    ).toBe(false);
  });
});
