# Workspace dan akses multi-user

**Status 4/5 fase selesai lokal · 21 Desember 2026**

Tujuan awalnya sederhana. Dua guru bisa mengelola host sekolah bersama. Teman yang hanya punya akses ke proyek pribadi tidak bisa melihat atau mengubah host sekolah. Platform Admin bisa melihat semua host, pembuatnya, dan status konfigurasi dari satu halaman.

| Fase | Hasil yang bisa dicoba | Status |
|---|---|---|
| 1 | Buat workspace dan pasang role per anggota | Lulus tes lokal |
| 2 | Batasi jaringan dan domain yang boleh dipublikasikan | Lulus tes lokal |
| 3 | Pindah workspace, lihat seluruh host dan siapa yang mengubahnya | Lulus tes lokal |
| 4 | Uji reconcile lintas workspace dan pemulihan saat gagal | Lulus tes lokal |
| 5 | Migrasi dan uji terbatas di homelab | Belum mulai |

Setiap fase mencakup backend, UI shadcn yang relevan, dan tes izin. Uji fase 1–4 di lingkungan terpisah. Buka akses tulis ke pengguna lain pada fase 5 setelah pengujian lulus.

## Keputusan desain

- Gunakan kembali tabel `applications` dan `application_memberships`. UI memakai istilah Workspace. Pertahankan ID, nama field API, dan relasi host yang ada.
- Satu host milik satu workspace. Pembuat host tercatat untuk audit. Menghapus membership tidak menghapus host.
- Satu user bisa punya satu role di setiap workspace. Platform Admin berlaku global.
- Pertahankan satu PostgreSQL, satu reconciler, satu agent, satu NGINX. Semua workspace berbagi IP publik dan konfigurasi aktif. Domain utama dan alias harus unik di seluruh gateway.
- Pertahankan `Default` untuk data lama. Buat personal workspace saat diperlukan. Akun yang hanya bergabung ke Sekolah cukup punya satu workspace.

## Fase 1 — Workspace, user, dan role

- [x] Platform Admin bisa membuat dan mengganti nama workspace, memilih Owner pertama, serta mengelola akun melalui Access. Hindari penghapusan workspace karena relasi host saat ini memakai `ON DELETE CASCADE`.
- [x] Tambahkan halaman anggota per workspace. Owner dapat menambah akun yang sudah ada lewat email, mengganti role dan mencabut akses dalam workspace itu saja. Jangan berikan daftar global user, reset password, atau akses ke role platform.
- [x] Ubah satu membership per operasi. Cegah perubahan bersamaan menimpa membership lain. Lindungi Owner aktif terakhir dan Platform Admin aktif terakhir, termasuk saat akun dinonaktifkan.
- [x] Terapkan izin di server untuk list, detail, tambah, edit, hapus, sertifikat, aturan keamanan, log, overview, dan deployment. Pakai workspace dari host tersimpan untuk operasi berdasarkan ID. Jangan percaya pilihan workspace di browser.
- [x] Batasi riwayat deployment global, retry manual, log mentah, dan pesan error internal ke Platform Admin. Anggota mendapat status aman untuk host mereka. Save tetap memicu reconcile otomatis.

**Izin awal** memakai empat role aplikasi yang ada. Perubahan izin harus eksplisit dalam migrasi dan diuji pada akun lama.

| Kemampuan di workspace sendiri | Owner | Security administrator | Operator | Viewer |
|---|---|---|---|---|
| Lihat host dan status | Ya | Ya | Ya | Ya |
| Buat dan edit routing | Ya | Ya | Ya | — |
| Hapus host | Ya | Ya | — | — |
| SSL, IP rules, WAF, rate limit | Ya | Ya | — | — |
| Kelola anggota | Ya | — | — | — |

Platform Admin punya seluruh kemampuan di atas dan mengatur batas workspace. Pisahkan izin hapus dari `proxy_hosts.write`. Operator tidak boleh melemahkan kebijakan lewat edit host, termasuk mengganti domain atau backend host yang dilindungi. Untuk guru yang perlu menerbitkan SSL tanpa mengelola anggota, gunakan Security administrator.

**Lulus jika** Bima bisa menjadi Viewer di Sekolah dan Operator di Proyek. Panggilan API langsung dengan ID host di luar membership ditolak. Pencabutan akses berlaku pada request berikutnya, tanpa login ulang.

**Verifikasi lokal** memakai PostgreSQL 18 terpisah. Tes dua role lintas workspace, perubahan versi, pencabutan akses, kebijakan host, Owner terakhir, dan izin deployment ada di [workspace_integration_test.go](../../internal/store/workspace_integration_test.go). Jalankan `go test -count=1 ./internal/store ./internal/httpapi` dengan `PM_TEST_DATABASE_URL` mengarah ke database pengujian yang mengizinkan pembuatan schema sementara. UI diuji dengan API simulasi. Migrasi belum diterapkan ke homelab.

## Fase 2 — Batas jaringan dan domain

- [x] Platform Admin mengatur IP/CIDR, rentang port, domain yang diizinkan, serta izin SSL per workspace. Workspace baru di dashboard memakai Unrestricted secara default. Restricted memblokir publikasi bila salah satu daftar izin kosong. Kedua mode mengikuti Protected IPs dan role.
- [x] Terapkan aturan pada domain utama, seluruh alias, backend utama, tambahan dan cadangan, termasuk port implisit HTTP/HTTPS. Periksa juga saat enable, request SSL dan sebelum aktivasi. Pastikan pencocokan subdomain menghormati batas label DNS.
- [x] Mulai dengan IP literal untuk workspace terbatas. Blokir loopback, link-local, alamat pengelolaan gateway, router dan Proxmox. Inventarisasi hostname lama sebelum migrasi. Hindari izin berbasis hasil resolusi DNS satu kali.
- [x] Tampilkan dampak sebelum memperketat kebijakan. Tolak perubahan yang meninggalkan host aktif melanggar aturan sampai host diperbaiki atau dinonaktifkan. Cegah revisi antrean lama melewati aturan baru.
- [x] Audit perubahan kebijakan. Tolak konflik domain tanpa membocorkan pemilik workspace lain.

