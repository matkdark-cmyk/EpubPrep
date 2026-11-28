import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgPath = path.resolve(__dirname, '..', 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

let releaseVersion;
const tagMatch =
  process.env.GITHUB_REF_TYPE === 'tag' &&
  String(process.env.GITHUB_REF_NAME || '').match(/^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/);

if (tagMatch) {
  releaseVersion = tagMatch[1];
} else {
  const [major = '0', minor = '1'] = String(pkg.version || '0.1.0').split('.');
  const runNumber = Number(process.env.GITHUB_RUN_NUMBER || '1');
  releaseVersion = `${major}.${minor}.${Number.isFinite(runNumber) && runNumber > 0 ? runNumber : 1}`;
}

pkg.version = releaseVersion;
fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');

if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `VERSION=${releaseVersion}\n`, 'utf8');
}

console.log(`Versión de lanzamiento Windows: v${releaseVersion}`);
