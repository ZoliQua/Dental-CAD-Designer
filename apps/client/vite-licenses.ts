// Ships the licence texts with the built client. The packages are taken from the
// modules that really are in the output chunks, so a new dependency needs no
// edit here, and one without a licence file fails the build.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const viteDir = dirname(createRequire(import.meta.url).resolve('vite/package.json'));
const RULE = '='.repeat(78);

/** `node_modules/<name>` as seen from `from`, or from a folder above it. */
function findPackage(name: string, from: string): string {
  for (let dir = from; dir !== dirname(dir); dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
  }
  throw new Error(`licenses: package ${name} not found from ${from}`);
}

/** The folder of the package a module comes from; `null` for this repo's own code. */
function packageDirOf(id: string): string | null {
  const installed = /^\0?(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/?]+)/.exec(id);
  if (installed) return installed[1]!;
  // Code the build tools add themselves has no path.
  if (id.startsWith('\0rolldown/')) return findPackage('rolldown', viteDir);
  if (id.startsWith('\0vite/') || id.startsWith('__vite-')) return viteDir;
  if (id.startsWith(repoRoot)) return null;
  throw new Error(`licenses: cannot tell where the bundled module ${JSON.stringify(id)} comes from`);
}

function licenceSection(dir: string): string {
  const { name, version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, string>;
  const files = readdirSync(dir).filter((file) => /^(licen[cs]e|copying|notice)(\.|$)/i.test(file)).sort();
  if (!files.some((file) => !/^notice/i.test(file))) throw new Error(`licenses: ${name} ${version} has no licence file`);
  const texts = files.map((file) => {
    const text = readFileSync(join(dir, file), 'utf8');
    // Vite's file goes on with the licences of its own build dependencies.
    return (dir === viteDir ? text.split('\n# Licenses of bundled dependencies')[0]! : text).trim();
  });
  return `${RULE}\n${name} ${version}\n${RULE}\n\n${texts.join('\n\n')}\n`;
}

const own = (file: string) => readFileSync(join(repoRoot, file), 'utf8');
const ownSections = () => `DenCAD\n\n${own('NOTICE')}\n${own('LICENSE')}\n`;

export function licenses(): { main: Plugin; worker: Plugin } {
  const dirs = new Set<string>();
  const collect: Plugin['generateBundle'] = (_options, bundle) => {
    for (const file of Object.values(bundle)) {
      const ids = file.type === 'chunk'
        ? Object.keys(file.modules)
        : file.originalFileNames.map((name) => join(repoRoot, 'apps', 'client', name));
      for (const id of ids) {
        const dir = packageDirOf(id);
        if (dir !== null) dirs.add(dir);
      }
    }
  };
  return {
    // Workers are bundled on their own, before the main bundle is written.
    worker: { name: 'dencad-licenses-worker', generateBundle: collect },
    main: {
      name: 'dencad-licenses',
      generateBundle(options, bundle, isWrite) {
        collect.call(this, options, bundle, isWrite);
        const sections = [...new Set([...dirs].map(licenceSection))].sort();
        const emit = (fileName: string, source: string) => this.emitFile({ type: 'asset', fileName, source });
        emit('LICENSE.txt', own('LICENSE'));
        emit('NOTICE.txt', own('NOTICE'));
        emit('licenses.txt', `${ownSections()}\nThis build contains these packages:\n\n${sections.join('\n')}`);
      },
      // `npm run dev` bundles nothing; the packages lie next to their licences.
      configureServer(server) {
        server.middlewares.use('/licenses.txt', (_request, response) => {
          response.setHeader('content-type', 'text/plain; charset=utf-8');
          response.end(`${ownSections()}\n${own('THIRD-PARTY-NOTICES.md')}`);
        });
      },
    },
  };
}
