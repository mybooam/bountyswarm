//! Jadwal scan berkala — port `src/schedules/schedules.ts` (murni) +
//! `electron/schedulesStore.ts` (file).
//!
//! Keputusan keamanan (Fase 11): membuat/mengaktifkan jadwal ADALAH
//! persetujuan Bos untuk scan berkala itu — target + tool terkunci di
//! jadwal, dan tiap run memakai token approval sekali pakai persis
//! seperti persetujuan interaktif. Jadwal hanya jalan saat aplikasi
//! terbuka (tidak ada daemon latar).
//!
//! Perbedaan yang didokumentasikan vs TS:
//! - `compute_next_run` memakai `chrono::Local` (waktu lokal OS) — sama
//!   seperti `Date` lokal di TS. Jam yang tidak ada karena lompatan DST
//!   digeser maju 1 jam (TS `setHours` melakukan hal serupa).
//! - Panjang string dihitung per karakter Unicode (TS per UTF-16 unit) —
//!   sama untuk ASCII.
//! - ID yang digenerate: 8 karakter `[a-z0-9]` (TS: 8 karakter base36
//!   dari `Math.random()`).

use crate::agents::{PlanStep, ToolName};
use crate::scope::{host_of_target, ScopeTool};
use crate::tools::nuclei::DEFAULT_NUCLEI_TEMPLATES;
use crate::tools::ToolError;
use crate::validate::is_allowed_target;
use chrono::{DateTime, Datelike, Duration, Local, TimeZone};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

/// Jam jalan maksimal: 20 jadwal (sama seperti TS).
pub const MAX_SCHEDULES: usize = 20;
pub const SCHEDULE_TOOLS: [ScopeTool; 3] = [ScopeTool::Nmap, ScopeTool::Nuclei, ScopeTool::Sqlmap];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScheduleCadence {
    Daily,
    Weekly,
}

/// Satu jadwal scan berkala — port `Schedule` di `schedules.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Schedule {
    pub id: String,
    pub name: String,
    pub target: String,
    pub tools: Vec<ScopeTool>,
    pub cadence: ScheduleCadence,
    /// Jam jalan (waktu lokal), format HH:MM.
    #[serde(rename = "timeOfDay")]
    pub time_of_day: String,
    /// Hari jalan untuk mingguan: 0=Minggu … 6=Sabtu.
    #[serde(rename = "daysOfWeek")]
    pub days_of_week: Vec<u8>,
    pub enabled: bool,
    #[serde(rename = "createdAt")]
    pub created_at: i64,
    #[serde(rename = "lastRunAt")]
    pub last_run_at: Option<i64>,
    #[serde(rename = "nextRunAt")]
    pub next_run_at: i64,
}

pub fn schedules_file_path(user_data_dir: &Path) -> PathBuf {
    user_data_dir.join("schedules.json")
}

fn parse_time_of_day(s: &str) -> Option<(u32, u32)> {
    let (h, m) = s.split_once(':')?;
    if h.len() != 2 || m.len() != 2 {
        return None;
    }
    let hour: u32 = h.parse().ok()?;
    let minute: u32 = m.parse().ok()?;
    if hour > 23 || minute > 59 {
        return None;
    }
    Some((hour, minute))
}

fn local_from_ms(now_ms: i64) -> DateTime<Local> {
    Local
        .timestamp_millis_opt(now_ms)
        .single()
        .unwrap_or_else(Local::now)
}

fn random_schedule_id() -> String {
    use rand::distr::Alphanumeric;
    use rand::Rng;
    let rng = rand::rng();
    let suffix: String = rng
        .sample_iter(Alphanumeric)
        .take(8)
        .map(char::from)
        .collect::<String>()
        .to_lowercase();
    format!("sched-{suffix}")
}

