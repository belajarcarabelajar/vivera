TinyFish didokumentasikan di dalam master skill itu sendiri, di bagian
`Web Evidence & Retrieval` (TinyFish): tangga eskalasi empat anak tangga
(`search` → `fetch_content` → `run_web_automation` → `create_browser_session`),
set parameter yang penting, aturan pengelolaan run dan biaya, serta jebakan yang
perlu diwaspadai. Dulu TinyFish dikirim sebagai skill vendored terpisah (use-tinyfish,
dipasang oleh `install.sh` §6b yang kini sudah dihapus); pemisahan itu dihentikan karena
kedua sumber kebenaran sudah tidak sinkron, dan salinan khusus CLI tidak pernah menjelaskan
tool MCP yang benar-benar dipanggil agent. Satu master skill, satu set aturan.

Skill dipasang melalui `skills/vivera/`, yang berupa kumpulan symlink ke
root repo, bukan salinan. File master tetap bersumber tunggal, dan
`render-diagrams.sh` melewati file symlink sehingga diagram yang sama tidak pernah dirender dua kali.

<a id="session-metrics"></a>
## Metrik sesi

`bun run metrics` (`scripts/session-metrics.mjs`) melaporkan berapa biaya pipeline dan bagaimana perilakunya, dibaca hanya dari transkrip Claude Code di `~/.claude/projects/<slug>` dan dari `pr.registry.json`. Script ini menghitung sesi utama, run subagent per tipe, panggilan API, token, padanan harga daftar API dalam USD, konteks panggilan pertama, panggilan `AskUserQuestion`, pemuatan Skill, PR yang di-merge, dan trailer `Fixes:` di `origin/main` (kunci JSON `escapes`).

```bash
bun run metrics -- --since 2026-10-09 --until 2026-10-19 --json
```

Sebuah sesi dimasukkan ke jendela `--since`/`--until` (hari UTC penuh) berdasarkan timestamp pertamanya, dan id pesan yang muncul di dua file transkrip dihitung sekali. Script ini hanya mencetak hitungan, tidak pernah teks transkrip, input tool, atau hasil tool. Direktori proyek yang tidak ada keluar dengan exit 1, karena sumber yang tidak terbaca bukan hasil kosong. Transkrip arsip yang berupa symlink ikut dihitung, dan transkrip yang tidak bisa dibaca disebutkan di catatan dan di `unreadableTranscripts`.

Banyak perbaikan tidak memakai trailer `Fixes:`, jadi hitungan itu terlalu rendah. `bun run metrics:followup -- --since 2026-10-09 --until 2026-10-19` (`scripts/followup-fixes.mjs`) memperkirakannya dari riwayat git: dari pull request yang di-merge dan mengubah kode, berapa yang barisnya diubah lagi oleh commit perbaikan dari pull request lain sesudahnya dalam 14 hari.

Angka dolar dihitung per panggilan API dengan harga model panggilan itu sendiri dan TTL cache-nya (penulisan cache 5 menit 1,25x harga input, penulisan 1 jam 2x), memakai tabel harga bertanggal yang tanggalnya dicetak sebagai `pricesAsOf`, lalu dirinci per model. Angka ini adalah padanan harga daftar API untuk token yang sama, bukan jumlah yang ditagihkan: langganan ditagih dengan cara lain. Panggilan dari model yang belum punya harga tidak ikut dihitung dan disebutkan di catatan (notes), jadi angka itu bukan nol bagi model tersebut, hanya belum lengkap.

Biaya per PR yang di-merge (`perMergedPr.costUsd`) hanya mencakup pekerjaan yang bisa ditelusuri. Sesi utama terhubung ke sesi registry bila salah satu perintah Bash atau skrip REPL-nya menjalankan `pr-registry.mjs` dengan `claim --session <slug>`, `open <slug>`, `pr <slug>`, atau `state <slug>`. Angkanya adalah biaya sesi yang terhubung ke setidaknya satu PR yang di-merge di dalam jendela waktu, termasuk subagennya, dibagi jumlah PR berbeda yang terhubung ke sesi itu, di repositori mana pun. `prCost` dan dua baris teks menunjukkan sejauh mana cakupannya: PR yang tercakup dan semua PR yang di-merge di registry, serta sesi yang tidak menghasilkan merge beserta biayanya. Slug yang disimpan di variabel shell atau skrip tidak ditelusuri, dan subagen yang transkrip utamanya tidak terbaca tidak masuk ke jumlah mana pun. Bila tidak ada PR yang tercakup, angkanya `n/a` (`null` di JSON), bukan nol. Baris per PR lainnya tetap membagi semua isi jendela waktu dengan PR yang di-merge di repositori ini. Satu entri registry boleh mencatat PR lain dari sesinya di `extra_prs` (`[{ number, state, merged_at }]`), dan tiap PR yang sudah di-merge dihitung satu.

