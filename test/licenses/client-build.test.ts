// The built client must ship the licence texts of what is in it: it is a copy
// of those packages, and their licences ask for the text with every copy.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const outDir = mkdtempSync(join(tmpdir(), 'dqcad-client-build-'));
const read = (...path: string[]) => readFileSync(join(...path), 'utf8');

beforeAll(() => {
  execFileSync('npx', ['vite', 'build', '--outDir', outDir, '--emptyOutDir'], {
    cwd: join(repoRoot, 'apps', 'client'),
    stdio: 'pipe',
  });
}, 120_000);
afterAll(() => rmSync(outDir, { recursive: true, force: true }));

it('ships the project licence and notice', () => {
  expect(read(outDir, 'LICENSE.txt')).toBe(read(repoRoot, 'LICENSE'));
  expect(read(outDir, 'NOTICE.txt')).toBe(read(repoRoot, 'NOTICE'));
});

// Known to be in the bundle. The plugin finds the full list by itself.
it.each(['three', 'react', 'react-dom', 'scheduler', 'zustand', 'i18next', 'react-i18next', 'comlink', 'manifold-3d'])(
  'ships the full licence text of %s',
  (name) => {
    const { version } = JSON.parse(read(repoRoot, 'node_modules', name, 'package.json')) as { version: string };
    const shipped = read(outDir, 'licenses.txt');
    expect(shipped).toContain(`\n${name} ${version}\n`);
    expect(shipped).toContain(read(repoRoot, 'node_modules', name, 'LICENSE').trim());
  },
);

it('lists only what is in the bundle', () => {
  const shipped = read(outDir, 'licenses.txt');
  for (const name of ['fastify', 'typescript', 'vitest']) expect(shipped).not.toMatch(new RegExp(`^${name} \\d`, 'm'));
});