/// Validasi input jadwal (dari renderer) → Schedule lengkap.
/// `now_ms` = waktu sekarang (epoch ms); `nextRunAt` dihitung dari sini.
pub fn validate_schedule(input: &serde_json::Value, now_ms: i64) -> Result<Schedule, ToolError> {
    let o = match input.as_object() {
        Some(o) => o,
        None => return Err(ToolError::new("schedule.invalid")),
    };
    let id = match o.get("id").and_then(|v| v.as_str()) {
        Some(s) if !s.trim().is_empty() => s.trim().to_string(),
        _ => random_schedule_id(),
    };
    let name = o.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(ToolError::new("schedule.invalidName"));
    }
    let target = o
        .get("target")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    if target.is_empty() {
        return Err(ToolError::new("schedule.emptyTarget"));
    }
    let host = host_of_target(target);
    if host.is_empty() || !is_allowed_target(&host) {
        return Err(ToolError::with("schedule.invalidTarget", "target", target));
    }
    let tools_raw = match o.get("tools").and_then(|v| v.as_array()) {
        Some(a) if !a.is_empty() => a,
        _ => return Err(ToolError::new("schedule.emptyTools")),
    };
    let mut tools: Vec<ScopeTool> = Vec::new();
    for t in tools_raw {
        let name = t.as_str().unwrap_or("");
        let tool = ScopeTool::from_str(name)
            .ok_or_else(|| ToolError::with("schedule.unknownTool", "tool", name))?;
        if !SCHEDULE_TOOLS.contains(&tool) {
            return Err(ToolError::with("schedule.unknownTool", "tool", name));
        }
        if !tools.contains(&tool) {
            tools.push(tool);
        }
    }
    let has_http = tools.contains(&ScopeTool::Nuclei) || tools.contains(&ScopeTool::Sqlmap);
    if has_http
        && !target.to_lowercase().starts_with("http://")
        && !target.to_lowercase().starts_with("https://")
    {
        return Err(ToolError::new("schedule.nucleiNeedsUrl"));
    }
    if tools.contains(&ScopeTool::Sqlmap) {
        let has_param = url::Url::parse(target)
            .map(|u| !u.query().unwrap_or("").is_empty())
            .unwrap_or(false);
        if !has_param {
            return Err(ToolError::new("schedule.sqlmapNeedsParam"));
        }
    }
    let cadence = match o.get("cadence").and_then(|v| v.as_str()) {
        Some("daily") => ScheduleCadence::Daily,
        Some("weekly") => ScheduleCadence::Weekly,
        _ => return Err(ToolError::new("schedule.invalidCadence")),
    };
    let time_of_day = o
        .get("timeOfDay")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    if parse_time_of_day(time_of_day).is_none() {
        return Err(ToolError::new("schedule.invalidTime"));
    }
    let mut days_of_week: Vec<u8> = Vec::new();
    if cadence == ScheduleCadence::Weekly {
        let days_raw = match o.get("daysOfWeek").and_then(|v| v.as_array()) {
            Some(a) if !a.is_empty() => a,
            _ => return Err(ToolError::new("schedule.weeklyNeedsDay")),
        };
        for d in days_raw {
            if let Some(n) = d.as_u64() {
                if n <= 6 && !days_of_week.contains(&(n as u8)) {
                    days_of_week.push(n as u8);
                }
            }
        }
        days_of_week.sort_unstable();
        if days_of_week.is_empty() {
            return Err(ToolError::new("schedule.invalidDays"));
        }
    }
    let enabled = match o.get("enabled") {
        None => true,
        Some(v) => v.as_bool().unwrap_or(false),
    };
    let created_at = o
        .get("createdAt")
        .and_then(|v| v.as_i64())
        .filter(|n| *n > 0)
        .unwrap_or(now_ms);
    let last_run_at = o
        .get("lastRunAt")
        .and_then(|v| v.as_i64())
        .filter(|n| *n > 0);

    let mut base = Schedule {
        id,
        name: name.to_string(),
        target: target.to_string(),
        tools,
        cadence,
        time_of_day: time_of_day.to_string(),
        days_of_week,
        enabled,
        created_at,
        last_run_at,
        next_run_at: 0,
    };
    base.next_run_at = compute_next_run(&base, local_from_ms(now_ms))?;
    Ok(base)
}

