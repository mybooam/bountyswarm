# Template Nuclei Bawaan

BountySwarm menyertakan sedikit template Nuclei **bawaan** supaya
`run_nuclei` tetap berguna tanpa mengunduh `nuclei-templates` (repo
resmi, ratusan MB) di mesin Bos.

| Template | Severity | Yang dicek |
| --- | --- | --- |
| `http/technologies` | info | Header `Server` / `X-Powered-By` / dsb. |
| `http/missing-security-headers` | medium | Ketiga header keamanan umum tidak ada. |
| `http/exposed-git-config` | high | `/.git/config` bisa dibaca publik. |

Cara kerja: runner Nuclei di main process memetakan ID template ke file
di direktori ini (`NUCLEI_TEMPLATES_DIR` bisa menimpa lokasinya). ID yang
tidak ada di sini diteruskan apa adanya — Nuclei akan mencarinya di
direktori template-nya sendiri, atau gagal dengan pesan yang jelas.

Menambah template sendiri: letakkan file `.yaml` di sini (atau di
direktori lain lalu rujuk lewat path absolut di `PlanStep.templates`),
lalu validasi dengan:

```bash
nuclei -validate -t templates/nuclei/http/technologies.yaml
```

Untuk koleksi lengkap resmi: `nuclei -update-templates` (butuh internet).
