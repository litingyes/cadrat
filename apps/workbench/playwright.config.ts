import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

function findCachedExecutable(prefix: string, relativeBin: string): string | undefined {
  const cacheDir =
    process.env.PLAYWRIGHT_BROWSERS_PATH ??
    (process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
      : path.join(os.homedir(), '.cache', 'ms-playwright'));
  if (!fs.existsSync(cacheDir)) return undefined;
  const candidates = fs
    .readdirSync(cacheDir)
    .filter((name) => name.startsWith(prefix))
    .sort()
    .reverse();
  for (const name of candidates) {
    const full = path.join(cacheDir, name, relativeBin);
    if (fs.existsSync(full)) return full;
  }
  return undefined;
}

const webkitExec =
  process.env.PW_WEBKIT_PATH ?? findCachedExecutable('webkit-', 'pw_run.sh');

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4181',
    headless: true,
    trace: 'off',
  },
  webServer: {
    command: 'pnpm preview --port 4181 --strictPort --host 127.0.0.1',
    url: 'http://127.0.0.1:4181',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      use: {
        ...devices['Desktop Safari'],
        launchOptions: webkitExec ? { executablePath: webkitExec } : undefined,
      },
    },
  ],
});