/// Validasi daftar jadwal utuh (file schedules.json).
pub fn validate_schedule_list(input: &serde_json::Value) -> Result<Vec<Schedule>, ToolError> {
    let obj = match input.as_object() {
        Some(o) => o,
        None => return Err(ToolError::new("schedule.fileInvalid")),
    };
    let arr = match obj.get("schedules").and_then(|v| v.as_array()) {
        Some(a) => a,
        None => return Err(ToolError::new("schedule.fileNotArray")),
    };
    if arr.len() > MAX_SCHEDULES {
        return Err(ToolError::with(
            "schedule.tooMany",
            "max",
            MAX_SCHEDULES.to_string(),
        ));
    }
    let now_ms = chrono::Utc::now().timestamp_millis();
    let mut seen: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for item in arr {
        let s = validate_schedule(item, now_ms)?;
        if seen.contains(&s.id) {
            return Err(ToolError::with("schedule.duplicateId", "id", &s.id));
        }
        seen.push(s.id.clone());
        out.push(s);
    }
    Ok(out)
}

/// Hitung waktu jalan berikutnya (epoch ms, waktu lokal) yang strictly
/// setelah `from`. Harian: hari ini jam itu bila masih di depan, else
/// besok. Mingguan: hari cocok terdekat (termasuk hari ini bila jamnya
/// masih depan).
pub fn compute_next_run(schedule: &Schedule, from: DateTime<Local>) -> Result<i64, ToolError> {
    let (hour, minute) = parse_time_of_day(&schedule.time_of_day)
        .ok_or_else(|| ToolError::new("schedule.invalidTimeFormat"))?;
    let naive = from
        .date_naive()
        .and_hms_opt(hour, minute, 0)
        .ok_or_else(|| ToolError::new("schedule.invalidTimeFormat"))?;
    let candidate = match Local.from_local_datetime(&naive) {
        chrono::LocalResult::Single(dt) => dt,
        chrono::LocalResult::Ambiguous(earliest, _) => earliest,
        chrono::LocalResult::None => {
            // Jam tidak ada di hari itu (lompatan DST): geser maju 1 jam.
            let shifted = naive + Duration::hours(1);
            Local
                .from_local_datetime(&shifted)
                .earliest()
                .unwrap_or(from + Duration::days(1))
        }
    };
    if schedule.cadence == ScheduleCadence::Daily {
        if candidate <= from {
            return Ok((candidate + Duration::days(1)).timestamp_millis());
        }
        return Ok(candidate.timestamp_millis());
    }
    for offset in 0..7 {
        let day = candidate + Duration::days(offset);
        if schedule
            .days_of_week
            .contains(&(day.weekday().num_days_from_sunday() as u8))
            && day > from
        {
            return Ok(day.timestamp_millis());
        }
    }
    // Tidak mungkin tercapai bila daysOfWeek valid, tapi jaga-jaga.
    Ok((candidate + Duration::days(7)).timestamp_millis())
}

/// Apakah jadwal ini jatuh tempo untuk dijalankan sekarang?
pub fn is_schedule_due(schedule: &Schedule, now_ms: i64) -> bool {
    schedule.enabled && schedule.next_run_at <= now_ms
}

/// Jadwal-jadwal yang jatuh tempo sekarang (urutan daftar dipertahankan).
pub fn due_schedules<'a>(schedules: &'a [Schedule], now_ms: i64) -> Vec<&'a Schedule> {
    schedules
        .iter()
        .filter(|s| is_schedule_due(s, now_ms))
        .collect()
}

/// Majukan jadwal untuk run berikutnya: `lastRunAt = now`, `nextRunAt`
/// dihitung ulang. Dipakai ticker SEBELUM run (supaya crash tidak
/// memicu run berulang di tick berikutnya).
pub fn advance_schedule(schedule: &Schedule, now_ms: i64) -> Result<Schedule, ToolError> {
    let mut next = schedule.clone();
    next.last_run_at = Some(now_ms);
    next.next_run_at = compute_next_run(&next, local_from_ms(now_ms))?;
    Ok(next)
}

