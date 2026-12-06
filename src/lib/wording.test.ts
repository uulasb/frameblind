import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Frameblind measures where sampled timestamps fall. It does not observe a model, so no
 * analytical result may say a strategy or model "saw", "sees" or "perceived" anything.
 * The brand headline on the opening is the one exception; disclaimers that deny perception
 * ("not perception", "does not show what a model perceived") are allowed.
 */
const ALLOWED_FILES = ['components/Opening.tsx'];
const DENIAL = /\b(not|never|no|cannot|does not|doesn't)\b[^.]*\b(perce\w+|sees?|saw)\b/i;
const CLAIM = /\b(saw|sees|seen|perceiv\w+|perception|understands?|understood|notic\w+)\b/i;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx$/.test(name) ? [path] : [];
  });
}

describe('analytical wording', () => {
  it('never claims that a strategy or model saw or perceived something', () => {
    const offending: string[] = [];
    for (const file of files('src')) {
      if (ALLOWED_FILES.some((a) => file.endsWith(a))) continue;
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          const text = line.replace(/\/\/.*$|\/\*.*?\*\/|^\s*\*.*$/g, '');
          if (CLAIM.test(text) && !DENIAL.test(text))
            offending.push(`${file}:${i + 1} ${line.trim()}`);
        });
    }
    expect(offending).toEqual([]);
  });
});
