import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir:'./tests/e2e',globalSetup:'./tests/e2e/setup.ts',outputDir:'test-results',timeout:70000,workers:1,
  use:{baseURL:process.env.PLAYWRIGHT_BASE_URL||'http://localhost:5173',headless:true,trace:'off',
    launchOptions:{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined}},
  projects:[{name:'desktop',use:{viewport:{width:1440,height:900}}},{name:'phone',use:{viewport:{width:390,height:844},isMobile:true,hasTouch:true}}],
});