**Lulus jika** kebijakan contoh Sekolah mengizinkan `192.168.255.10:8080` dan `ujian.sekolah.example.com`. Port 22, IP di luar izin, alias lintas workspace dan backend cadangan terlarang ditolak sebelum tersimpan. Nilai contoh perlu disesuaikan dengan inventaris LAN.

## Fase 3 — Tampilan admin dan anggota

- [x] Pakai satu pemilih workspace untuk Overview, Proxy Hosts, dan Security. Nol membership menampilkan pesan akses kosong. Satu workspace langsung terbuka. Beberapa workspace menampilkan pemilih. Hanya admin mendapat All Workspaces.
- [x] Di All Workspaces, wajib pilih workspace tujuan saat membuat host. Pertahankan alur satu kali Save dengan SSL opsional. Sesuaikan pilihan dengan izin dan batas workspace.
- [x] Tampilkan Workspace, Created by, Last modified by, dan status. Tambahkan filter workspace dan pembuat pada daftar admin. Di HP, pindahkan metadata sekunder ke detail.
- [x] Rekam aktor saat mutasi. Untuk host lama gunakan event audit yang cocok dengan ID host. Tampilkan “Tidak diketahui” jika bukti tidak tersedia. Pisahkan aktivitas sistem otomatis dari tindakan user.
- [x] Pisahkan cache berdasarkan sesi dan workspace. Tutup editor lama saat pindah konteks. Bersihkan data saat logout atau akses dicabut.

**Lulus jika** admin bisa mencari host buatan Pak Budi di semua workspace. Pak Andi bisa mengedit sesuai role. Pembuat tidak berubah setelah diedit orang lain. Filter, jumlah host, detail dan cache tidak membocorkan workspace lain.

## Fase 4 — Reconcile dan pemulihan

- [x] Pertahankan transaksi perubahan host dan antrean revisi lengkap, advisory lock, pemeriksaan versi, validasi NGINX, dan retry gangguan sementara. Scope daftar UI tidak boleh memfilter konfigurasi gateway.
- [x] Bedakan status tersimpan, menunggu, aktif dan gagal. Catat workspace, host dan aktor pemicu revisi. Jangan menyimpulkan penyebab kegagalan hanya dari user terakhir yang menekan Save.
- [x] Saat validasi gagal, pertahankan revisi aktif terakhir. Sediakan jalur admin untuk memperbaiki atau menonaktifkan perubahan bermasalah lalu reconcile ulang seluruh konfigurasi. Verifikasi perubahan sah workspace lain ikut diterapkan.
- [x] Uji dua penyimpanan bersamaan di workspace berbeda, edit bersamaan pada host yang sama, domain bentrok, agent offline, SSL gagal, penghapusan gagal diterapkan, dan revisi lama yang tergantikan.

**Lulus jika** host aktif lain tetap melayani trafik saat calon revisi ditolak. Setelah koreksi, revisi terbaru memuat semua host yang seharusnya aktif. Tidak ada status aktif palsu atau detail error lintas workspace.

**Verifikasi lokal** memakai PostgreSQL sementara dan agent simulasi. Tes agent memeriksa pemulihan konfigurasi setelah validasi gagal. Trafik NGINX nyata belum diuji untuk fase ini.

**Batas desain** satu revisi global yang tidak valid masih bisa menunda perubahan baru workspace lain. Target awal adalah menjaga trafik aktif dan menyediakan pemulihan yang teruji. Isolasi deployment penuh memerlukan desain tambahan.

## Fase 5 — Migrasi dan uji homelab

- [ ] Catat domain, alias, target, sertifikat, membership, role dan revisi aktif saat ini. Simpan backup database dan image lama. Uji pemulihan di salinan sebelum migrasi.
- [ ] Migrasikan tanpa memindahkan host lama. Bandingkan hasil render konfigurasi sebelum dan sesudah. Jangan menerbitkan ulang sertifikat atau me-reload NGINX hanya karena nama UI berubah.
- [ ] Buat workspace percobaan dengan domain dan backend uji. Mulai dengan Viewer, lalu Operator dan Owner. Cek akses lintas workspace, pencabutan akses, audit dan pemulihan.
- [ ] Jika akses bocor atau rute lama berubah, hentikan akses pengguna baru, pertahankan konfigurasi aktif yang valid dan pulihkan versi kompatibel. Jangan mengembalikan database lama tanpa memperhitungkan perubahan sejak backup.

**Lulus jika** admin dan dua anggota berhasil menguji kolaborasi, akses terlarang ditolak, serta host lama tetap berfungsi. Setelah itu buka akses secara bertahap.

## Titik awal di repo

- [Skema dan role](../../db/migrations/000001_initial.sql) dan [pengelolaan akun](../../internal/store/access.go)
- [Daftar host dan overview](../../internal/store/proxy_hosts.go) serta [mutasi host](../../internal/store/proxy_host_mutations.go)
- [Deployment global](../../internal/store/deployments.go), [reconciler](../../internal/httpapi/reconciler.go), [arsitektur](../ARCHITECTURE.md)
- [Access](../../apps/web/src/pages/access.tsx) dan [Proxy Hosts](../../apps/web/src/pages/proxy-hosts.tsx)

**Ditunda** undangan email, role kustom, kuota, transfer host lintas workspace dan pembuatan personal workspace otomatis untuk setiap akun.
