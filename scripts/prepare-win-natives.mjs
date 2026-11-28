import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function assertFileExists(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Falta binario nativo requerido para Windows (${label}): ${filePath}`);
  }
}

function findSharpWinNodeAddon(libDir) {
  if (!fs.existsSync(libDir)) return null;
  const match = fs
    .readdirSync(libDir)
    .find((name) => name.startsWith('sharp-win32-x64') && name.endsWith('.node'));
  return match ? path.join(libDir, match) : null;
}

async function ensureSharpWin32X64() {
  const sharpPkgPath = path.join(rootDir, 'node_modules', 'sharp', 'package.json');
  const sharpPkg = JSON.parse(await fsPromises.readFile(sharpPkgPath, 'utf8'));
  const targetVersion = sharpPkg.optionalDependencies?.['@img/sharp-win32-x64'] ?? sharpPkg.version;

  const targetDir = path.join(rootDir, 'node_modules', '@img', 'sharp-win32-x64');
  const libDir = path.join(targetDir, 'lib');
  const expectedVipsDll = path.join(libDir, 'libvips-42.dll');

  if (findSharpWinNodeAddon(libDir) && fs.existsSync(expectedVipsDll)) {
    console.log(
      `sharp win32-x64 ya presente (@img/sharp-win32-x64@${targetVersion}): ${findSharpWinNodeAddon(libDir)}`
    );
    return;
  }

  console.log(`Descargando binario nativo Windows para sharp: @img/sharp-win32-x64@${targetVersion}...`);
  const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'epubprep-sharp-win-'));

  try {
    const tgzName = execFileSync('npm', ['pack', `@img/sharp-win32-x64@${targetVersion}`], {
      cwd: tmpDir,
      encoding: 'utf8',
    })
      .trim()
      .split(/\r?\n/)
      .pop();

    if (!tgzName) {
      throw new Error('npm pack no devolvió el nombre del paquete @img/sharp-win32-x64.');
    }

    const tgzPath = path.join(tmpDir, tgzName);
    await fsPromises.mkdir(targetDir, { recursive: true });

    execFileSync('tar', ['-xzf', tgzPath, '-C', targetDir, '--strip-components=1'], {
      stdio: 'inherit',
    });

    const addonPath = findSharpWinNodeAddon(libDir);
    if (!addonPath) {
      throw new Error(`Falta sharp-win32-x64*.node en ${libDir}`);
    }
    assertFileExists(expectedVipsDll, 'libvips-42.dll');
    console.log(`sharp win32-x64 listo en ${addonPath}`);
  } finally {
    await fsPromises.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function verifyBetterSqlite3Win32X64() {
  const prebuildPath = path.join(
    rootDir,
    'node_modules',
    'better-sqlite3',
    'prebuilds',
    'win32-x64.node'
  );
  assertFileExists(prebuildPath, 'better-sqlite3 win32-x64.node (N-API)');
  const stat = await fsPromises.stat(prebuildPath);
  console.log(`better-sqlite3 win32-x64 verificado (${stat.size} B): ${prebuildPath}`);
}

async function main() {
  await verifyBetterSqlite3Win32X64();
  await ensureSharpWin32X64();
  console.log('Todos los binarios nativos Windows x64 (better-sqlite3 y sharp) están listos.');
}

main().catch((err) => {
  console.error('Error preparando módulos nativos Windows:', err);
  process.exit(1);
});
