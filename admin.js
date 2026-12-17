/**
 * Logika halaman terpisah Admin Martabak Tahu Hihu (admin.html).
 */
(() => {
  const db = window.HihuDB;

  let products = [];
  let orders = [];
  let adminUnlocked = false;
  let adminLabel = '';
  let knownOrderIds = null;
  let toastTimer = null;

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));
  }

  function rupiah(n) {
    return new Intl.NumberFormat('id-ID', {
      style: 'currency',
      currency: 'IDR',
      maximumFractionDigits: 0,
    }).format(n || 0);
  }

  function toast(msg) {
    const el = document.querySelector('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
  }

  function fail(err) {
    toast(err?.message || 'Terjadi kesalahan. Coba lagi.');
  }

  function availableStock(p) {
    return Number.isInteger(p?.availableStock) ? p.availableStock : Number(p?.initialStock || 0);
  }

  // --- Browser Notifications ---
  const notifyBtn = document.querySelector('#notifyBtn');
  if ('Notification' in window && Notification.permission === 'granted') {
    notifyBtn.textContent = '🔔 Notifikasi aktif';
  }
  notifyBtn.onclick = async () => {
    if (!('Notification' in window)) return toast('Browser ini tidak mendukung notifikasi.');
    const permission = await Notification.requestPermission();
    notifyBtn.textContent = permission === 'granted' ? '🔔 Notifikasi aktif' : '🔔 Izinkan notifikasi';
    toast(permission === 'granted' ? 'Notifikasi browser aktif.' : 'Izin notifikasi belum diberikan.');
  };

  function sendNotification(title, message, orderId = '') {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const n = new Notification(title, {
      body: message,
      icon: './martabak-hihu-etalase.jpeg',
      tag: `hihu-admin-${orderId || Date.now()}`,
    });
    n.onclick = () => window.focus();
  }

  // --- Modal Helpers ---
  function closeModal() {
    document.querySelector('#modalRoot').innerHTML = '';
  }

  function openModal(html) {
    const root = document.querySelector('#modalRoot');
    root.innerHTML = `<div class="modal-back" id="modalBackdrop"><div class="modal">${html}</div></div>`;
    document.querySelector('#modalBackdrop').onclick = (e) => {
      if (e.target.id === 'modalBackdrop') closeModal();
    };
  }

  // --- Connection Status Banner ---
  function updateDbBanner(errorMsg = '') {
    const banner = document.querySelector('#dbStatusBanner');
    if (errorMsg) {
      banner.className = 'admin-banner';
      banner.textContent = errorMsg;
      return;
    }
    if (db.mode === 'supabase') {
      banner.className = 'admin-banner connected';
      banner.textContent =
        'Terhubung ke database Supabase (Realtime aktif). Produk, stok, pesanan, dan ulasan tersinkron otomatis.';
    } else if (db.hasConfigButNoSdk) {
      banner.className = 'admin-banner';
      banner.textContent =
        'Konfigurasi Supabase ditemukan, tetapi SDK Supabase gagal dimuat (cek koneksi internet). Berjalan dalam Mode Lokal.';
    } else {
      banner.className = 'admin-banner';
      banner.textContent =
        'Mode Lokal (Demo · localStorage). Isi URL & Anon Key di supabase-config.js untuk menghubungkan ke Supabase. PIN admin demo: 1234.';
    }
  }

  // --- Admin Login / Logout ---
  function openLoginModal() {
    if (db.mode === 'supabase') {
      openModal(`
        <h3>Masuk Admin (Supabase)</h3>
        <form id="loginForm" class="form-grid">
          <div class="field">
            <label for="loginEmail">Email admin</label>
            <input id="loginEmail" type="email" required autocomplete="username" placeholder="admin@contoh.com">
          </div>
          <div class="field">
            <label for="loginPassword">Kata sandi</label>
            <input id="loginPassword" type="password" required autocomplete="current-password" placeholder="Kata sandi admin">
          </div>
          <div class="modal-actions">
            <button type="button" class="small-btn" id="cancelLogin">Batal</button>
            <button type="submit" class="btn">Masuk</button>
          </div>
        </form>
      `);
    } else {
      openModal(`
        <h3>Masuk Admin (Mode Lokal)</h3>
        <p class="muted" style="margin-top:0;font-size:13px">PIN default demo: <b>1234</b></p>
        <form id="loginForm" class="form-grid">
          <div class="field">
            <label for="loginPin">PIN Admin</label>
            <input id="loginPin" type="password" required placeholder="1234" autocomplete="current-password">
          </div>
          <div class="modal-actions">
            <button type="button" class="small-btn" id="cancelLogin">Batal</button>
            <button type="submit" class="btn">Masuk</button>
          </div>
        </form>
      `);
    }

    document.querySelector('#cancelLogin').onclick = closeModal;
    document.querySelector('#loginForm').onsubmit = async (e) => {
      e.preventDefault();
      try {
        if (db.mode === 'supabase') {
          await db.loginAdmin({
            email: document.querySelector('#loginEmail').value,
            password: document.querySelector('#loginPassword').value,
          });
        } else {
          await db.loginAdmin({ pin: document.querySelector('#loginPin').value });
        }
        closeModal();
        await pullAll();
        toast('Berhasil masuk sebagai admin.');
      } catch (err) {
        fail(err);
      }
    };
  }

  document.querySelector('#adminLogin').onclick = async () => {
    if (adminUnlocked) {
      try {
        await db.logoutAdmin();
        adminUnlocked = false;
        adminLabel = '';
        orders = [];
        knownOrderIds = null;
        document.querySelector('#trackResult').innerHTML = '';
        renderAdmin();
        toast('Berhasil keluar dari admin.');
      } catch (err) {
        fail(err);
      }
      return;
    }
    openLoginModal();
  };

  // --- CSV Recap Export ---
  function exportRecap() {
    if (!adminUnlocked) return toast('Masuk admin untuk mengunduh rekap.');
    const quote = (v) => '"' + String(v ?? '').replaceAll('"', '""') + '"';
    const sep = ';';
    const rows = [
      ['REKAP PESANAN MARTABAK TAHU HIHU'],
      ['Jumlah pesanan', orders.length],
      ['Total pendapatan (Rp)', orders.reduce((s, o) => s + Number(o.total || 0), 0)],
      [],
      ['No. Pesanan', 'Tanggal', 'Nama', 'WhatsApp', 'Alamat', 'Rincian Pesanan', 'Total (Rp)', 'Pembayaran', 'Status'],
    ];
    for (const o of orders) {
      rows.push([
        o.id,
        new Date(o.createdAt).toLocaleString('id-ID'),
        o.name,
        o.phone,
        o.address,
        (o.items || []).map((i) => `${i.name} x ${i.qty}`).join(', '),
        o.total,
        db.paymentLabel(o.paymentMethod),
        o.status,
      ]);
    }
    const csv = '\uFEFF' + rows.map((row) => row.map(quote).join(sep)).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `rekapan-martabak-hihu-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Rekap pesanan berhasil diunduh.');
  }

  document.querySelector('#downloadRecap').onclick = exportRecap;

  // --- Lacak Pesanan (Khusus Admin) ---
  function showTrackedOrder(o) {
    const labels = ['diterima', 'diproses', 'diantarkan', 'selesai'];
    const current = labels.indexOf(o.status);
    document.querySelector('#trackResult').innerHTML = `
      <div class="panel" style="background:var(--cream)">
        <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap">
          <div>
            <span class="badge">${esc(o.id)}</span>
            <h3 style="margin:10px 0 4px">${esc(o.name || 'Pelanggan')}</h3>
            <div class="muted">${new Date(o.createdAt).toLocaleString('id-ID')}</div>
            ${o.phone ? `<div class="muted">${esc(o.phone)}</div>` : ''}
          </div>
          <b>${rupiah(o.total)}</b>
        </div>
        <div class="status-line">
          ${labels
            .map(
              (s, i) => `
              <div class="step ${i <= current ? 'done' : ''}">
                <span class="dot">${i < current ? '✓' : i + 1}</span>
                ${s[0].toUpperCase() + s.slice(1)}
              </div>
            `
            )
            .join('')}
        </div>
        <div>
          ${(o.items || [])
            .map((i) => `<div class="cart-row"><span>${esc(i.name)} × ${i.qty}</span><b>${rupiah(i.price * i.qty)}</b></div>`)
            .join('')}
        </div>
        ${o.address ? `<p class="muted" style="margin-bottom:0">Alamat: ${esc(o.address)}</p>` : ''}
        ${o.paymentMethod ? `<p class="muted" style="margin-bottom:0">Pembayaran: ${esc(db.paymentLabel(o.paymentMethod))}</p>` : ''}
      </div>
    `;
  }

  document.querySelector('#trackForm').onsubmit = async (e) => {
    e.preventDefault();
    if (!adminUnlocked) return toast('Silakan masuk sebagai admin terlebih dahulu.');
    const id = document.querySelector('#trackId').value.trim().toUpperCase();
    document.querySelector('#trackResult').innerHTML = '';
    const found = orders.find((o) => o.id.toUpperCase() === id);
    if (found) {
      showTrackedOrder(found);
      return;
    }
    try {
      const order = await db.trackOrder(id);
      showTrackedOrder(order);
    } catch (err) {
      fail(err);
    }
  };

  function refreshTrackedOrder() {
    const id = document.querySelector('#trackId')?.value?.trim().toUpperCase();
    if (!id || !document.querySelector('#trackResult').innerHTML) return;
    const found = orders.find((o) => o.id.toUpperCase() === id);
    if (found) showTrackedOrder(found);
  }

  // --- Admin Dashboard Rendering ---
  function renderAdmin() {
    document.querySelector('#adminContent').classList.toggle('hidden', !adminUnlocked);
    document.querySelector('#adminLogin').textContent = adminUnlocked
      ? `Keluar admin${adminLabel ? ` (${adminLabel})` : ''}`
      : 'Masuk admin';
    if (!adminUnlocked) return;

    const gross = orders.reduce((s, o) => s + Number(o.total || 0), 0);
    const today = new Date().toDateString();
    const todayCount = orders.filter((o) => new Date(o.createdAt).toDateString() === today).length;
    const pending = orders.filter((o) => o.status !== 'selesai').length;

    document.querySelector('#stats').innerHTML = `
      <div class="stat"><div class="stat-label">Total pendapatan</div><div class="stat-value">${rupiah(gross)}</div></div>
      <div class="stat"><div class="stat-label">Total pesanan</div><div class="stat-value">${orders.length}</div></div>
      <div class="stat"><div class="stat-label">Pesanan aktif · hari ini</div><div class="stat-value">${pending} · ${todayCount}</div></div>
    `;

    const body = document.querySelector('#ordersBody');
    body.innerHTML = orders
      .map(
        (o) => `
        <tr>
          <td><b>${esc(o.id)}</b></td>
          <td>${esc(o.name)}<br><span class="muted">${esc(o.phone)}<br>${esc(o.address)}</span></td>
          <td>${(o.items || []).map((i) => `${esc(i.name)} × ${i.qty}`).join('<br>')}</td>
          <td><b>${rupiah(o.total)}</b><br><span class="badge">${esc(db.paymentLabel(o.paymentMethod))}</span></td>
          <td>${new Date(o.createdAt).toLocaleString('id-ID')}</td>
          <td>
            <select data-status="${esc(o.id)}">
              <option value="diterima" ${o.status === 'diterima' ? 'selected' : ''}>Diterima</option>
              <option value="diproses" ${o.status === 'diproses' ? 'selected' : ''}>Diproses</option>
              <option value="diantarkan" ${o.status === 'diantarkan' ? 'selected' : ''}>Diantarkan</option>
              <option value="selesai" ${o.status === 'selesai' ? 'selected' : ''}>Selesai</option>
            </select>
          </td>
          <td>
            <div class="actions">
              <button type="button" class="small-btn" data-edit="${esc(o.id)}">Edit</button>
              <button type="button" class="small-btn danger" data-delete="${esc(o.id)}">Hapus</button>
            </div>
          </td>
        </tr>
      `
      )
      .join('');

    document.querySelector('#noOrders').classList.toggle('hidden', orders.length > 0);

    body.querySelectorAll('[data-status]').forEach((s) => {
      s.onchange = async () => {
        try {
          await db.updateOrderStatus(s.dataset.status, s.value);
          await pullAll();
          toast('Status pesanan diperbarui.');
        } catch (err) {
          fail(err);
          await pullAll();
        }
      };
    });

    body.querySelectorAll('[data-delete]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm(`Hapus pesanan ${b.dataset.delete}? Stok akan kembali tersedia.`)) return;
        try {
          await db.deleteOrder(b.dataset.delete);
          await pullAll();
          toast('Pesanan dihapus dan stok dipulihkan.');
        } catch (err) {
          fail(err);
        }
      };
    });

    body.querySelectorAll('[data-edit]').forEach((b) => {
      b.onclick = () => openEditOrderModal(b.dataset.edit);
    });

    renderProductsAdmin();
    refreshTrackedOrder();
  }

  function openEditOrderModal(id) {
    const o = orders.find((x) => x.id === id);
    if (!o) return;
    const rows = (o.items || [])
      .map((i) => {
        const p = products.find((x) => x.id === i.productId);
        const max = p ? availableStock(p) + i.qty : i.qty;
        return `
          <div class="field">
            <label>${esc(i.name)} (stok tersedia untuk pesanan ini: ${max})</label>
            <input type="number" min="0" max="${max}" value="${i.qty}" data-qty="${esc(i.productId)}">
          </div>
        `;
      })
      .join('');

    openModal(`
      <h3>Edit pesanan ${esc(o.id)}</h3>
      <form id="editOrderForm" class="form-grid">
        <div class="field"><label for="editName">Nama</label><input id="editName" required value="${esc(o.name)}"></div>
        <div class="field"><label for="editPhone">Nomor WhatsApp</label><input id="editPhone" required value="${esc(o.phone)}"></div>
        <div class="field"><label for="editAddress">Alamat</label><textarea id="editAddress" required>${esc(o.address)}</textarea></div>
        ${rows}
        <div class="modal-actions">
          <button type="button" class="small-btn" id="cancelEdit">Batal</button>
          <button type="submit" class="btn">Simpan</button>
        </div>
      </form>
    `);

    document.querySelector('#cancelEdit').onclick = closeModal;
    document.querySelector('#editOrderForm').onsubmit = async (e) => {
      e.preventDefault();
      const items = [...document.querySelectorAll('[data-qty]')]
        .map((inp) => ({ productId: inp.dataset.qty, qty: Number(inp.value) }))
        .filter((i) => i.qty > 0);
      if (!items.length) {
        if (!confirm('Semua item dihapus. Hapus seluruh pesanan?')) return;
        try {
          await db.deleteOrder(o.id);
          closeModal();
          await pullAll();
          toast('Pesanan dihapus.');
        } catch (err) {
          fail(err);
        }
        return;
      }
      try {
        await db.editOrder({
          id: o.id,
          name: document.querySelector('#editName').value.trim(),
          phone: document.querySelector('#editPhone').value.trim(),
          address: document.querySelector('#editAddress').value.trim(),
          items,
        });
        closeModal();
        await pullAll();
        toast('Pesanan diperbarui.');
      } catch (err) {
        fail(err);
      }
    };
  }

  document.querySelector('#addProduct').onclick = () => {
    openModal(`
      <h3>Tambah menu baru</h3>
      <form id="addProductForm" class="form-grid">
        <div class="field"><label for="newProdName">Nama menu</label><input id="newProdName" required maxlength="120" placeholder="Contoh: Martabak Tahu Keju"></div>
        <div class="field"><label for="newProdDesc">Deskripsi</label><input id="newProdDesc" maxlength="200" value="Menu baru Martabak Tahu Hihu."></div>
        <div class="field"><label for="newProdPrice">Harga per porsi (Rp)</label><input id="newProdPrice" type="number" min="1" required value="5000"></div>
        <div class="field">
          <label for="newProdStyle">Gaya foto</label>
          <select id="newProdStyle">
            <option value="original">Original</option>
            <option value="mercon">Mercon (Pedas)</option>
          </select>
        </div>
        <div class="modal-actions">
          <button type="button" class="small-btn" id="cancelAddProd">Batal</button>
          <button type="submit" class="btn">Simpan menu</button>
        </div>
      </form>
    `);

    document.querySelector('#cancelAddProd').onclick = closeModal;
    document.querySelector('#addProductForm').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await db.addProduct({
          name: document.querySelector('#newProdName').value.trim(),
          description: document.querySelector('#newProdDesc').value.trim(),
          price: Number(document.querySelector('#newProdPrice').value),
          style: document.querySelector('#newProdStyle').value,
        });
        closeModal();
        await pullAll();
        toast('Menu ditambahkan dengan stok awal 10 porsi.');
      } catch (err) {
        fail(err);
      }
    };
  };

  function renderProductsAdmin() {
    const el = document.querySelector('#productsAdmin');
    el.innerHTML =
      products
        .map(
          (p) => `
          <div class="product-admin-row">
            <div>
              <b>${esc(p.name)}</b>
              <div class="stock-note">Tersedia ${availableStock(p)} / ${p.initialStock} porsi</div>
            </div>
            <label class="stock-note">Harga<br><input type="number" min="1" value="${p.price}" data-price="${esc(p.id)}"></label>
            <label class="stock-note">Stok awal<br><input type="number" min="0" value="${p.initialStock}" data-stock="${esc(p.id)}"></label>
            <button type="button" class="small-btn danger delete-product" data-product-delete="${esc(p.id)}">Hapus</button>
          </div>
        `
        )
        .join('') || '<div class="empty">Belum ada menu.</div>';

    el.querySelectorAll('[data-price]').forEach((inp) => {
      inp.onchange = async () => {
        const n = Number(inp.value);
        if (!Number.isInteger(n) || n < 1) {
          toast('Harga tidak valid.');
          return pullAll();
        }
        try {
          await db.updateProduct({ id: inp.dataset.price, price: n });
          await pullAll();
          toast('Harga diperbarui.');
        } catch (err) {
          fail(err);
          await pullAll();
        }
      };
    });

    el.querySelectorAll('[data-stock]').forEach((inp) => {
      inp.onchange = async () => {
        const n = Number(inp.value);
        if (!Number.isInteger(n) || n < 0) {
          toast('Stok awal tidak valid.');
          return pullAll();
        }
        try {
          await db.updateProduct({ id: inp.dataset.stock, initialStock: n });
          await pullAll();
          toast('Stok awal diperbarui.');
        } catch (err) {
          fail(err);
          await pullAll();
        }
      };
    });

    el.querySelectorAll('[data-product-delete]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm('Hapus menu ini?')) return;
        try {
          await db.deleteProduct(b.dataset.productDelete);
          await pullAll();
          toast('Menu dihapus.');
        } catch (err) {
          fail(err);
        }
      };
    });
  }

  // --- Data Sync ---
  async function pullAll() {
    try {
      products = await db.getProducts();
      const session = await db.getSession();
      adminUnlocked = session.isAdmin;
      adminLabel = session.userLabel || '';

      if (adminUnlocked) {
        const nextOrders = await db.getOrders();
        const nextIds = new Set(nextOrders.map((o) => o.id));
        if (knownOrderIds) {
          for (const o of nextOrders) {
            if (!knownOrderIds.has(o.id)) {
              sendNotification('Pesanan baru masuk', `${o.name} membuat pesanan ${o.id}.`, o.id);
            }
          }
        }
        knownOrderIds = nextIds;
        orders = nextOrders;
      } else {
        orders = [];
        knownOrderIds = null;
      }

      updateDbBanner();
      renderAdmin();
    } catch (err) {
      updateDbBanner(`Gagal terhubung ke database: ${err?.message || 'Periksa konfigurasi Supabase.'}`);
    }
  }

  let realtimeDebounce = null;
  db.subscribeChanges(() => {
    clearTimeout(realtimeDebounce);
    realtimeDebounce = setTimeout(() => {
      const active = document.activeElement;
      const editing = active && active.matches('input,textarea,select,[contenteditable="true"]');
      if (!editing && !document.querySelector('#modalRoot').innerHTML) {
        pullAll();
      }
    }, 300);
  });

  setInterval(() => {
    const active = document.activeElement;
    const editing = active && active.matches('input,textarea,select,[contenteditable="true"]');
    if (!editing && !document.querySelector('#modalRoot').innerHTML) {
      pullAll();
    }
  }, 10000);

  pullAll();
})();