/// Langkah pipeline untuk satu run jadwal (tool terkunci di jadwal).
/// Args tool dibangun Executor dari step — PlanStep tidak membawa args;
/// nuclei memakai step.templates.
pub fn build_schedule_steps(schedule: &Schedule) -> Vec<PlanStep> {
    let mut steps: Vec<PlanStep> = Vec::new();
    for tool in &schedule.tools {
        match tool {
            ScopeTool::Nmap => steps.push(PlanStep {
                id: format!("sched-{}-nmap", schedule.id),
                title: format!("Port scan {}", schedule.target),
                tool: ToolName::Nmap,
                target: schedule.target.clone(),
                requires_approval: true,
                templates: None,
            }),
            ScopeTool::Nuclei => steps.push(PlanStep {
                id: format!("sched-{}-nuclei", schedule.id),
                title: format!("Nuclei {}", schedule.target),
                tool: ToolName::Nuclei,
                target: schedule.target.clone(),
                requires_approval: true,
                templates: Some(DEFAULT_NUCLEI_TEMPLATES.to_string()),
            }),
            ScopeTool::Sqlmap => steps.push(PlanStep {
                id: format!("sched-{}-sqlmap", schedule.id),
                title: format!("SQLMap {}", schedule.target),
                tool: ToolName::Sqlmap,
                target: schedule.target.clone(),
                requires_approval: true,
                templates: None,
            }),
        }
    }
    steps
}

/// Simpan (buat baru / perbarui) satu jadwal di daftar — port logika
/// `bounty:save-schedule` di main.ts (bagian murni). Jadwal yang sudah
/// ada mempertahankan `createdAt` + `lastRunAt`; `nextRunAt` dihitung
/// ulang hanya bila target/jam/frekuensi/hari berubah. Jadwal baru
/// ditolak bila daftar sudah penuh (maks 20).
pub fn upsert_schedule(
    schedules: &[Schedule],
    input: &serde_json::Value,
    now_ms: i64,
) -> Result<Vec<Schedule>, ToolError> {
    let mut sched = validate_schedule(input, now_ms)?;
    let mut out: Vec<Schedule> = schedules.to_vec();
    if let Some(idx) = out.iter().position(|s| s.id == sched.id) {
        let prev = &out[idx];
        sched.created_at = prev.created_at;
        sched.last_run_at = prev.last_run_at;
        sched.next_run_at = if prev.target == sched.target
            && prev.time_of_day == sched.time_of_day
            && prev.cadence == sched.cadence
            && prev.days_of_week == sched.days_of_week
        {
            prev.next_run_at
        } else {
            compute_next_run(&sched, local_from_ms(now_ms))?
        };
        out[idx] = sched;
    } else {
        if out.len() >= MAX_SCHEDULES {
            return Err(ToolError::new("schedule.maxReached"));
        }
        out.push(sched);
    }
    Ok(out)
}

