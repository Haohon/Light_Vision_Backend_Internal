// 10 Dec 2026: john asked to delete the commented-out code (665 lines in 11
// files, mostly old copies of whole controllers). Old code lives in git and
// in archive/; this keeps it from piling up in src/ again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../src', import.meta.url));

// A line that is code, not prose: an import/export, a declaration, a call.
const CODE_LINE =
  /^\s*(import |export |module\.exports|const \w+ = (await |require)|async function |function \w+\()/;
// The same, after `//`, for runs of line comments.
const CODE_AFTER_SLASHES =
  /^\s*\/\/\s*(import |export |const |let |await |return |if \(|\}|\w+\(.*\);)/;
const LONGEST_CODE_LIKE_RUN = 4;

function jsFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return jsFiles(path);
    return name.endsWith('.js') ? [path] : [];
  });
}

function commentedOutCode(text) {
  const found = [];
  for (const match of text.matchAll(/\/\*[\s\S]*?\*\//g)) {
    if (match[0].split('\n').some((line) => CODE_LINE.test(line))) {
      found.push(text.slice(0, match.index).split('\n').length);
    }
  }
  let run = [];
  const lines = text.split('\n');
  lines.concat('').forEach((line, index) => {
    if (CODE_AFTER_SLASHES.test(line)) {
      run.push(index + 1);
      return;
    }
    if (run.length > LONGEST_CODE_LIKE_RUN) found.push(run[0]);
    run = [];
  });
  return found;
}

test('the check spots an old controller left inside /* */ and a run of // code', () => {
  const blockComment = ['/*', "import Group from '../models/Group.js';", '*/', ''].join('\n');
  assert.deepEqual(commentedOutCode(blockComment), [1]);
  const slashes = [
    'ok();',
    '// const a = 1;',
    '// const b = 2;',
    '// await save(a);',
    '// if (b) {',
    '// }',
  ];
  assert.deepEqual(commentedOutCode(slashes.join('\n')), [2]);
});

test('the check leaves ordinary comments alone', () => {
  const prose = [
    '/**',
    ' * Why the band is 10 W: see test/engine-lamp-band.test.js.',
    ' */',
    '// keep this short',
  ];
  assert.deepEqual(commentedOutCode(prose.join('\n')), []);
});

test('no commented-out code in src/', () => {
  const offenders = jsFiles(SRC).flatMap((path) =>
    commentedOutCode(readFileSync(path, 'utf8')).map((line) => `${relative(SRC, path)}:${line}`),
  );
  assert.deepEqual(offenders, [], 'delete old code instead of commenting it out');
});
