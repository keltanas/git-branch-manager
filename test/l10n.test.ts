import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function walk(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...walk(path));
    } else if (path.endsWith('.ts')) {
      files.push(path);
    }
  }
  return files;
}

function placeholders(message: string): string[] {
  return [...message.matchAll(/\{(\d+)\}/g)].map((match) => match[1] ?? '').sort();
}

describe('l10n bundles', () => {
  it('covers every runtime message used in src', () => {
    const keys = new Set<string>();
    for (const file of walk('src')) {
      const source = readFileSync(file, 'utf8');
      const pattern = /\bt\(\s*'((?:[^'\\]|\\.)*)'/g;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(source))) {
        keys.add((match[1] ?? '').replace(/\\'/g, "'"));
      }
    }
    const bundle = JSON.parse(
      readFileSync('l10n/bundle.l10n.ru.json', 'utf8'),
    ) as Record<string, string>;
    const missing = [...keys].filter((key) => !(key in bundle));
    const unused = Object.keys(bundle).filter((key) => !keys.has(key));
    expect(missing).toEqual([]);
    expect(unused).toEqual([]);
    for (const key of keys) {
      expect(placeholders(bundle[key] ?? '')).toEqual(placeholders(key));
    }
  });

  it('keeps package.nls translations in sync', () => {
    const english = JSON.parse(readFileSync('package.nls.json', 'utf8')) as Record<
      string,
      string
    >;
    const russian = JSON.parse(
      readFileSync('package.nls.ru.json', 'utf8'),
    ) as Record<string, string>;
    expect(Object.keys(russian).sort()).toEqual(Object.keys(english).sort());
    for (const [key, value] of Object.entries(russian)) {
      expect(value.trim().length, key).toBeGreaterThan(0);
    }
  });
});
