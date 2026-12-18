'use strict';

/**
 * Windows Single Executable Application build.
 *
 * Node SEA needs a single JS file plus a blob injection. esbuild inlines src/
 * so the executable does not need Node installed on the target PC; postject
 * appends the blob to a copy of node.exe with the SEA fuse flipped.
 *
 * Output: dist/unibot-v0.1.0-win-x64.zip containing unibot.exe, start.cmd,
 * LICENSE and README.md — the folder a user downloads and double-clicks.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
const build = path.join(dist, 'build');
const pkg = require(path.join(root, 'package.json'));
const version = pkg.version;

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { stdio: 'inherit', cwd: root, ...opts });
}

function step(name) {
  console.log(`\n== ${name}`);
}

function main() {
  fs.rmSync(dist, { recursive: true, force: true });
  fs.mkdirSync(build, { recursive: true });

  if (process.platform !== 'win32') {
    console.warn('This script builds a Windows executable; run it on Windows.');
  }

  step('Bundling src/main.js with esbuild');
  const esbuild = path.join(root, 'node_modules', 'esbuild', 'bin', 'esbuild');
  run(process.execPath, [
    esbuild,
    path.join(root, 'src', 'main.js'),
    '--bundle',
    '--platform=node',
    '--format=cjs',
    '--target=node24',
    '--outfile=' + path.join(build, 'unibot-bundle.cjs'),
    '--loader:.html=text',
    '--external:node:*'
  ]);

  // The dashboard is read with fs at runtime, so ship it beside the bundle.
  fs.mkdirSync(path.join(build, 'web'), { recursive: true });
  fs.copyFileSync(
    path.join(root, 'src', 'web', 'dashboard.html'),
    path.join(build, 'web', 'dashboard.html')
  );

  step('Writing SEA config');
  const seaConfig = {
    main: path.join(build, 'unibot-bundle.cjs'),
    output: path.join(build, 'sea-prep.blob'),
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false
  };
  const seaConfigPath = path.join(build, 'sea-config.json');
  fs.writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2));

  step('Generating SEA blob');
  run(process.execPath, ['--experimental-sea-config', seaConfigPath]);

  step('Copying node.exe');
  const exePath = path.join(dist, 'unibot.exe');
  fs.copyFileSync(process.execPath, exePath);

  step('Injecting blob with postject');
  const postjectCli = path.join(root, 'node_modules', 'postject', 'dist', 'cli.js');
  run(process.execPath, [
    postjectCli,
    exePath,
    'NODE_SEA_BLOB',
    path.join(build, 'sea-prep.blob'),
    '--sentinel-fuse',
    'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'
  ]);

  step('Assembling release folder');
  // Drop anything a previous smoke test left behind (.env, data/) so the
  // release folder only ever holds what the zip ships.
  for (const stale of ['data', '.env']) {
    fs.rmSync(path.join(dist, stale), { recursive: true, force: true });
  }
  for (const file of ['start.cmd', 'LICENSE', 'README.md']) {
    fs.copyFileSync(path.join(root, file), path.join(dist, file));
  }

  step('Smoke test: unibot.exe --version');
  const out = execFileSync(exePath, ['--version'], { encoding: 'utf8', cwd: dist });
  console.log('  ->', out.trim());
  if (!out.includes(version)) throw new Error(`expected version ${version} in --version output`);

  step('Zipping');
  const zipName = `unibot-v${version}-win-x64.zip`;
  const zipPath = path.join(dist, zipName);
  const entries = ['unibot.exe', 'start.cmd', 'LICENSE', 'README.md'].map((f) => path.join(dist, f));
  if (process.platform === 'win32') {
    const list = entries.map((p) => `'${p}'`).join(',');
    execFileSync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', `Compress-Archive -LiteralPath ${list} -DestinationPath '${zipPath}' -Force`],
      { stdio: 'inherit' }
    );
  } else {
    run('zip', ['-j', zipPath, ...entries]);
  }

  fs.rmSync(build, { recursive: true, force: true });
  const size = (fs.statSync(zipPath).size / (1024 * 1024)).toFixed(1);
  console.log(`\nDone: ${zipPath} (${size} MB)`);
}

main();