Tiga baris `target:` (kunci JSON `targets`) membandingkan biaya per PR yang di-merge, jumlah subagen per sesi utama, dan porsi prefiks awal dengan batas maksimum yang dipilih berdasarkan pertimbangan di `scripts/lib/pr-cost-target.mjs`. Tiap baris berstatus `within`, `over`, atau `unknown` (`n/a` di teks); bila ada panggilan dari model tanpa harga sehingga biayanya belum lengkap, statusnya `unknown`, kecuali sudah melewati batas. Baris ini hanya informasi: exit code tidak berubah.

<a id="scripts-without-a-section-of-their-own"></a>
## Script yang tidak punya bagian sendiri

Pohon di atas hanya mencantumkan sebagian isi `scripts/`, dan bagian-bagian berikutnya
mendokumentasikan sebagian besar sisanya. Script berikut tidak punya bagian sendiri, jadi
tabel inilah tempat penjelasannya. Setiap baris diambil dari komentar header script itu
sendiri. File test (`*.test.mjs`) berada di samping script yang diujinya dan tidak dicantumkan.

| Script | Fungsinya |
|---|---|
| `install-skill-links.mjs` | Menautkan setiap skill di `skills/` ke `~/.config/opencode/skills/`, satu-satunya tempat yang dibaca tool skill OpenCode. Tidak pernah menimpa file asli atau symlink asing. `install.sh` juga menautkan phase skill; script ini adalah cara mandiri untuk menjalankan ulang atau memverifikasi bagian itu saja. `bun run skills:link` menerapkan tautan, `bun run skills:check` keluar dengan kode 1 jika ada tautan yang hilang atau usang, `--dry-run` mencetak aksinya. |
| `ci-targeted.mjs` | `bun run ci:targeted`, gate default untuk commit dan PR. Memilih pemeriksaan berdasarkan file yang berubah terhadap `origin/main`: graf import di `scripts/`, `validate` untuk skill dan template, pemeriksaan agents dan snippets hanya saat bagian itu berubah, `render-diagrams` hanya untuk sumber diagram, serta aturan copy dan pemeriksaan ukuran file selalu. Test yang membaca seluruh `scripts/` menyatakannya dengan baris komentar `// ci-targeted: scans scripts/`, dan setiap perubahan di bawah `scripts/` memilih test itu. File konfigurasi root dan toolchain (`package.json` kecuali yang berubah hanya `scripts`-nya, `bun.lock`, installer) atau path yang tidak dikenali memilih `bun run ci` penuh. `--rencana` (`--plan`) mencetak pemeriksaan yang dipilih beserta alasannya; `--penuh` (`--full`) menjalankan `bun run ci` penuh. Eval yang terpilih tetapi tidak bisa jalan membuat gate gagal; `--waive-eval "<alasan>"` melewatinya dan mencetak alasannya. Setiap run di tree yang bersih meninggalkan tanda terima untuk commit itu di direktori git. |
| `gate-cloud.mjs` | `bun run gate:cloud`, gate yang sama di container bersih lewat `ma-run`, untuk branch yang sudah di-push. Perintah ini selalu menyertakan base dan alat yang dibutuhkan gate, lalu memeriksa pesan commit yang asli di mesin ini, dan menulis tanda terima yang sama. |
| `frontmatter-strict.mjs` | Menjalankan frontmatter plan melalui pemeriksaan YAML yang ketat. Parser milik runner sendiri hanyalah subset yang longgar, jadi sebuah plan bisa lolos dari parser itu tetapi tetap bukan YAML yang valid. |
| `validate-lib.mjs` | Bagian murni yang bisa di-import dari `validate-skill.mjs`, ditambah `renderMermaidBatch`, agar unit test bisa mengunci pemeriksaannya. |
| `mermaid-batch.mjs` | Merender daftar file `.mmd` dari stdin dengan fallback batch-and-bisect, dipakai bersama oleh `render-diagrams.sh` dan `validate-skill.mjs`. |
| `puppeteer-browser.mjs` | Mengarahkan `mmdc` ke Chromium atau Chrome sistem di PATH saat `~/.cache/puppeteer` tidak ada dan `PUPPETEER_EXECUTABLE_PATH` tidak diset, dipakai bersama oleh `render-diagrams.sh` dan `validate-skill.mjs`. |
| `skill-corpus.mjs` | Menyimpan daftar phase skill dan `readSkillCorpus`, yang membaca master skill dan phase skill sekaligus untuk para validator. |
| `vault-index-merge.mjs` | Menggabungkan chunk-chunk menjadi satu `graph.json`. |

<a id="frozen-surfaces"></a>
## Permukaan yang dibekukan

Permukaan berikut tetap menyimpan kode dan tesnya, tetapi tidak mendapat fitur baru dan tidak di-deploy sampai rilis bertag pertama (pembekuan dicabut begitu ada tag `v*`):

- Situs dokumentasi di `apps/docs`.
- Installer Windows: `install.ps1` dan `scripts/install/windows-*.ps1`.
- Setup container: `Dockerfile` dan `.devcontainer`.
- Tooling rilis: `scripts/bootstrap.sh` dan `scripts/release`.
