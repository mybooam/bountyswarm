/**
 * Verifikasi Fase 11 — jadwal scan berkala.
 *
 * - Modul murni (dikompilasi ke dist-electron lewat schedulesStore):
 *   hitung next-run harian/mingguan, deteksi jatuh tempo, langkah pipeline.
 * - Store: roundtrip schedules.json di temp dir.
 * - Jalur eksekusi terjadwal (token pre-approved + tick 60 detik) adalah
 *   kode main process — diverifikasi lewat typecheck/build + smoke Electron;
 *   run sungguhan terjadi saat jadwal jatuh tempo / "Jalankan sekarang".
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildScheduleSteps, computeNextRun, isScheduleDue, validateSchedule } from '../dist-electron/src/schedules/schedules.js';
import { loadSchedules, saveSchedules } from '../dist-electron/electron/schedulesStore.js';

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi);
const daily = { id: 's1', name: 'Harian', target: '127.0.0.1', tools: ['nmap'], cadence: 'daily', timeOfDay: '02:00', daysOfWeek: [], enabled: true, createdAt: 0, lastRunAt: null, nextRunAt: 0 };

check('next-run harian: jam depan → hari ini', computeNextRun(daily, at(2026, 12, 6, 1, 0)) === at(2026, 12, 6, 2, 0).getTime());
check('next-run harian: jam lewat → besok', computeNextRun(daily, at(2026, 12, 6, 3, 0)) === at(2026, 12, 7, 2, 0).getTime());
check('next-run mingguan: Minggu→Rabu', computeNextRun({ ...daily, cadence: 'weekly', daysOfWeek: [0, 3] }, at(2026, 12, 6, 3, 0)) === at(2026, 12, 9, 2, 0).getTime());
check('due: aktif + lewat → ya; nonaktif → tidak', isScheduleDue({ ...daily, nextRunAt: 1000 }, 1001) && !isScheduleDue({ ...daily, nextRunAt: 1000, enabled: false }, 1001));

const steps = buildScheduleSteps({ ...daily, target: 'https://example.com/?id=1', tools: ['nmap', 'nuclei', 'sqlmap'] });
check('langkah jadwal: 3 tool + templates default + approval', steps.length === 3 && steps.every((s) => s.requiresApproval) && steps[1].templates === 'http/technologies' && steps[2].tool === 'sqlmap');

let threw = false;
try {
  validateSchedule({ name: 'X', target: 'https://example.com/', tools: ['sqlmap'], cadence: 'daily', timeOfDay: '02:00' });
} catch {
  threw = true;
}
check('validasi: sqlmap tanpa param GET ditolak', threw);

const dir = mkdtempSync(join(tmpdir(), 'bountyswarm-v11-sched-'));
try {
  check('store: tanpa file → kosong', (await loadSchedules(dir)).length === 0);
  const saved = await saveSchedules(dir, [{ ...daily, nextRunAt: at(2026, 12, 6, 2, 0).getTime() }]);
  check('store: roundtrip 1 jadwal', (await loadSchedules(dir)).length === 1 && saved[0].id === 's1');
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 11 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 11 LULUS.');
