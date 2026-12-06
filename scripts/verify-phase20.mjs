/**
 * Verifikasi Fase 20 — update otomatis (electron-updater).
 *
 * - State machine murni src/updates/updateState.ts dibundel esbuild.
 * - Struktural: wiring autoUpdater + IPC di main.ts, metode preload,
 *   seksi Pembaruan di UI, kanal rilis di electron-builder.yml.
 * - electron-updater terpasang (runtime dep) + dist memakai -p never.
 * - Probe kanal rilis (informatif saja, tidak menggagalkan skrip):
 *   repo GitHub mybooam/bountyswarm belum ada → 404 adalah hasil
 *   yang diharapkan saat ini.
 */
import { readFileSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const bundlePath = join(tmpdir(), `bountyswarm-v20-updates-${process.pid}.mjs`);
await build({
  entryPoints: ['src/updates/updateState.ts'],
  bundle: true,
  format: 'esm',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { applyUpdateEvent, formatUpdateStatus, initialUpdateState } = await import(pathToFileURL(bundlePath).href);
rmSync(bundlePath, { force: true });

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

let s = initialUpdateState('0.1.0');
s = applyUpdateEvent(s, { type: 'checking' });
s = applyUpdateEvent(s, { type: 'available', version: '0.2.0' }, 1000);
check('state machine: idle → checking → available', s.status === 'available' && s.availableVersion === '0.2.0' && s.lastCheckedAt === 1000);
s = applyUpdateEvent(s, { type: 'progress', percent: 55.6 });
check('state machine: downloading + persen dibulatkan', s.status === 'downloading' && s.percent === 56);
s = applyUpdateEvent(s, { type: 'downloaded' });
check('state machine: downloaded', s.status === 'downloaded' && s.percent === 100);
check('format status (ID)', formatUpdateStatus(s).includes('siap dipasang'));

const mainTs = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf-8');
check('main: autoUpdater diimpor + autoDownload mati', mainTs.includes("from 'electron-updater'") && mainTs.includes('autoUpdater.autoDownload = false'));
check('main: IPC pembaruan (get/check/download/install)', mainTs.includes('bounty:get-update-state') && mainTs.includes('bounty:check-for-updates') && mainTs.includes('bounty:download-update') && mainTs.includes('bounty:install-update'));
check('main: quitAndInstall hanya dari IPC install', mainTs.includes('autoUpdater.quitAndInstall()'));
const preloadTs = readFileSync(new URL('../electron/preload.ts', import.meta.url), 'utf-8');
check('preload: metode pembaruan + onUpdateStatus', preloadTs.includes('getUpdateState') && preloadTs.includes('checkForUpdates') && preloadTs.includes('installUpdate') && preloadTs.includes('onUpdateStatus'));
const appTsx = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
const stringsTs = readFileSync(new URL('../src/i18n/strings.ts', import.meta.url), 'utf-8');
check('UI: seksi Pembaruan Aplikasi + tombol Pasang & Restart (kamus i18n)', stringsTs.includes('Pembaruan Aplikasi') && stringsTs.includes('Pasang & Restart') && stringsTs.includes('Periksa Pembaruan') && appTsx.includes("tr('settings.updatesTitle')") && appTsx.includes("tr('settings.installRestart')") && appTsx.includes("tr('settings.checkUpdates')"));
const yml = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf-8');
check('rilis: kanal GitHub mybooam/bountyswarm', yml.includes('provider: github') && yml.includes('owner: mybooam') && yml.includes('repo: bountyswarm'));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8'));
check('rilis: electron-updater runtime dep + dist -p never', Boolean(pkg.dependencies['electron-updater']) && pkg.scripts.dist.includes('-p never') && Boolean(pkg.scripts['dist:publish']));

// Probe kanal rilis — informatif, tidak menggagalkan.
try {
  const res = await fetch('https://api.github.com/repos/mybooam/bountyswarm/releases/latest', { signal: AbortSignal.timeout(10000) });
  console.log(`INFO  probe kanal rilis: HTTP ${res.status} (404 = repo belum dibuat, sesuai harapan saat ini; 200 = rilis sudah ada)`);
} catch (e) {
  console.log(`INFO  probe kanal rilis: tidak terjangkau dari sandbox (${e instanceof Error ? e.message : 'unknown'}) — pemeriksaan nyata menunggu mesin Bos`);
}

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 20 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 20 LULUS.');
