import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

export async function launchEgoTestBrowser() {
  const executable = process.env.WORKBENCH_EGO_EXECUTABLE || join(
    process.env.ProgramFiles || 'C:\\Program Files',
    'Citro Labs', 'ego lite', 'Application', 'ego.exe'
  );
  try {
    await access(executable);
  } catch {
    throw Error('找不到 Ego Lite。请将 WORKBENCH_EGO_EXECUTABLE 设为 ego.exe 的完整路径。');
  }
  return chromium.launch({ executablePath: executable, headless: true });
}
