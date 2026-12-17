/**
 * Logika halaman pelanggan Martabak Tahu Hihu (Katalog, Checkout Popup & Ulasan).
 */
(() => {
  const db = window.HihuDB;

  const PRODUCT_PHOTOS = {
    original: { src: './martabak-tahu-original.jpeg', cls: 'original-photo', alt: 'Martabak Tahu Original disajikan dengan saus' },
    mercon: { src: './martabak-tahu-mercon.jpeg', cls: 'mercon-photo', alt: 'Martabak Tahu Mercon pedas disajikan dengan saus' },
  };

  let products = [];
  let cart = {};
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

  function productPhotoFor(p) {
    const isMercon =
      p.style === 'mercon' ||
      String(p.id || '').toLowerCase().includes('mercon') ||
      String(p.name || '').toLowerCase().includes('mercon');
    return isMercon ? PRODUCT_PHOTOS.mercon : PRODUCT_PHOTOS.original;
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

  // --- Navigation ---
  document.querySelector('#navShop').onclick = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  document.querySelector('#scrollToMenu').onclick = () => {
    document.querySelector('#menu').scrollIntoView({ behavior: 'smooth' });
  };

  // --- Generic Modal (Order Confirmation) ---
  function closeModal() {
    document.querySelector('#modalRoot').innerHTML = '';
  }

  function paymentInstruction(method) {
    if (!method || method === 'cod') {
      return '<p class="muted" style="font-size:13px">Siapkan uang tunai saat pesanan tiba.</p>';
    }
    const key = method.split(':')[1];
    const info = (window.HIHU_PAYMENT_INFO || {})[key];
    const detail = info
      ? `Transfer ke <b>${esc(info.number)}</b>${info.name ? ` a.n. <b>${esc(info.name)}</b>` : ''} sebesar <b>total di atas</b>.`
      : 'Hubungi penjual via WhatsApp untuk mendapatkan nomor tujuan e-wallet.';
    return `<p class="muted" style="font-size:13px;line-height:1.55">${detail} Sertakan nomor pesanan di catatan pembayaran. Pesanan diproses setelah pembayaran dikonfirmasi admin.</p>`;
  }

  function whatsappNumber() {
    let n = String(window.HIHU_WHATSAPP || '').replace(/\D/g, '');
    if (n.startsWith('0')) n = '62' + n.slice(1);
    return n;
  }

  function buildWhatsappUrl(o) {
    const n = whatsappNumber();
    if (!n) return '';
    const isCod = !o.paymentMethod || o.paymentMethod === 'cod';
    const lines = [
      'Halo Martabak Tahu Hihu, saya baru membuat pesanan.',
      '',
      `No. Pesanan: ${o.id}`,
      `Nama: ${o.name || '-'}`,
      o.phone ? `WhatsApp: ${o.phone}` : '',
      o.address ? `Alamat: ${o.address}` : '',
      '',
      'Pesanan:',
      ...(o.items || []).map((i) => `- ${i.name} x ${i.qty} (${rupiah(i.price * i.qty)})`),
      '',
      `Total: ${rupiah(o.total)}`,
      `Pembayaran: ${db.paymentLabel(o.paymentMethod)}`,
      '',
      isCod ? 'Mohon diproses ya, terima kasih.' : 'Bukti transfer saya lampirkan di chat ini. Mohon dikonfirmasi, terima kasih.',
    ].filter((l, idx, arr) => !(l === '' && arr[idx - 1] === ''));
    return `https://wa.me/${n}?text=${encodeURIComponent(lines.join('\n'))}`;
  }

  function showOrderConfirmation(o) {
    const waUrl = buildWhatsappUrl(o);
    const isCod = !o.paymentMethod || o.paymentMethod === 'cod';
    const waBlock = waUrl
      ? `<a class="btn wa-btn" href="${waUrl}" target="_blank" rel="noopener">💬 ${isCod ? 'Kirim pesanan ke WhatsApp penjual' : 'Kirim bukti transfer via WhatsApp'}</a>
         <p class="muted" style="font-size:12px;margin:8px 0 0">${isCod ? 'Beri tahu penjual agar pesananmu segera diproses.' : 'Lampirkan foto bukti transfer di chat WhatsApp setelah terbuka.'}</p>`
      : '<p class="muted" style="font-size:12px;margin:12px 0 0">Nomor WhatsApp penjual belum diatur.</p>';
    const root = document.querySelector('#modalRoot');
    root.innerHTML = `
      <div class="modal-back" id="confirmBackdrop">
        <div class="modal">
          <div class="modal-head">
            <h3>Pesanan berhasil dibuat!</h3>
            <button type="button" id="closeConfirm" class="modal-close" aria-label="Tutup">×</button>
          </div>
          <p class="muted" style="margin-top:0">Simpan nomor pesanan berikut sebagai bukti pemesanan:</p>
          <div style="margin:12px 0"><span class="badge" style="font-size:14px;padding:6px 12px">${esc(o.id)}</span></div>
          <div>
            ${(o.items || [])
              .map((i) => `<div class="cart-row"><span>${esc(i.name)} × ${i.qty}</span><b>${rupiah(i.price * i.qty)}</b></div>`)
              .join('')}
          </div>
          <div class="cart-total"><span>Total</span><span>${rupiah(o.total)}</span></div>
          <p style="margin:12px 0 0"><b>Pembayaran:</b> ${esc(db.paymentLabel(o.paymentMethod))}</p>
          ${paymentInstruction(o.paymentMethod)}
          <div style="margin-top:14px">${waBlock}</div>
          <div class="modal-actions">
            <button type="button" class="btn" id="okConfirm">Selesai</button>
          </div>
        </div>
      </div>
    `;
    document.querySelector('#closeConfirm').onclick = closeModal;
    document.querySelector('#okConfirm').onclick = closeModal;
    document.querySelector('#confirmBackdrop').onclick = (e) => {
      if (e.target.id === 'confirmBackdrop') closeModal();
    };
  }

  // --- Checkout Modal & Floating Cart ---
  const checkoutModal = document.querySelector('#checkoutModal');
  const floatingCartBtn = document.querySelector('#floatingCartBtn');

  function openCheckoutModal() {
    checkoutModal.classList.remove('hidden');
    floatingCartBtn.classList.add('hidden');
  }

  function closeCheckoutModal() {
    checkoutModal.classList.add('hidden');
    updateFloatingCart();
  }

  function updateFloatingCart() {
    const items = Object.entries(cart).filter(([id, q]) => q > 0 && products.some((p) => p.id === id));
    const count = items.reduce((sum, [, q]) => sum + q, 0);
    const total = items.reduce((sum, [id, q]) => {
      const p = products.find((x) => x.id === id);
      return sum + (p ? p.price * q : 0);
    }, 0);

    document.querySelector('#floatingCartCount').textContent = count;
    document.querySelector('#floatingCartTotal').textContent = rupiah(total);

    const isModalOpen = !checkoutModal.classList.contains('hidden');
    floatingCartBtn.classList.toggle('hidden', count === 0 || isModalOpen);
  }

  document.querySelector('#closeCheckoutModal').onclick = closeCheckoutModal;
  document.querySelector('#addMoreItems').onclick = closeCheckoutModal;
  floatingCartBtn.onclick = openCheckoutModal;
  checkoutModal.onclick = (e) => {
    if (e.target === checkoutModal) closeCheckoutModal();
  };

  // --- Render Catalog & Cart ---
  function renderProducts() {
    const el = document.querySelector('#productGrid');
    el.innerHTML =
      products
        .map((p) => {
          const st = availableStock(p);
          const photo = productPhotoFor(p);
          return `
            <article class="product-card">
              <div class="product-visual photo">
                <img class="product-photo ${photo.cls}" src="${photo.src}" alt="${esc(photo.alt)}" loading="lazy">
              </div>
              <div class="product-info">
                <h3>${esc(p.name)}</h3>
                <p>${esc(p.description || 'Dibuat segar untuk kamu.')}</p>
                <div class="price-row">
                  <div>
                    <div class="price">${rupiah(p.price)}</div>
                    <small>per porsi · <span class="${st === 0 ? 'out' : ''}">${st ? `Stok ${st} porsi` : 'Stok habis'}</span></small>
                  </div>
                  <button type="button" class="add-btn" data-add="${esc(p.id)}" ${st === 0 ? 'disabled' : ''}>Beli</button>
                </div>
              </div>
            </article>
          `;
        })
        .join('') || '<div class="empty">Menu belum tersedia.</div>';

    el.querySelectorAll('[data-add]').forEach((b) => {
      b.onclick = () => {
        const p = products.find((x) => x.id === b.dataset.add);
        if (!p) return;
        if ((cart[p.id] || 0) >= availableStock(p)) {
          openCheckoutModal();
          return toast('Jumlah melebihi stok yang tersedia.');
        }
        cart[p.id] = (cart[p.id] || 0) + 1;
        renderCart();
        openCheckoutModal();
      };
    });
  }

  function renderCart() {
    const el = document.querySelector('#cartList');
    const items = Object.entries(cart).filter(([id, q]) => q > 0 && products.some((p) => p.id === id));
    if (!items.length) {
      el.innerHTML = '<div class="empty">Keranjang kosong.</div>';
      document.querySelector('#cartTotal').textContent = rupiah(0);
      closeCheckoutModal();
      return;
    }

    el.innerHTML = items
      .map(([id, q]) => {
        const p = products.find((x) => x.id === id);
        return `
          <div class="cart-row">
            <div>
              <b>${esc(p.name)}</b>
              <div class="muted" style="font-size:12px">${rupiah(p.price)} / porsi</div>
            </div>
            <div class="qty-controls">
              <button type="button" data-dec="${esc(id)}" aria-label="Kurangi">−</button>
              <b>${q}</b>
              <button type="button" data-inc="${esc(id)}" aria-label="Tambah" ${q >= availableStock(p) ? 'disabled' : ''}>+</button>
            </div>
          </div>
        `;
      })
      .join('');

    const total = items.reduce((sum, [id, q]) => {
      const p = products.find((x) => x.id === id);
      return sum + (p ? p.price * q : 0);
    }, 0);
    document.querySelector('#cartTotal').textContent = rupiah(total);
    updateFloatingCart();

    el.querySelectorAll('[data-dec]').forEach((b) => {
      b.onclick = () => {
        cart[b.dataset.dec]--;
        if (cart[b.dataset.dec] <= 0) delete cart[b.dataset.dec];
        renderCart();
      };
    });
    el.querySelectorAll('[data-inc]').forEach((b) => {
      b.onclick = () => {
        const p = products.find((x) => x.id === b.dataset.inc);
        if (p && cart[p.id] < availableStock(p)) cart[p.id]++;
        renderCart();
      };
    });
  }

  // --- Reviews ---
  async function pullReviews() {
    try {
      const r = await db.getReviews();
      document.querySelector('#reviewSummary').textContent = r.count
        ? `★ ${Number(r.average).toFixed(1)} · ${r.count} ulasan`
        : 'Belum ada ulasan';
      document.querySelector('#reviewsList').innerHTML = r.reviews.length
        ? r.reviews
            .map(
              (x) => `
              <article class="panel review-card">
                <div class="review-stars">${'★'.repeat(x.rating)}${'☆'.repeat(5 - x.rating)}</div>
                <b>${esc(x.name)}</b>
                <p>${esc(x.comment)}</p>
                <small class="muted">${new Date(x.createdAt).toLocaleDateString('id-ID')}</small>
              </article>
            `
            )
            .join('')
        : '<div class="panel muted">Belum ada ulasan. Selesaikan pesanan untuk berbagi pengalaman pertama!</div>';
    } catch {
      document.querySelector('#reviewSummary').textContent = 'Ulasan belum tersedia';
    }
  }

  // --- Metode Pembayaran ---
  const paymentNote = document.querySelector('#paymentNote');
  function selectedPaymentMethod() {
    const type = document.querySelector('input[name="paymentType"]:checked')?.value || 'cod';
    return type === 'ewallet' ? `ewallet:${document.querySelector('#ewalletProvider').value}` : 'cod';
  }
  function syncPaymentUi() {
    const isEwallet = selectedPaymentMethod() !== 'cod';
    document.querySelector('#ewalletPicker').classList.toggle('hidden', !isEwallet);
    paymentNote.textContent = isEwallet
      ? 'Setelah pesanan dibuat, kamu akan melihat petunjuk pembayaran e-wallet. Pesanan diproses setelah pembayaran dikonfirmasi admin.'
      : 'Pembayaran tunai saat pesanan tiba. Pastikan nomor dan alamat sudah benar.';
  }
  document.querySelectorAll('input[name="paymentType"]').forEach((r) => (r.onchange = syncPaymentUi));
  document.querySelector('#ewalletProvider').onchange = syncPaymentUi;

  // --- Checkout ---
  document.querySelector('#checkoutForm').onsubmit = async (e) => {
    e.preventDefault();
    const entries = Object.entries(cart).filter(([, q]) => q > 0);
    if (!entries.length) return toast('Pilih menu terlebih dahulu.');

    const submitBtn = e.target.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    try {
      const customer = {
        name: document.querySelector('#customerName').value.trim(),
        phone: document.querySelector('#customerPhone').value.trim(),
        address: document.querySelector('#customerAddress').value.trim(),
      };
      const placed = await db.placeOrder({
        ...customer,
        items: entries.map(([productId, qty]) => ({ productId, qty })),
        paymentMethod: selectedPaymentMethod(),
      });
      const order = { ...customer, ...placed };
      rememberMyOrder(order);
      cart = {};
      e.target.reset();
      syncPaymentUi();
      closeCheckoutModal();
      showOrderConfirmation(order);
      await pullAll();
      toast('Pesanan tersimpan dan stok diperbarui.');
    } catch (err) {
      fail(err);
      await pullAll();
    } finally {
      submitBtn.disabled = false;
    }
  };

  // --- Pesanan Saya & Form Ulasan (muncul setelah pembelian) ---
  const MY_ORDERS_KEY = 'hihu_my_orders';
  const STATUS_LABEL = { diterima: 'Diterima', diproses: 'Diproses', diantarkan: 'Diantarkan', selesai: 'Selesai' };
  let myOrdersSignature = '';

  function loadMyOrders() {
    try {
      const list = JSON.parse(localStorage.getItem(MY_ORDERS_KEY) || '[]');
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function rememberMyOrder(order) {
    const list = loadMyOrders().filter((x) => x.id !== order.id);
    list.unshift({ id: order.id, phone: order.phone || '' });
    localStorage.setItem(MY_ORDERS_KEY, JSON.stringify(list.slice(0, 5)));
  }

  async function renderMyOrders(force = false) {
    const stored = loadMyOrders();
    const section = document.querySelector('#myOrders');
    if (!stored.length) {
      section.classList.add('hidden');
      return;
    }

    const results = await Promise.all(
      stored.map(async (s) => {
        try {
          return { ...s, order: await db.trackOrder(s.id) };
        } catch {
          return { ...s, order: null };
        }
      })
    );
    const valid = results.filter((r) => r.order);
    const signature = JSON.stringify(valid.map((r) => [r.id, r.order.status, Boolean(r.order.reviewed)]));
    if (!force && signature === myOrdersSignature) return;
    myOrdersSignature = signature;

    if (!valid.length) {
      section.classList.add('hidden');
      return;
    }
    section.classList.remove('hidden');

    const steps = ['diterima', 'diproses', 'diantarkan', 'selesai'];
    document.querySelector('#myOrdersList').innerHTML = valid
      .map(({ id, order: o }) => {
        const current = steps.indexOf(o.status);
        let reviewBlock = '<p class="muted" style="margin:12px 0 0;font-size:13px">Form ulasan akan muncul setelah pesanan selesai.</p>';
        if (o.status === 'selesai' && o.reviewed) {
          reviewBlock = '<p style="margin:12px 0 0"><b>Terima kasih atas ulasanmu!</b></p>';
        } else if (o.status === 'selesai') {
          reviewBlock = `
            <form class="review-form" data-review-form="${esc(id)}" style="margin-top:14px">
              <div class="form-grid">
                <div class="field">
                  <label>Beri bintang</label>
                  <select data-review-rating required>
                    <option value="5">★★★★★ — Sangat puas</option>
                    <option value="4">★★★★☆ — Puas</option>
                    <option value="3">★★★☆☆ — Cukup</option>
                    <option value="2">★★☆☆☆ — Kurang puas</option>
                    <option value="1">★☆☆☆☆ — Tidak puas</option>
                  </select>
                </div>
                <div class="field">
                  <label>Ulasan</label>
                  <textarea data-review-comment required minlength="3" maxlength="500" placeholder="Ceritakan rasa dan pengalamanmu"></textarea>
                </div>
                ${s_phoneField(id)}
                <button class="btn" type="submit">Kirim ulasan</button>
              </div>
            </form>`;
        }
        return `
          <article class="panel">
            <span class="badge">${esc(id)}</span>
            <div style="display:flex;justify-content:space-between;gap:8px;margin-top:10px">
              <b>${esc(STATUS_LABEL[o.status] || o.status)}</b>
              <b>${rupiah(o.total)}</b>
            </div>
            <div class="status-line">
              ${steps
                .map(
                  (s, i) => `<div class="step ${i <= current ? 'done' : ''}"><span class="dot">${i < current ? '✓' : i + 1}</span>${STATUS_LABEL[s]}</div>`
                )
                .join('')}
            </div>
            ${(o.items || []).map((i) => `<div class="cart-row"><span>${esc(i.name)} × ${i.qty}</span><b>${rupiah(i.price * i.qty)}</b></div>`).join('')}
            ${reviewBlock}
          </article>`;
      })
      .join('');

    document.querySelectorAll('[data-review-form]').forEach((form) => {
      form.onsubmit = async (e) => {
        e.preventDefault();
        const id = form.dataset.reviewForm;
        const saved = loadMyOrders().find((x) => x.id === id);
        const phone = saved?.phone || form.querySelector('[data-review-phone]')?.value || '';
        try {
          await db.submitReview({
            id,
            phone,
            rating: Number(form.querySelector('[data-review-rating]').value),
            comment: form.querySelector('[data-review-comment]').value.trim(),
          });
          toast('Terima kasih! Ulasanmu sudah tampil.');
          await pullAll();
          await renderMyOrders(true);
        } catch (err) {
          fail(err);
        }
      };
    });
  }

  function s_phoneField(id) {
    const saved = loadMyOrders().find((x) => x.id === id);
    if (saved?.phone) return '';
    return '<div class="field"><label>Nomor WhatsApp saat memesan</label><input data-review-phone required inputmode="tel" placeholder="Nomor yang dipakai saat checkout"></div>';
  }

  // --- Data Sync ---
  async function pullAll() {
    try {
      products = await db.getProducts();
      renderProducts();
      renderCart();
      await pullReviews();
      await renderMyOrders();
    } catch (err) {
      fail(err);
    }
  }

  let realtimeDebounce = null;
  db.subscribeChanges(() => {
    clearTimeout(realtimeDebounce);
    realtimeDebounce = setTimeout(() => {
      const active = document.activeElement;
      const editing = active && active.matches('input,textarea,select,[contenteditable="true"]');
      if (!editing && checkoutModal.classList.contains('hidden')) {
        pullAll();
      }
    }, 300);
  });

  setInterval(() => {
    const active = document.activeElement;
    const editing = active && active.matches('input,textarea,select,[contenteditable="true"]');
    if (!editing && checkoutModal.classList.contains('hidden')) {
      pullAll();
    }
  }, 10000);

  pullAll();
})();
