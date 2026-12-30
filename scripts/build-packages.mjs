import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const BUILD_ORDER = [
  'core',
  'crdt-loro',
  'sync',
  'ai',
  'state',
  'io-markdown',
  'storage',
  'dom',
  'wc',
  'react',
];

function buildPackage(pkgName) {
  if (!BUILD_ORDER.includes(pkgName)) {
    throw new Error(`Unknown package "${pkgName}". Expected one of: ${BUILD_ORDER.join(', ')}`);
  }

  const pkgDir = path.join(ROOT, 'packages', pkgName);
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  const distDir = path.join(pkgDir, 'dist');
  const tmpTsconfigPath = path.join(pkgDir, '.tsconfig.build.tmp.json');

  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  const deps = {
    ...(pkgJson.dependencies ?? {}),
  };

  const paths = {};
  for (const depName of Object.keys(deps)) {
    if (depName.startsWith('@cadrat/')) {
      const depShort = depName.slice('@cadrat/'.length);
      paths[depName] = [`../${depShort}/dist/index.d.ts`];
    }
  }

  fs.rmSync(distDir, { recursive: true, force: true });

  const buildConfig = {
    extends: './tsconfig.json',
    compilerOptions: {
      noEmit: false,
      declaration: true,
      declarationMap: true,
      sourceMap: true,
      outDir: './dist',
      rootDir: './src',
      ...(Object.keys(paths).length > 0 ? { paths } : {}),
    },
    include: ['src'],
  };

  fs.writeFileSync(tmpTsconfigPath, JSON.stringify(buildConfig, null, 2) + '\n', 'utf8');
  try {
    execFileSync('pnpm', ['exec', 'tsc', '-p', tmpTsconfigPath], {
      cwd: pkgDir,
      stdio: 'inherit',
    });
  } finally {
    fs.rmSync(tmpTsconfigPath, { force: true });
  }

  if (pkgName === 'dom') {
    fs.copyFileSync(path.join(pkgDir, 'src', 'styles.css'), path.join(distDir, 'styles.css'));
  }

  for (const required of ['index.js', 'index.d.ts']) {
    const outPath = path.join(distDir, required);
    if (!fs.existsSync(outPath)) {
      throw new Error(`Missing build output: ${outPath}`);
    }
  }

  console.log(`Built @cadrat/${pkgName} -> packages/${pkgName}/dist/`);
}

const target = process.argv[2];
if (target) {
  buildPackage(target);
} else {
  for (const pkg of BUILD_ORDER) {
    buildPackage(pkg);
  }
}
