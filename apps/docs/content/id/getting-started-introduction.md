---
title: Pengantar
description: Vivera adalah pipeline skill yang memandu agent coding AI dari ide dan desain, melalui persetujuan plan, TDD, debugging, dan verifikasi, sampai debt sweep (penyisiran utang).
category: getting-started
slug: introduction
order: 1
source: README.md
source_hash: "97262e74d75d"
---

<p align="center">
  <img alt="Vivera, maskot proyek ini, dalam gambar piksel: perempuan muda berambut cokelat pendek dengan kerudung kepala kuning dan rok hijau bertepi lurik berdiri di kebun sayur saat matahari terbit sambil memegang lobak yang baru dipanen. Lobak, stroberi, kubis, timun, dan kentang tumbuh di belakangnya." src="https://raw.githubusercontent.com/belajarcarabelajar/vivera/main/docs/images/vivera/farm.svg" width="100%">
  <br>
  <em>Vivera, nama fiktif yang terinspirasi dari Elli dalam Harvest Moon: Back to Nature.</em>
</p>

Pipeline skill yang memandu agent coding AI melalui seluruh siklus hidup rekayasa perangkat lunak: **Ide -> Desain -> Plan -> Gerbang Persetujuan Manusia -> TDD -> Debugging Sistematis -> Orkestrasi Subagent -> Verifikasi -> Penyelesaian -> Debt Sweep Penutupan Sesi (penyisiran utang)**.

- **Empat komponen bergerbang.** Brainstorming → Penulisan Plan → TDD → Verifikasi. Tidak ada yang ditulis sebelum manusia menyetujui desainnya. Pekerjaan dengan lebih dari satu tugas juga mendapat plan tertulis yang disetujui sebelum dijalankan. Jalur **Deep Research** hanya berjalan ketika sebuah keputusan bergantung pada informasi yang tidak ada di codebase. Pekerjaan yang lebih besar dibagi ke beberapa subagent. Tugas yang kecil dan berisiko rendah lewat jalur ringan: satu desain, satu persetujuan, dan tanpa subagent untuk penulisannya.
- **Satu sumber kebenaran.** `VIVERA.md` menjaga invarian kontekstual, batasan keamanan, dan gerbang persetujuan manusia tetap terlihat sepanjang run.
- **Verifikasi adalah gerbang terakhir, bukan langkah terakhir.** Di jalur penuh, setelah pekerjaan selesai dan buktinya hijau, agent memanen setiap item dari sesi itu yang sempat diperhatikan tetapi belum ditutup, memeringkat 3-5 tindak lanjut yang bisa diselesaikan saat itu juga, lalu menanyakannya sebagai kotak centang multi-select di widget prompt milik harness sendiri. Sesi berakhir tanpa utang coding yang belum diperiksa. Bila ada plan, statusnya harus `Done 100%` dulu, kecuali task terminal seperti render atau deploy, yang dijalankan sekali setelah sweep. Tugas ringan tidak memakai sweep: pesan akhirnya menyebut apa yang belum diperiksa dan setiap risiko yang masih terbuka.

## Kapan Memakainya

Pakai Vivera untuk pekerjaan yang panjang, berisiko, atau berakhir menjadi pull request: fitur baru, bug yang penyebabnya belum diketahui, perubahan pada data, pembayaran, atau keamanan, dan pekerjaan yang akan dilanjutkan sesi lain.

Tidak perlu memakainya untuk pertanyaan, perubahan satu baris yang tidak berisiko, atau percobaan yang akan dibuang. Untuk tugas kecil, agent tanpa Vivera lebih murah, dan pada lima tugas coding kecil yang masing-masing dijalankan sekali, kami tidak melihat perbedaan hasil.

Yang ditambahkan Vivera adalah cara kerjanya: agent menunjukkan desain dan menunggu persetujuanmu, menyebut perintah dan exit code di balik setiap klaim, tidak menulis baris atribusi di commit, dan membagi pekerjaan yang tidak saling bergantung ke beberapa subagent.

