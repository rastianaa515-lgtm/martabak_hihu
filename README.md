# Martabak Tahu Hihu (JavaScript + Supabase)

Website pemesanan **Martabak Tahu Hihu** berbasis HTML, CSS, dan JavaScript murni yang siap dihubungkan ke database **Supabase** (PostgreSQL + Auth + Realtime).

## Struktur File

- `index.html` — Halaman utama aplikasi (Katalog, Keranjang, Lacak Pesanan, Ulasan, Dashboard Admin)
- `styles.css` — Tampilan & responsive layout
- `app.js` — Logika antarmuka, keranjang, checkout, pelacakan, notifikasi, dan dashboard admin
- `db.js` — Layer database otomatis: memakai **Supabase** jika sudah dikonfigurasi, atau **Mode Lokal (`localStorage`)** jika belum
- `supabase-config.js` — Tempat mengisi `Project URL` dan `Anon Key` Supabase
- `supabase-schema.sql` — Script SQL untuk membuat tabel, RLS, fungsi RPC, dan Realtime di Supabase

## Menjalankan Secara Lokal (Tanpa XAMPP / PHP)

Cukup buka `index.html` dengan server lokal ringan (misalnya ekstensi **Live Server** di VS Code, atau jalankan salah satu perintah berikut di folder proyek):

```bash
npx serve .
```
atau
```bash
python -m http.server 8000
```

Selama `supabase-config.js` masih kosong, aplikasi berjalan dalam **Mode Lokal (Demo)** dengan PIN admin default **`1234`**.

## Menghubungkan ke Supabase

1. Buat proyek baru di [Supabase](https://supabase.com).
2. Buka menu **SQL Editor** di Dashboard Supabase, salin seluruh isi file `supabase-schema.sql`, lalu klik **Run**.
3. Buat akun admin di **Authentication → Users → Add User** (masukkan email dan kata sandi admin).
   - Disarankan menonaktifkan **Allow new users to sign up** di **Authentication → Providers → Email** agar hanya admin yang Anda tambahkan yang bisa login.
4. Buka **Project Settings → API**, lalu salin **Project URL** dan **anon public key** ke file `supabase-config.js`:

```js
window.HIHU_SUPABASE_CONFIG = {
  url: 'https://xxxxxxxxxxxx.supabase.co',
  anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
};
```

5. Muat ulang halaman — aplikasi otomatis terhubung ke Supabase dengan sinkronisasi Realtime!
