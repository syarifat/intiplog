# intiplog

Lihat log server Linux secara realtime lewat browser. Dibuat dengan Node.js tanpa dependency npm.

![Tampilan intiplog](docs/tampilan.jpg)

- Membaca log service systemd (journald) dan file log biasa
- Menampilkan 200 baris terakhir, lalu baris baru langsung muncul
- Filter teks, jeda, dan warna untuk error dan warning
- Tetap mengikuti file setelah log dirotasi
- Wajib login, dan hanya sumber yang didaftarkan di config yang bisa dibuka

## Syarat

- Linux dengan systemd (Debian, Ubuntu, dan sejenisnya)
- Node.js 18 atau lebih baru, terpasang untuk seluruh sistem (bukan lewat nvm)

Di Debian 12 ke atas atau Ubuntu 24.04 ke atas:

```bash
sudo apt install git nodejs
```

Untuk versi yang lebih lama, ikuti panduan di [nodejs.org](https://nodejs.org/en/download).

## Pasang

```bash
git clone https://github.com/syarifat/intiplog.git
cd intiplog
sudo ./install.sh
```

Username dan password akan muncul di akhir instalasi. Password juga tersimpan di `/etc/intiplog/config.json`.

## Buka di browser

Secara default intiplog hanya bisa dibuka dari server itu sendiri. Dari laptop, buat tunnel SSH:

```bash
ssh -L 7070:127.0.0.1:7070 user@ip-server
```

Lalu buka <http://127.0.0.1:7070>.

### Buka dari jaringan lokal

Ubah `host` di `/etc/intiplog/config.json` menjadi `"0.0.0.0"`, lalu restart service. Setelah itu buka `http://ip-server:7070`.

Tanpa HTTPS, password dan isi log lewat di jaringan tanpa enkripsi. Lakukan ini hanya di jaringan yang kamu percaya.

### Buka dari internet

Biarkan `host` tetap `127.0.0.1`, lalu pasang HTTPS di depannya. Contoh Caddy, dengan sertifikat otomatis:

```
log.domainkamu.com {
    reverse_proxy 127.0.0.1:7070
}
```

Contoh Nginx, di dalam blok `server` yang sudah memakai HTTPS:

```nginx
location / {
    proxy_pass http://127.0.0.1:7070;
    proxy_http_version 1.1;
}
```

intiplog tidak membatasi percobaan login. Pakai password acak yang panjang, atau lebih aman lagi, akses lewat VPN.

## Atur sumber log

Edit config:

```bash
sudo nano /etc/intiplog/config.json
```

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

Setiap sumber punya `name` dan salah satu dari:

| Isian | Keterangan |
|---|---|
| `unit` | Nama service systemd. `"*"` berarti semua log sistem, dan pola seperti `"ssh*"` juga bisa |
| `file` | Path lengkap ke file log |

Terapkan perubahan:

```bash
sudo systemctl restart intiplog
```

## Update

```bash
git pull
sudo ./install.sh
```

Config lama tidak diubah.

## Hapus

```bash
sudo ./install.sh uninstall
```

Config di `/etc/intiplog` sengaja tidak ikut dihapus.

## Kalau ada masalah

**Service tidak jalan.** Lihat pesannya:

```bash
sudo journalctl -u intiplog -n 20
```

**Muncul "Permission denied" saat membuka file.** Service berjalan sebagai user `intiplog`, yang bisa membaca file milik grup `adm`. Cek grup pemilik file dengan `ls -l`, lalu tambahkan user ke grup itu. Contoh untuk grup `www-data`:

```bash
sudo usermod -aG www-data intiplog
sudo systemctl restart intiplog
```

**File di `/tmp` tidak ditemukan.** Service memakai `/tmp` terpisah. Pindahkan log ke `/var/log`.

**Baris telat muncul setelah log dirotasi.** Perpindahan ke file baru bisa makan beberapa detik. Baris yang masuk selama itu tetap ditampilkan.

## Pengembangan

```bash
cp config.example.json config.json   # lalu isi password
node server.js
node --test test.js
```

Lisensi: [MIT](LICENSE)