/// Muat jadwal dari disk. File hilang → daftar kosong.
pub fn load_schedules(user_data_dir: &Path) -> Result<Vec<Schedule>, ToolError> {
    match fs::read_to_string(schedules_file_path(user_data_dir)) {
        Ok(raw) => {
            let parsed: serde_json::Value =
                serde_json::from_str(&raw).map_err(|_| ToolError::new("schedules.invalidJson"))?;
            validate_schedule_list(&parsed)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(_) => Err(ToolError::new("schedules.invalidJson")),
    }
}

/// Validasi + simpan daftar jadwal ke disk (mode 0600, tanpa newline
/// akhir — sama seperti TS `JSON.stringify({schedules}, null, 2)`).
pub fn save_schedules(
    user_data_dir: &Path,
    schedules: &[Schedule],
) -> Result<Vec<Schedule>, ToolError> {
    let valid = validate_schedule_list(&serde_json::json!({ "schedules": schedules }))?;
    let contents = serde_json::to_string_pretty(&serde_json::json!({ "schedules": valid }))
        .map_err(|_| ToolError::new("schedules.invalidJson"))?;
    super::write_file_0600(&schedules_file_path(user_data_dir), &contents)
        .map_err(|e| ToolError::with("schedules.saveFailed", "detail", e.to_string()))?;
    Ok(valid)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn tmpdir() -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir =
            std::env::temp_dir().join(format!("bountyswarm-t7-sched-{n}-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample_input() -> serde_json::Value {
        json!({
            "id": "sched-1",
            "name": "Scan malam",
            "target": "http://localhost:8080/cari?q=1",
            "tools": ["nmap", "nuclei"],
            "cadence": "daily",
            "timeOfDay": "02:30",
            "daysOfWeek": [],
            "enabled": true,
            "createdAt": 1700000000000_i64,
            "lastRunAt": null,
        })
    }

    fn local_dt(y: i32, mo: u32, d: u32, h: u32, mi: u32) -> DateTime<Local> {
        Local
            .from_local_datetime(
                &chrono::NaiveDate::from_ymd_opt(y, mo, d)
                    .unwrap()
                    .and_hms_opt(h, mi, 0)
                    .unwrap(),
            )
            .earliest()
            .unwrap()
    }

    #[test]
    fn validate_schedule_ok_daily_next_run() {
        let s = validate_schedule(
            &sample_input(),
            local_dt(2026, 12, 6, 1, 0).timestamp_millis(),
        )
        .unwrap();
        assert_eq!(
            s.next_run_at,
            local_dt(2026, 12, 6, 2, 30).timestamp_millis()
        );
        assert_eq!(s.tools, vec![ScopeTool::Nmap, ScopeTool::Nuclei]);
    }

    #[test]
    fn validate_schedule_next_run_tomorrow_when_time_passed() {
        let s = validate_schedule(
            &sample_input(),
            local_dt(2026, 12, 6, 3, 0).timestamp_millis(),
        )
        .unwrap();
        assert_eq!(
            s.next_run_at,
            local_dt(2026, 12, 7, 2, 30).timestamp_millis()
        );
    }

    #[test]
    fn validate_schedule_weekly_picks_nearest_day() {
        let mut input = sample_input();
        input["cadence"] = json!("weekly");
        input["daysOfWeek"] = json!([1, 5]); // Senin + Jumat
                                             // 2026-12-06 adalah Minggu; Senin terdekat = 2026-12-07.
        let s = validate_schedule(&input, local_dt(2026, 12, 6, 3, 0).timestamp_millis()).unwrap();
        assert_eq!(
            s.next_run_at,
            local_dt(2026, 12, 7, 2, 30).timestamp_millis()
        );
        assert_eq!(s.days_of_week, vec![1, 5]);
    }

    #[test]
    fn validate_schedule_rejects_bad_inputs() {
        let mut bad = sample_input();
        bad["name"] = json!("");
        assert_eq!(
            validate_schedule(&bad, 0).unwrap_err().code,
            "schedule.invalidName"
        );
        let mut bad = sample_input();
        bad["target"] = json!("8.8.8.8");
        assert_eq!(
            validate_schedule(&bad, 0).unwrap_err().code,
            "schedule.invalidTarget"
        );
        let mut bad = sample_input();
        bad["tools"] = json!([]);
        assert_eq!(
            validate_schedule(&bad, 0).unwrap_err().code,
            "schedule.emptyTools"
        );
        let mut bad = sample_input();
        bad["tools"] = json!(["nmap", "nuklir"]);
        assert_eq!(
            validate_schedule(&bad, 0).unwrap_err().code,
            "schedule.unknownTool"
        );
        let mut bad = sample_input();
        bad["tools"] = json!(["nuclei"]);
        bad["target"] = json!("localhost");
        assert_eq!(
            validate_schedule(&bad, 0).unwrap_err().code,
            "schedule.nucleiNeedsUrl"
        );
        let mut bad = sample_input();
        bad["tools"] = json!(["sqlmap"]);
        bad["target"] = json!("http://localhost/cari");
        assert_eq!(
            validate_schedule(&bad, 0).unwrap_err().code,
            "schedule.sqlmapNeedsParam"
        );
        let mut bad = sample_input();
        bad["timeOfDay"] = json!("25:00");
        assert_eq!(
            validate_schedule(&bad, 0).unwrap_err().code,
            "schedule.invalidTime"
        );
        let mut bad = sample_input();
        bad["cadence"] = json!("weekly");
        bad["daysOfWeek"] = json!([]);
        assert_eq!(
            validate_schedule(&bad, 0).unwrap_err().code,
            "schedule.weeklyNeedsDay"
        );
    }

    #[test]
    fn validate_schedule_list_rejects_duplicates_and_too_many() {
        let dup = json!({"schedules": [sample_input(), sample_input()]});
        assert_eq!(
            validate_schedule_list(&dup).unwrap_err().code,
            "schedule.duplicateId"
        );
        let many: Vec<_> = (0..21)
            .map(|i| {
                let mut s = sample_input();
                s["id"] = json!(format!("sched-{i}"));
                s
            })
            .collect();
        assert_eq!(
            validate_schedule_list(&json!({"schedules": many}))
                .unwrap_err()
                .code,
            "schedule.tooMany"
        );
        assert_eq!(
            validate_schedule_list(&json!({"schedules": "bukan-array"}))
                .unwrap_err()
                .code,
            "schedule.fileNotArray"
        );
    }

    #[test]
    fn build_schedule_steps_carries_nuclei_templates() {
        let s = validate_schedule(
            &sample_input(),
            local_dt(2026, 12, 6, 1, 0).timestamp_millis(),
        )
        .unwrap();
        let steps = build_schedule_steps(&s);
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[0].tool, ToolName::Nmap);
        assert_eq!(steps[0].id, "sched-sched-1-nmap");
        assert_eq!(steps[1].tool, ToolName::Nuclei);
        assert_eq!(steps[1].templates.as_deref(), Some("http/technologies"));
    }

    #[test]
    fn due_and_advance() {
        let mut s = validate_schedule(
            &sample_input(),
            local_dt(2026, 12, 6, 1, 0).timestamp_millis(),
        )
        .unwrap();
        s.next_run_at = local_dt(2026, 12, 6, 2, 30).timestamp_millis();
        assert!(!is_schedule_due(
            &s,
            local_dt(2026, 12, 6, 2, 0).timestamp_millis()
        ));
        assert!(is_schedule_due(
            &s,
            local_dt(2026, 12, 6, 2, 30).timestamp_millis()
        ));
        let advanced =
            advance_schedule(&s, local_dt(2026, 12, 6, 2, 30).timestamp_millis()).unwrap();
        assert_eq!(
            advanced.last_run_at,
            Some(local_dt(2026, 12, 6, 2, 30).timestamp_millis())
        );
        assert_eq!(
            advanced.next_run_at,
            local_dt(2026, 12, 7, 2, 30).timestamp_millis()
        );
        assert_eq!(
            due_schedules(
                &[s.clone()],
                local_dt(2026, 12, 6, 2, 30).timestamp_millis()
            )
            .len(),
            1
        );
    }

    #[test]
    fn upsert_preserves_created_and_last_run() {
        let now = local_dt(2026, 12, 6, 1, 0).timestamp_millis();
        let s = validate_schedule(&sample_input(), now).unwrap();
        let list = vec![s];
        // Perbarui nama saja → nextRunAt dipertahankan.
        let mut input = sample_input();
        input["name"] = json!("Nama baru");
        let out = upsert_schedule(&list, &input, now).unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].created_at, 1700000000000);
        assert_eq!(out[0].next_run_at, list[0].next_run_at);
        // Ubah jam → nextRunAt dihitung ulang.
        let mut input = sample_input();
        input["timeOfDay"] = json!("04:00");
        let out = upsert_schedule(&list, &input, now).unwrap();
        assert_eq!(
            out[0].next_run_at,
            local_dt(2026, 12, 6, 4, 0).timestamp_millis()
        );
        // Jadwal baru ke-21 ditolak.
        let mut full: Vec<Schedule> = (0..20)
            .map(|i| {
                let mut s = sample_input();
                s["id"] = json!(format!("sched-{i}"));
                validate_schedule(&s, now).unwrap()
            })
            .collect();
        let mut extra = sample_input();
        extra["id"] = json!("sched-baru");
        assert_eq!(
            upsert_schedule(&full, &extra, now).unwrap_err().code,
            "schedule.maxReached"
        );
        full.pop();
        assert_eq!(upsert_schedule(&full, &extra, now).unwrap().len(), 20);
    }

    #[test]
    fn is_schedule_due_ignores_disabled_and_future() {
        let now = local_dt(2026, 12, 6, 2, 30).timestamp_millis();
        let mut s = validate_schedule(
            &sample_input(),
            local_dt(2026, 12, 6, 1, 0).timestamp_millis(),
        )
        .unwrap();
        s.next_run_at = now;
        assert!(is_schedule_due(&s, now));
        // Nonaktif → tidak jatuh tempo walau waktunya lewat.
        let mut disabled = s.clone();
        disabled.enabled = false;
        assert!(!is_schedule_due(&disabled, now));
        // Waktu jalan masih di depan → belum jatuh tempo.
        let mut future = s.clone();
        future.next_run_at = now + 60_000;
        assert!(!is_schedule_due(&future, now));
        // due_schedules menyaring + mempertahankan urutan daftar.
        let all = [disabled, future, s.clone()];
        let due = due_schedules(&all, now);
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].id, s.id);
    }

    #[test]
    fn advance_schedule_weekly_goes_to_next_matching_day() {
        // Mingguan Senin+Jumat; 2026-12-07 = Senin, 2026-12-11 = Jumat.
        let mut input = sample_input();
        input["cadence"] = json!("weekly");
        input["daysOfWeek"] = json!([1, 5]);
        let s = validate_schedule(&input, local_dt(2026, 12, 6, 3, 0).timestamp_millis()).unwrap();
        assert_eq!(
            s.next_run_at,
            local_dt(2026, 12, 7, 2, 30).timestamp_millis()
        );
        let advanced = advance_schedule(&s, s.next_run_at).unwrap();
        assert_eq!(advanced.last_run_at, Some(s.next_run_at));
        assert_eq!(
            advanced.next_run_at,
            local_dt(2026, 12, 11, 2, 30).timestamp_millis()
        );
    }

    #[test]
    fn validate_schedule_dedupes_tools_and_days() {
        let mut input = sample_input();
        input["tools"] = json!(["nuclei", "nmap", "nuclei"]);
        input["cadence"] = json!("weekly");
        input["daysOfWeek"] = json!([5, 1, 5]);
        let s = validate_schedule(&input, local_dt(2026, 12, 6, 1, 0).timestamp_millis()).unwrap();
        assert_eq!(s.tools, vec![ScopeTool::Nuclei, ScopeTool::Nmap]);
        assert_eq!(s.days_of_week, vec![1, 5]);
    }

    #[test]
    fn save_schedules_has_no_trailing_newline() {
        // Paritas TS: schedules.json ditulis TANPA newline di akhir.
        let dir = tmpdir();
        let s = validate_schedule(
            &sample_input(),
            local_dt(2026, 12, 6, 1, 0).timestamp_millis(),
        )
        .unwrap();
        save_schedules(&dir, &[s]).unwrap();
        let raw = fs::read_to_string(schedules_file_path(&dir)).unwrap();
        assert!(!raw.ends_with('\n'));
    }

    #[test]
    fn load_save_roundtrip_and_missing_file() {
        let dir = tmpdir();
        assert!(load_schedules(&dir).unwrap().is_empty());
        let s = validate_schedule(
            &sample_input(),
            local_dt(2026, 12, 6, 1, 0).timestamp_millis(),
        )
        .unwrap();
        let saved = save_schedules(&dir, &[s.clone()]).unwrap();
        assert_eq!(saved.len(), 1);
        // Muat ulang: semua field sama KECUALI nextRunAt yang dihitung
        // ulang dari waktu sekarang — persis perilaku TS
        // (validateSchedule selalu memanggil computeNextRun).
        let loaded = load_schedules(&dir).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].id, s.id);
        assert_eq!(loaded[0].name, s.name);
        assert_eq!(loaded[0].target, s.target);
        assert_eq!(loaded[0].tools, s.tools);
        assert_eq!(loaded[0].cadence, s.cadence);
        assert_eq!(loaded[0].time_of_day, s.time_of_day);
        assert!(loaded[0].next_run_at > chrono::Utc::now().timestamp_millis());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(schedules_file_path(&dir))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }
        // JSON rusak → schedules.invalidJson.
        fs::write(schedules_file_path(&dir), "{ rusak").unwrap();
        assert_eq!(
            load_schedules(&dir).unwrap_err().code,
            "schedules.invalidJson"
        );
    }
}