## Instalasi

```bash
git clone https://github.com/belajarcarabelajar/vivera.git
cd vivera
./install.sh           # installs into every agent harness it detects
./install.sh --check   # prints check: CURRENT and exits 0 when the install is in order
```

Jalankan `./install.sh --dry-run` lebih dulu untuk melihat apa yang akan dilakukannya tanpa menulis apa pun. Tier, flag, dan jalur instalasi lainnya ada di [Mulai Cepat & Instalasi](/id/docs/getting-started/quick-start/).

## Harvest Sprites

**Vivera** adalah nama fiktif yang terinspirasi dari Elli, salah satu karakter dalam *Harvest Moon: Back to Nature*. Kosakata di sekitar pipeline ini meminjam dari game yang sama: skill adalah tanaman, pull request adalah lamaran Blue Feather (bulu biru), subagent adalah tujuh Harvest Sprites (peri panen; menyiram berarti keep-alive, merawat hewan berarti aset berumur panjang, memanen berarti shipping), dan registry PR adalah shipping bin (kotak pengiriman). Nuansa ini hanya kosmetik; setiap perintah, path, dan perilaku dalam dokumen ini bermakna harfiah. Lihat [Glosarium Vivera](/id/docs/reference/glossary-full/).

<table align="center">
  <tr>
    <td align="center"><a href="/id/docs/reference/harvest-sprites/"><img src="https://raw.githubusercontent.com/belajarcarabelajar/vivera/main/docs/images/sprites/chef.png" alt="Chef, Harvest Sprite merah, tertawa, bertudung tomat, memegang cangkul" width="72"></a><br><b>Chef</b></td>
    <td align="center"><a href="/id/docs/reference/harvest-sprites/"><img src="https://raw.githubusercontent.com/belajarcarabelajar/vivera/main/docs/images/sprites/nappy.png" alt="Nappy, Harvest Sprite oranye, tersenyum, bertudung labu, memegang sekop kecil" width="72"></a><br><b>Nappy</b></td>
    <td align="center"><a href="/id/docs/reference/harvest-sprites/"><img src="https://raw.githubusercontent.com/belajarcarabelajar/vivera/main/docs/images/sprites/hoggy.png" alt="Hoggy, Harvest Sprite kuning, tertidur sambil berdiri, bertudung labu kuning, memegang garu" width="72"></a><br><b>Hoggy</b></td>
    <td align="center"><a href="/id/docs/reference/harvest-sprites/"><img src="https://raw.githubusercontent.com/belajarcarabelajar/vivera/main/docs/images/sprites/timid.png" alt="Timid, Harvest Sprite hijau, cemas, bertudung paprika, memegang kaca pembesar" width="72"></a><br><b>Timid</b></td>
    <td align="center"><a href="/id/docs/reference/harvest-sprites/"><img src="https://raw.githubusercontent.com/belajarcarabelajar/vivera/main/docs/images/sprites/aqua.png" alt="Aqua, Harvest Sprite biru muda, tenang, bertudung bunga biru dan berpita putih, memegang kaca pembesar" width="72"></a><br><b>Aqua</b></td>
    <td align="center"><a href="/id/docs/reference/harvest-sprites/"><img src="https://raw.githubusercontent.com/belajarcarabelajar/vivera/main/docs/images/sprites/staid.png" alt="Staid, Harvest Sprite biru tua, serius, bertudung bluberi dan berkacamata, memegang papan klip" width="72"></a><br><b>Staid</b></td>
    <td align="center"><a href="/id/docs/reference/harvest-sprites/"><img src="https://raw.githubusercontent.com/belajarcarabelajar/vivera/main/docs/images/sprites/bold.png" alt="Bold, Harvest Sprite ungu, menyeringai, bertudung terung, memegang jaring serangga" width="72"></a><br><b>Bold</b></td>
  </tr>
</table>

