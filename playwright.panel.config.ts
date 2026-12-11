import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/panel.e2e.ts',
  outputDir: process.env.CBV_PANEL_ARTIFACTS ?? '.panel-artifacts/playwright',
  timeout: 55_000,
  workers: 1,
});
