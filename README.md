<div align="center">

<img src="public/logo.svg" alt="Logo intiplog: maskot ungu mengintip dari balik kertas log" width="128">

# intiplog

**Intip log server Linux secara realtime, dari browser atau terminal.**

![Node.js 18+](https://img.shields.io/badge/Node.js-18%2B-5a35c9)
![Tanpa dependency npm](https://img.shields.io/badge/dependency_npm-0-5a35c9)
[![Test](https://github.com/syarifat/intiplog/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/syarifat/intiplog/actions/workflows/test.yml)
[![Versi terbaru](https://img.shields.io/github/v/release/syarifat/intiplog?label=versi&color=5a35c9)](https://github.com/syarifat/intiplog/releases)
[![Lisensi MIT](https://img.shields.io/badge/lisensi-MIT-5a35c9)](LICENSE)

[Pasang](#pasang) · [Pasang lewat AI](#pasang-lewat-ai) · [Buka di browser](#buka-di-browser) · [Pakai di terminal](#pakai-di-terminal) · [Atur sumber log](#atur-sumber-log) · [Cari log lama](#cari-log-lama) · [Notifikasi Telegram](#notifikasi-telegram) · [Shortcut](#shortcut-keyboard) · [Keamanan](#keamanan) · [Kalau ada masalah](#kalau-ada-masalah)

<img src="docs/tampilan.jpg" alt="Tampilan intiplog: daftar sumber log di kiri, isi log di tengah, detail baris error di kanan">

</div>

## Kenapa intiplog?

Untuk melihat log, biasanya kamu harus masuk lewat SSH, mengingat nama service atau letak filenya, lalu menjalankan `journalctl -f` atau `tail -f`. Dengan intiplog, kamu cukup buka browser dan pilih log yang mau dilihat.

## Fitur

<img src="docs/hp.jpg" alt="Tampilan intiplog di HP" width="220" align="right">

- **Realtime.** 200 baris terakhir tampil dulu, lalu baris baru langsung menyusul.
- **Web dan terminal.** Buka lewat browser, atau ketik `intiplog` di server.
- **Dua jenis sumber.** Bisa membaca log service systemd (journald) dan file log biasa.
- **Bergaya debugger.** Ada nomor baris, penanda error dan warning, serta panel detail untuk baris yang dipilih.
- **Mudah dicari.** Filter teks dan level, dan warna untuk method, kode HTTP, IP, dan durasi.
- **Cepat dari keyboard.** Semua aksi utama punya [shortcut](#shortcut-keyboard).
- **Cari log lama.** Termasuk isi file yang sudah dirotasi dan dikompres.
- **Bisa diunduh.** Simpan baris yang tampil sebagai file `.txt`.
- **Notifikasi Telegram.** Dapat pesan saat ada error, dirangkum supaya tidak membanjiri HP.
- **Tahan rotasi log.** Tetap mengikuti file setelah logrotate bekerja.
- **Terkunci.** Wajib login, tebakan password dibatasi, dan hanya log yang kamu daftarkan yang bisa dibuka.
- **Ringan.** Hanya butuh Node.js, tanpa database dan tanpa `npm install`.
- **Bisa di HP.** Tampilannya menyesuaikan layar kecil.

<br clear="right">

## Pasang

**1. Siapkan server.** Kamu butuh Linux dengan systemd dan Node.js 18 atau lebih baru. Di Debian 12 ke atas atau Ubuntu 24.04 ke atas:

```bash
sudo apt install git nodejs
```

Untuk versi yang lebih lama, ikuti panduan di [nodejs.org](https://nodejs.org/en/download). Node.js harus terpasang untuk seluruh sistem, bukan lewat nvm.

**2. Pasang intiplog.**

```bash
git clone https://github.com/syarifat/intiplog.git
cd intiplog
sudo ./install.sh
```

**3. Catat username dan password** yang muncul di akhir instalasi:

```
intiplog jalan di http://127.0.0.1:7070
Username : admin
Password : (password acak)
Dari terminal: sudo intiplog
```

Kalau lupa, lihat lagi di `/etc/intiplog/config.json`, atau ganti dengan `sudo intiplog password`.

**4. Cek hasilnya.** Perintah ini memeriksa service, web, sumber log, dan Telegram:

```bash
sudo intiplog status
```

## Pasang lewat AI

Kalau kamu memakai AI coding agent yang punya akses ke server, tempel ini:

```
Pasang intiplog di server ini. Ikuti panduan di
https://raw.githubusercontent.com/syarifat/intiplog/main/AGENTS.md
```

[Panduannya](AGENTS.md) berisi langkah pemasangan dan pengecekan. Di dalamnya juga ada aturan supaya AI tidak menampilkan password di chat, dan tidak membuka akses ke jaringan tanpa kamu minta.

## Buka di browser

Supaya aman, intiplog awalnya hanya bisa dibuka dari server itu sendiri. Pilih cara yang cocok:

| Cara | Cocok untuk |
|---|---|
| [Tunnel SSH](#tunnel-ssh) | Dipakai sendiri, tanpa mengubah config |
| [Jaringan lokal](#jaringan-lokal) | Server di rumah atau kantor |
| [Domain dengan HTTPS](#domain-dengan-https) | Diakses dari internet |

### Tunnel SSH

Jalankan di laptop, lalu buka <http://127.0.0.1:7070>:

```bash
ssh -L 7070:127.0.0.1:7070 user@ip-server
```

### Jaringan lokal

```bash
sudo intiplog lan on
```

Alamat yang bisa dibuka akan ditampilkan. Untuk menutupnya lagi, jalankan `sudo intiplog lan off`. Kalau server memakai firewall, port 7070 perlu dibuka juga.

> [!WARNING]
> Tanpa HTTPS, password dan isi log lewat di jaringan tanpa enkripsi. Lakukan ini hanya di jaringan yang kamu percaya.

### Domain dengan HTTPS

Biarkan `host` tetap `"127.0.0.1"`, lalu pasang Caddy atau Nginx di depannya.

<details>
<summary>Contoh Caddy (sertifikat otomatis)</summary>

```
log.domainkamu.com {
    reverse_proxy 127.0.0.1:7070
}
```

</details>

<details>
<summary>Contoh Nginx</summary>

Taruh di dalam blok `server` yang sudah memakai HTTPS:

```nginx
location / {
    proxy_pass http://127.0.0.1:7070;
    proxy_http_version 1.1;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

Jangan hilangkan baris `X-Forwarded-For`. Tanpa itu semua pengunjung terlihat berasal dari satu alamat, jadi satu orang yang salah login berkali-kali bisa membuat semua orang ikut ditahan.

</details>

## Pakai di terminal

Perintah `intiplog` ikut terpasang dan memakai sumber log yang sama dengan versi web:

```bash
sudo intiplog
```

Pilih sumber dengan menekan nomornya, atau langsung buka dengan nomor atau nama:

```bash
sudo intiplog 2
sudo intiplog "Nginx error"
```

Saat log terbuka, tekan <kbd>1</kbd> sampai <kbd>9</kbd> untuk pindah sumber, <kbd>/</kbd> untuk filter, <kbd>E</kbd> untuk memilih level, <kbd>P</kbd> untuk jeda, <kbd>C</kbd> untuk membersihkan layar, dan <kbd>Q</kbd> untuk keluar. Untuk menghapus filter, tekan <kbd>/</kbd> lalu <kbd>Enter</kbd>.

Hasilnya juga bisa disambung ke perintah lain:

```bash
sudo intiplog "Nginx error" | grep timeout
```

Tambahkan `--error` untuk menampilkan error saja, atau `--warning` untuk error dan warning:

```bash
sudo intiplog 1 --error
```

<details>
<summary>Pakai tanpa sudo</summary>

Tambahkan user kamu ke grup berikut, lalu logout dan login lagi:

```bash
sudo usermod -aG intiplog,systemd-journal,adm $USER
```

User itu jadi bisa membaca semua log sistem, dan juga config yang berisi password web dan token bot Telegram.

</details>

## Atur sumber log

Tambah file log atau service systemd:

```bash
sudo intiplog add "Nginx error" /var/log/nginx/error.log
sudo intiplog add Nginx nginx
```

Hapus dari daftar. Log aslinya tidak disentuh:

```bash
sudo intiplog remove Nginx
```

Setelah itu muat ulang halaman web.

### Edit config langsung

Untuk mengganti port, username, atau urutan sumber, buka config:

```bash
sudo nano /etc/intiplog/config.json
```

Contoh isinya:

```json
{
  "host": "127.0.0.1",
  "port": 7070,
  "username": "admin",
  "password": "minimal-12-karakter",
  "sources": [
    { "name": "Seluruh sistem", "unit": "*" },
    { "name": "Nginx", "unit": "nginx" },
    { "name": "Nginx error", "file": "/var/log/nginx/error.log" }
  ]
}
```

Setiap sumber butuh `name`, ditambah salah satu dari:

| Isian | Untuk | Contoh |
|---|---|---|
| `unit` | Service systemd | `"nginx"`, `"ssh*"`, atau `"*"` untuk semua log sistem |
| `file` | File log, dengan path lengkap | `"/var/log/nginx/error.log"` |

Terapkan perubahan:

```bash
sudo systemctl restart intiplog
```

## Cari log lama

Di web, tekan <kbd>S</kbd> atau buka tab **Cari log lama**. Isi kata yang dicari, lalu tekan <kbd>Enter</kbd>.

Di terminal:

```bash
sudo intiplog search "Nginx error" timeout
sudo intiplog search SSH "Failed password" 7d
```

| Sumber | Yang dicari |
|---|---|
| Log systemd | Rentang waktu pilihan: `1h`, `24h`, `7d`, atau `all`. Awalnya `24h` |
| File log | Seluruh isi file, ditambah hasil rotasinya: `app.log.1`, `app.log.2.gz`, `app.log-20260101.gz`, dan sejenisnya |

Huruf besar dan kecil dianggap sama. Yang tampil paling banyak 1000 hasil terbaru, dan pencarian berhenti setelah 20 detik.

## Notifikasi Telegram

**1. Buat bot** lewat [@BotFather](https://t.me/BotFather) di Telegram, lalu salin tokennya.

**2. Sambungkan bot.** Perintah ini akan memandu kamu, lalu mengirim pesan percobaan:

```bash
sudo intiplog telegram
```

**3. Pilih sumber yang mau dipantau.** Semua sumber awalnya tidak dipantau:

```bash
sudo intiplog notify "Nginx error" on
```

Ganti `on` dengan `off` untuk mematikannya.

Cara kerjanya:

- Error pertama dikirim dalam beberapa detik. Setelah itu, error dari sumber yang sama dirangkum paling sering setiap 5 menit.
- Error yang hanya berbeda angka digabung, lengkap dengan jumlahnya.
- Warning tidak dikirim.
- Error yang muncul saat service intiplog mati atau sedang di-restart tidak dikirim.

> [!NOTE]
> Potongan baris error dikirim ke server Telegram. Jangan nyalakan untuk log yang berisi data rahasia.

## Shortcut keyboard

Berlaku di versi web. Tombol versi terminal ada di [Pakai di terminal](#pakai-di-terminal).

| Tombol | Fungsi |
|---|---|
| <kbd>1</kbd> sampai <kbd>9</kbd> | Pindah sumber log |
| <kbd>/</kbd> | Filter baris |
| <kbd>E</kbd> | Semua level, error dan warning, atau error saja |
| <kbd>S</kbd> | Cari log lama |
| <kbd>D</kbd> | Unduh baris yang tampil |
| <kbd>P</kbd> | Jeda atau lanjutkan |
| <kbd>C</kbd> | Bersihkan layar (file log tidak dihapus) |
| <kbd>↑</kbd> <kbd>↓</kbd> | Pilih baris dan lihat detailnya |
| <kbd>Esc</kbd> | Tutup detail, atau keluar dari kolom filter |

## Keamanan

Log bisa berisi alamat IP, token, atau data pengguna. Karena itu:

- Service berjalan sebagai user `intiplog` dengan izin terbatas, bukan root.
- Alamat yang 10 kali salah login ditahan selama 5 menit.
- Browser hanya bisa meminta log yang terdaftar di config.
- Config hanya bisa dibaca oleh root dan service intiplog. Password dan token bot Telegram di dalamnya tersimpan sebagai teks biasa.

> [!IMPORTANT]
> Kalau dibuka ke internet, tetap pakai HTTPS dan password acak yang panjang. Lebih aman lagi lewat VPN.

## Update dan hapus

Cek versi yang terpasang dengan `intiplog --version`, lalu bandingkan dengan [daftar rilis](https://github.com/syarifat/intiplog/releases). Update dari folder `intiplog`. Config lama tidak diubah:

```bash
git pull
sudo ./install.sh
```

Hapus. Config di `/etc/intiplog` sengaja disisakan:

```bash
sudo ./install.sh uninstall
```

## Kalau ada masalah

Mulai dari `sudo intiplog status`, yang menunjukkan bagian mana yang bermasalah.

<details>
<summary><b>Service tidak jalan</b></summary>

Lihat pesan error-nya:

```bash
sudo journalctl -u intiplog -n 20
```

</details>

<details>
<summary><b>"Permission denied" atau "tidak punya izin membaca"</b></summary>

User `intiplog` bisa membaca file milik grup `adm`. Untuk file lain, cek grup pemiliknya dengan `ls -l`, lalu tambahkan user ke grup itu. Contoh untuk grup `www-data`:

```bash
sudo usermod -aG www-data intiplog
sudo systemctl restart intiplog
```

Kalau grupnya `root`, jangan masukkan `intiplog` ke grup itu. Ubah grup filenya saja:

```bash
sudo chgrp adm /var/log/contoh.log
sudo chmod 640 /var/log/contoh.log
```

</details>

<details>
<summary><b>Muncul "Terlalu banyak percobaan login yang salah"</b></summary>

Tunggu 5 menit, atau langsung buka lagi dengan me-restart service:

```bash
sudo systemctl restart intiplog
```

</details>

<details>
<summary><b>Notifikasi Telegram tidak masuk</b></summary>

Cek apakah ada pesan "Notifikasi gagal dikirim":

```bash
sudo journalctl -u intiplog -n 50
```

Kalau memakai grup, pastikan bot masih menjadi anggotanya. Untuk mengganti bot atau grup, jalankan lagi `sudo intiplog telegram`.

</details>

<details>
<summary><b>File di <code>/tmp</code> tidak ditemukan</b></summary>

Service memakai `/tmp` terpisah. Pindahkan log ke `/var/log`.

</details>

<details>
<summary><b>Baris telat muncul setelah log dirotasi</b></summary>

Perpindahan ke file baru bisa makan beberapa detik. Baris yang masuk selama itu tetap ditampilkan.

</details>

## Cara kerja

```
journalctl -f / tail -F  →  server.js  →  Server-Sent Events  →  browser
                         →  cli.js     →  terminal
```

Untuk menjalankannya di komputer sendiri, isi dulu `password` di `config.json`:

```bash
cp config.example.json config.json
node server.js
```

Versi terminalnya:

```bash
INTIPLOG_CONFIG=config.json node cli.js
```

Jalankan test:

```bash
node --test test.js
```

## Lisensi

[MIT](LICENSE)