Setiap sprite adalah subagent bernama dengan satu peran tetap: Chef, Nappy, dan Hoggy mengimplementasikan, Timid dan Aqua meriset, Staid me-review, dan Bold men-debug. Potret, sifat di dalam game, dan peran mereka ada di [Harvest Sprites](/id/docs/reference/harvest-sprites/).

Dokumentasi ini juga dipublikasikan di [vivera.belajarcarabelajar.com/docs](https://vivera.belajarcarabelajar.com/docs/), dan sesi 1-on-1 memiliki halamannya sendiri di [vivera.belajarcarabelajar.com/1-on-1](https://vivera.belajarcarabelajar.com/1-on-1/). Push ke `main` yang mengubah input dokumentasi men-deploy situs ini melalui `.github/workflows/docs-deploy.yml`, dan `bun run docs:drift` melaporkan apakah situs live sudah menyajikan commit dokumentasi terbaru dari `main`.

## Panduan

Sisa dokumentasi berada di [`docs/guide/`](https://github.com/belajarcarabelajar/vivera/tree/main/docs/guide) dan di `docs/`, satu file untuk setiap halaman situs dokumentasi, sesuai urutan situs. Halaman yang terlalu panjang untuk satu file dipecah per subbagian menjadi beberapa bagian bernomor.

- [Struktur Repositori](/docs/getting-started/repository-structure/), lanjut di bagian [2](/docs/getting-started/repository-structure/)
- [Mulai Cepat & Instalasi](/docs/getting-started/quick-start/), lanjut di bagian [2](/docs/getting-started/quick-start/), [3](/docs/getting-started/quick-start/), [4](/docs/getting-started/quick-start/)
- [Siklus Hidup Eksekusi](/docs/pipeline/execution-lifecycle/)
- [Model Eksekusi: Subagent Lebih Dulu, Fan-Out Proporsional](/docs/pipeline/execution-model/)
- [Konfirmasi Tanpa Mengetik](/docs/pipeline/confirmations/)
- [Alur Kerja Riset Mendalam](/docs/pipeline/deep-research/)
- [Menjalankan Plan ultra-plan/v1](/docs/pipeline/executing-a-plan/)
- [Mirroring Plan: Obsidian dan GitHub Issues](/docs/pipeline/plan-mirroring/)
- [Checklist Plan (daftar to-do)](/docs/pipeline/plan-checklist/)
- [Pengiriman Pull Request & Batch Merge](/docs/pipeline/pr-delivery/)
- [Rendering Mermaid](/docs/tooling/mermaid-rendering/)
- [Snippet Pemicu](/docs/tooling/trigger-snippets/), lanjut di bagian [2](/docs/tooling/trigger-snippets/), [3](/docs/tooling/trigger-snippets/)
- [Pengindeksan Vault dan Verifikasi Knowledge Graph](/docs/tooling/vault-indexing/)
- [Audit Siklus Hidup Plan dan Penyelesaian Task](/docs/tooling/lifecycle-audit/)
- [Validasi & Pemeriksaan Kualitas](/docs/tooling/validation/)
- [Template Pendamping](/docs/reference/companion-templates/)
- [Contoh](/docs/reference/examples/)
- [Pemberitahuan Pihak Ketiga dan Penafian](/docs/reference/third-party-notices/)
- [Lisensi](/docs/reference/license/)
- [Glosarium Vivera](/docs/reference/glossary/)
- [Glosarium Vivera Lengkap](/docs/reference/glossary-full/)
- [Harvest Sprites](/docs/reference/harvest-sprites/)
- [Integritas Integrasi graphify](/docs/integrations/graphify-integrity/)
- [Runbook Integrasi graphify](/docs/integrations/graphify-runbook/)

Vivera adalah proyek independen yang tidak berafiliasi dengan dan tidak didukung oleh pemegang hak Harvest Moon / Story of Seasons, maupun oleh Anthropic atau OpenCode; nama-nama itu dipakai hanya untuk merujuk pada karya dan produk mereka.
