import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path = require('node:path');
import { spawnSync } from 'node:child_process';
import esbuild = require('esbuild');
import { checkRequested, root, writeOutputs, type GeneratedOutput } from './build-output.js';

const check = checkRequested('build-browser.js');
const compiled = spawnSync(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.browser.json'], { cwd: root, stdio: 'inherit' });
if (compiled.error) throw compiled.error;
if (compiled.status !== 0) process.exit(compiled.status || 1);

const entries = [
  { source: 'src/browser/app.ts', target: 'public/app.js' },
  { source: 'src/browser/theme-prepaint.ts', target: 'public/theme-prepaint.js' },
  { source: 'src/browser/index.ts', target: 'public/browser.js', globalName: 'PiDishBrowser' },
  { source: 'src/browser/artifact-comments.ts', target: 'public/artifact-comments.js' },
  { source: 'src/browser/forms-app.ts', target: 'public/forms.js' },
  { source: 'src/browser/service-worker.ts', target: 'public/sw.js' },
  { source: 'src/browser/shared-helpers.ts', target: 'public/helpers.js', globalName: 'PiDishHelpers',
    footer: 'if (typeof module !== "undefined" && module.exports) module.exports = PiDishHelpers; else Object.assign(globalThis, PiDishHelpers);' },
];

// Every entry is built and validated before any output is written.
const prepared: GeneratedOutput[] = entries.map(entry => {
  const result = esbuild.buildSync({
    absWorkingDir: root, entryPoints: [entry.source], bundle: true,
    platform: 'browser', format: 'iife', globalName: entry.globalName, target: 'es2022',
    outfile: entry.target, write: false, metafile: true, minify: true,
    footer: entry.footer ? { js: entry.footer } : undefined,
    banner: { js: '// Generated from src/browser/; edit sources and run npm run build:browser.' },
  });
  if (Object.keys(result.metafile.inputs).some(input => !input.startsWith('src/'))) {
    throw new Error('Browser runtime imports must stay in src/; legacy script imports must be type-only');
  }
  for (const [input, metadata] of Object.entries(result.metafile.inputs)) {
    if (input.startsWith('src/core/helper-')
        && metadata.imports.some(dependency => !dependency.path.startsWith('src/core/helper-'))) {
      throw new Error(`Shared helper runtime dependencies must stay in the portable core helper closure: ${input}`);
    }
  }
  if (result.outputFiles.length !== 1 || Object.values(result.metafile.outputs).some(out => out.imports.length)) {
    throw new Error('Each browser entrypoint must produce one self-contained local script');
  }
  return { file: entry.target, target: path.join(root, entry.target), content: result.outputFiles[0].contents, mode: 0o644 };
});

// Content-hash local font/SVG URLs in public/style.css before hashing style.css into index.html.
const styleFile = 'public/style.css';
const stylePath = path.join(root, styleFile);
const style = readFileSync(stylePath, 'utf8');
const versionedStyle = style.replace(
  /\burl\((['"]?)(vendor\/[\w./-]+\.(?:woff2|svg))(?:\?v=[0-9a-f]+)?\1\)/g,
  (_match, quote: string, asset: string) => {
    const version = createHash('sha256').update(readFileSync(path.join(root, 'public', asset))).digest('hex').slice(0, 16);
    return `url(${quote}${asset}?v=${version}${quote})`;
  },
);
if (versionedStyle !== style) prepared.push({ file: styleFile, target: stylePath, content: versionedStyle, mode: 0o644 });

// Every local JS/CSS reference in the shell gets a new cache key when its bytes change.
const shellFile = 'public/index.html';
const shellPath = path.join(root, shellFile);
const shell = readFileSync(shellPath, 'utf8');
if (/^(?:<{7}|={7}|>{7})(?:\s|$)/m.test(shell)) {
  throw new Error(`${shellFile} contains unresolved merge conflict markers`);
}
const seenShellAssets = new Set<string>();
const versionShellAsset = (asset: string): string => {
  if (seenShellAssets.has(asset)) {
    throw new Error(`${shellFile} references local asset "${asset}" more than once`);
  }
  seenShellAssets.add(asset);
  const file = `public/${asset}`;
  const content = prepared.find(output => output.file === file)?.content ?? readFileSync(path.join(root, file));
  const version = createHash('sha256').update(content).digest('hex').slice(0, 16);
  return `${asset}?v=${version}`;
};
const versioned = shell
  .replace(/\b(src|href)="([\w./-]+\.(?:js|css))(?:\?v=[0-9a-f]+)?"/g,
    (_match, attribute: string, asset: string) => `${attribute}="${versionShellAsset(asset)}"`)
  .replace(/(<meta\b[^>]*\bname="pi-dish-asset-[a-z0-9-]+"[^>]*\bcontent=")([\w./-]+\.(?:js|css))(?:\?v=[0-9a-f]+)?(")/g,
    (_match, before: string, asset: string, after: string) => `${before}${versionShellAsset(asset)}${after}`);
if (versioned !== shell) prepared.push({ file: shellFile, target: shellPath, content: versioned, mode: 0o644 });

writeOutputs(prepared, {
  check,
  kind: 'Browser',
  command: 'build:browser',
  checkOk: 'Browser types and generated outputs match.',
  writeOk: 'Browser scripts generated.',
});
