
(() => {
  const STORAGE_KEY = 'hihu_shop_v2';
  const ADMIN_PIN_KEY = 'hihu_admin_pin_v1';
  const ADMIN_SESSION_KEY = 'hihu_admin_session';

  const DEFAULT_PRODUCTS = [
    {
      id: 'original',
      name: 'Martabak Tahu Original',
      description: 'Isi 3 pcs · Gurih lembut dengan saus spesial.',
      price: 5000,
      initialStock: 10,
      style: 'original',
    },
    {
      id: 'mercon',
      name: 'Martabak Tahu Mercon',
      description: 'Isi 2 pcs · Pedas menggigit, tetap renyah!',
      price: 5000,
      initialStock: 10,
      style: 'mercon',
    },
  ];

  const cfg = window.HIHU_SUPABASE_CONFIG || {};
  const hasSupabaseConfig = Boolean(cfg.url && cfg.url.trim() && cfg.anonKey && cfg.anonKey.trim());
  const supabaseAvailable = hasSupabaseConfig && Boolean(window.supabase?.createClient);
  const client = supabaseAvailable ? window.supabase.createClient(cfg.url.trim(), cfg.anonKey.trim()) : null;

  function todayWibKey(dateInput = new Date()) {
    const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  }

  function loadLocal() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (raw && Array.isArray(raw.products) && Array.isArray(raw.orders)) {
        if (!Array.isArray(raw.reviews)) raw.reviews = [];
        return raw;
      }
    } catch {}
    return {
      products: structuredClone(DEFAULT_PRODUCTS),
      orders: [],
      reviews: [],
    };
  }

  function saveLocal(state) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function localSoldToday(state, productId, exceptOrderId = null) {
    const today = todayWibKey();
    return state.orders.reduce((sum, order) => {
      if (order.id === exceptOrderId) return sum;
      if (todayWibKey(order.createdAt) !== today) return sum;
      const qty = (order.items || []).reduce(
        (n, item) => n + (item.productId === productId ? Number(item.qty || 0) : 0),
        0
      );
      return sum + qty;
    }, 0);
  }

  function calcCyclicAvailable(initialStock, soldToday) {
    const init = Number(initialStock) || 0;
    if (init <= 0) return 0;
    return init - (soldToday % init);
  }

  function mapSupabaseError(error, fallback) {
    if (!error) return new Error(fallback);
    return new Error(error.message || fallback);
  }

  function normalizePhone(phone) {
    return String(phone || '').replace(/\D/g, '');
  }

  const db = {
    mode: client ? 'supabase' : 'local',
    hasConfigButNoSdk: hasSupabaseConfig && !supabaseAvailable,

    async getSession() {
      if (client) {
        const { data, error } = await client.auth.getSession();
        if (error) throw mapSupabaseError(error, 'Gagal memeriksa sesi admin.');
        const user = data?.session?.user || null;
        return { isAdmin: Boolean(user), userLabel: user?.email || null };
      }
      const unlocked = sessionStorage.getItem(ADMIN_SESSION_KEY) === 'yes';
      return { isAdmin: unlocked, userLabel: unlocked ? 'Admin Lokal' : null };
    },

    async loginAdmin({ email = '', password = '', pin = '' }) {
      if (client) {
        const { data, error } = await client.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (error) throw new Error('Email atau kata sandi admin salah.');
        return { isAdmin: true, userLabel: data?.user?.email || email.trim() };
      }
      const correct = localStorage.getItem(ADMIN_PIN_KEY) || '1234';
      if (pin !== correct) throw new Error('PIN admin salah.');
      sessionStorage.setItem(ADMIN_SESSION_KEY, 'yes');
      return { isAdmin: true, userLabel: 'Admin Lokal' };
    },

    async logoutAdmin() {
      if (client) {
        const { error } = await client.auth.signOut();
        if (error) throw mapSupabaseError(error, 'Gagal keluar dari sesi admin.');
        return;
      }
      sessionStorage.removeItem(ADMIN_SESSION_KEY);
    },

    async getProducts() {
      if (client) {
        const { data, error } = await client.rpc('get_products_with_stock');
        if (error) throw mapSupabaseError(error, 'Gagal memuat daftar menu.');
        return (data || []).map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description,
          price: Number(p.price),
          initialStock: Number(p.initial_stock),
          availableStock: Number(p.available_stock),
          style: p.style || 'original',
        }));
      }
      const state = loadLocal();
      return state.products
        .map((p) => ({
          ...p,
          price: Number(p.price),
          initialStock: Number(p.initialStock),
          availableStock: calcCyclicAvailable(p.initialStock, localSoldToday(state, p.id)),
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'id'));
    },

    async getReviews() {
      if (client) {
        const { data, error } = await client
          .from('reviews')
          .select('display_name, rating, comment, created_at')
          .order('created_at', { ascending: false })
          .limit(30);
        if (error) throw mapSupabaseError(error, 'Gagal memuat ulasan.');

        const { data: allRatings, error: ratingErr } = await client.from('reviews').select('rating');
        if (ratingErr) throw mapSupabaseError(ratingErr, 'Gagal menghitung ringkasan ulasan.');

        const count = (allRatings || []).length;
        const average = count
          ? allRatings.reduce((sum, r) => sum + Number(r.rating || 0), 0) / count
          : 0;

        return {
          reviews: (data || []).map((r) => ({
            name: r.display_name,
            rating: Number(r.rating),
            comment: r.comment,
            createdAt: r.created_at,
          })),
          count,
          average,
        };
      }
      const state = loadLocal();
      const sorted = [...state.reviews].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      const count = sorted.length;
      const average = count ? sorted.reduce((s, r) => s + Number(r.rating || 0), 0) / count : 0;
      return { reviews: sorted.slice(0, 30), count, average };
    },

    async placeOrder({ name, phone, address, items, paymentMethod = 'cod' }) {
      if (client) {
        const { data, error } = await client.rpc('place_order', {
          p_name: name,
          p_phone: phone,
          p_address: address,
          p_items: items,
          p_payment_method: paymentMethod,
        });
        if (error) throw mapSupabaseError(error, 'Gagal membuat pesanan.');
        return { paymentMethod, ...data };
      }

      if (!/^(cod|ewallet:(dana|gopay|ovo|shopeepay))$/.test(paymentMethod)) {
        throw new Error('Metode pembayaran tidak valid.');
      }
      const cleanName = String(name || '').trim();
      const cleanPhone = String(phone || '').trim();
      const cleanAddress = String(address || '').trim();
      if (!cleanName || cleanPhone.length < 6 || !cleanAddress || !Array.isArray(items) || !items.length) {
        throw new Error('Nama, nomor telepon, alamat, dan menu wajib diisi.');
      }

      const state = loadLocal();
      const cleanItems = [];
      let total = 0;
      for (const entry of items) {
        const product = state.products.find((p) => p.id === entry.productId);
        const qty = Number(entry.qty);
        if (!product || !Number.isInteger(qty) || qty < 1) {
          throw new Error('Menu atau jumlah porsi tidak valid.');
        }
        const avail = calcCyclicAvailable(product.initialStock, localSoldToday(state, product.id));
        if (qty > avail) {
          throw new Error(`Stok ${product.name} tidak mencukupi.`);
        }
        cleanItems.push({
          productId: product.id,
          name: product.name,
          price: Number(product.price),
          qty,
        });
        total += Number(product.price) * qty;
      }

      const id = 'HIHU-' + Math.random().toString(36).slice(2, 10).toUpperCase();
      const order = {
        id,
        name: cleanName,
        phone: cleanPhone,
        address: cleanAddress,
        paymentMethod,
        items: cleanItems,
        total,
        status: 'diterima',
        createdAt: new Date().toISOString(),
      };
      state.orders.unshift(order);
      saveLocal(state);
      return { ...order, reviewed: false };
    },

    async trackOrder(orderId) {
      const id = String(orderId || '').trim().toUpperCase();
      if (!id) throw new Error('Masukkan nomor pesanan.');

      if (client) {
        const { data, error } = await client.rpc('track_order', { p_order_id: id });
        if (error) throw mapSupabaseError(error, 'Gagal melacak pesanan.');
        if (!data) throw new Error('Nomor pesanan tidak ditemukan.');
        return data;
      }

      const state = loadLocal();
      const order = state.orders.find((o) => o.id.toUpperCase() === id);
      if (!order) throw new Error('Nomor pesanan tidak ditemukan.');
      const reviewed = state.reviews.some((r) => r.orderId?.toUpperCase() === order.id.toUpperCase());
      return {
        id: order.id,
        total: Number(order.total),
        status: order.status,
        createdAt: order.createdAt,
        reviewed,
        items: order.items || [],
      };
    },

    async submitReview({ id, phone, rating, comment }) {
      const cleanId = String(id || '').trim().toUpperCase();
      const cleanComment = String(comment || '').trim();
      const numRating = Number(rating);

      if (client) {
        const { error } = await client.rpc('submit_review', {
          p_order_id: cleanId,
          p_phone: phone,
          p_rating: numRating,
          p_comment: cleanComment,
        });
        if (error) throw mapSupabaseError(error, 'Gagal mengirim ulasan.');
        return { ok: true };
      }

      if (!Number.isInteger(numRating) || numRating < 1 || numRating > 5 || cleanComment.length < 3 || cleanComment.length > 500) {
        throw new Error('Pilih nilai 1–5 bintang dan tulis ulasan 3–500 karakter.');
      }
      const state = loadLocal();
      const order = state.orders.find((o) => o.id.toUpperCase() === cleanId);
      if (!order || normalizePhone(order.phone) !== normalizePhone(phone)) {
        throw new Error('Nomor pesanan atau nomor WhatsApp tidak cocok.');
      }
      if (order.status !== 'selesai') {
        throw new Error('Ulasan dapat dikirim setelah status pesanan Selesai.');
      }
      if (state.reviews.some((r) => r.orderId?.toUpperCase() === order.id.toUpperCase())) {
        throw new Error('Pesanan ini sudah memiliki ulasan.');
      }
      const firstName = String(order.name || '').trim().split(/\s+/)[0] || 'Pelanggan Hihu';
      state.reviews.unshift({
        orderId: order.id,
        name: firstName,
        rating: numRating,
        comment: cleanComment,
        createdAt: new Date().toISOString(),
      });
      saveLocal(state);
      return { ok: true };
    },

    async getOrders() {
      if (client) {
        const { data, error } = await client
          .from('orders')
          .select('id, customer_name, customer_phone, customer_address, payment_method, total, status, created_at, order_items(product_id, product_name, unit_price, qty)')
          .order('created_at', { ascending: false });
        if (error) throw mapSupabaseError(error, 'Gagal memuat daftar pesanan.');
        return (data || []).map((o) => ({
          id: o.id,
          name: o.customer_name,
          phone: o.customer_phone,
          address: o.customer_address,
          paymentMethod: o.payment_method || 'cod',
          total: Number(o.total),
          status: o.status,
          createdAt: o.created_at,
          items: (o.order_items || []).map((i) => ({
            productId: i.product_id,
            name: i.product_name,
            price: Number(i.unit_price),
            qty: Number(i.qty),
          })),
        }));
      }
      const state = loadLocal();
      return [...state.orders].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
    },

    async updateOrderStatus(id, status) {
      if (client) {
        const { error } = await client.from('orders').update({ status }).eq('id', id);
        if (error) throw mapSupabaseError(error, 'Gagal memperbarui status pesanan.');
        return { ok: true };
      }
      const state = loadLocal();
      const order = state.orders.find((o) => o.id === id);
      if (!order) throw new Error('Pesanan tidak ditemukan.');
      order.status = status;
      saveLocal(state);
      return { ok: true };
    },

    async editOrder({ id, name, phone, address, items }) {
      if (client) {
        const { error } = await client.rpc('admin_edit_order', {
          p_order_id: id,
          p_name: name,
          p_phone: phone,
          p_address: address,
          p_items: items,
        });
        if (error) throw mapSupabaseError(error, 'Gagal memperbarui pesanan.');
        return { ok: true };
      }

      const state = loadLocal();
      const order = state.orders.find((o) => o.id === id);
      if (!order) throw new Error('Pesanan tidak ditemukan.');
      if (!items.length) throw new Error('Pesanan harus memiliki minimal satu menu.');

      const isToday = todayWibKey(order.createdAt) === todayWibKey();
      const cleanItems = [];
      let total = 0;
      for (const entry of items) {
        const product = state.products.find((p) => p.id === entry.productId);
        const qty = Number(entry.qty);
        if (!product || !Number.isInteger(qty) || qty < 1) {
          throw new Error('Jumlah item tidak valid.');
        }
        if (isToday) {
          const avail = calcCyclicAvailable(product.initialStock, localSoldToday(state, product.id, id));
          if (qty > avail) throw new Error(`Stok ${product.name} tidak mencukupi.`);
        }
        cleanItems.push({
          productId: product.id,
          name: product.name,
          price: Number(product.price),
          qty,
        });
        total += Number(product.price) * qty;
      }

      order.name = String(name || '').trim() || order.name;
      order.phone = String(phone || '').trim();
      order.address = String(address || '').trim();
      order.items = cleanItems;
      order.total = total;
      saveLocal(state);
      return { ok: true };
    },

    async deleteOrder(id) {
      if (client) {
        const { error } = await client.from('orders').delete().eq('id', id);
        if (error) throw mapSupabaseError(error, 'Gagal menghapus pesanan.');
        return { ok: true };
      }
      const state = loadLocal();
      state.orders = state.orders.filter((o) => o.id !== id);
      state.reviews = state.reviews.filter((r) => r.orderId !== id);
      saveLocal(state);
      return { ok: true };
    },

    async addProduct({ name, price, description = 'Menu baru Martabak Tahu Hihu.', style = 'original' }) {
      const cleanName = String(name || '').trim();
      const numPrice = Number(price);
      if (!cleanName || cleanName.length > 120 || !Number.isInteger(numPrice) || numPrice < 1) {
        throw new Error('Nama atau harga menu tidak valid.');
      }
      const id = 'menu-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

      if (client) {
        const { error } = await client.from('products').insert({
          id,
          name: cleanName,
          description: String(description || 'Menu baru Martabak Tahu Hihu.').trim(),
          price: numPrice,
          initial_stock: 10,
          style: style === 'mercon' ? 'mercon' : 'original',
        });
        if (error) throw mapSupabaseError(error, 'Gagal menambahkan menu.');
        return { ok: true };
      }

      const state = loadLocal();
      state.products.push({
        id,
        name: cleanName,
        description: String(description || 'Menu baru Martabak Tahu Hihu.').trim(),
        price: numPrice,
        initialStock: 10,
        style: style === 'mercon' ? 'mercon' : 'original',
      });
      saveLocal(state);
      return { ok: true };
    },

    async updateProduct({ id, price = null, initialStock = null }) {
      if (client) {
        const { error } = await client.rpc('admin_update_product', {
          p_product_id: id,
          p_price: price,
          p_initial_stock: initialStock,
        });
        if (error) throw mapSupabaseError(error, 'Gagal memperbarui menu.');
        return { ok: true };
      }

      const state = loadLocal();
      const product = state.products.find((p) => p.id === id);
      if (!product) throw new Error('Menu tidak ditemukan.');
      if (price !== null) {
        const n = Number(price);
        if (!Number.isInteger(n) || n < 1) throw new Error('Harga tidak valid.');
        product.price = n;
      }
      if (initialStock !== null) {
        const n = Number(initialStock);
        const init = Number(product.initialStock) || 0;
        const used = init > 0 ? localSoldToday(state, id) % init : 0;
        if (!Number.isInteger(n) || n < used) {
          throw new Error('Stok awal tidak boleh di bawah porsi yang terjual pada siklus ini.');
        }
        product.initialStock = n;
      }
      saveLocal(state);
      return { ok: true };
    },

    async deleteProduct(id) {
      if (client) {
        const { error } = await client.from('products').delete().eq('id', id);
        if (error) {
          if (error.code === '23503') {
            throw new Error('Menu sudah ada dalam riwayat pesanan dan tidak dapat dihapus.');
          }
          throw mapSupabaseError(error, 'Gagal menghapus menu.');
        }
        return { ok: true };
      }

      const state = loadLocal();
      const used = state.orders.some((o) => (o.items || []).some((i) => i.productId === id));
      if (used) throw new Error('Menu sudah ada dalam riwayat pesanan.');
      state.products = state.products.filter((p) => p.id !== id);
      saveLocal(state);
      return { ok: true };
    },

    subscribeChanges(onChange) {
      if (!client) return () => {};
      const channel = client
        .channel('hihu-realtime')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, () => onChange('products'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => onChange('orders'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'reviews' }, () => onChange('reviews'))
        .subscribe();

      const { data: authSub } = client.auth.onAuthStateChange(() => onChange('auth'));

      return () => {
        client.removeChannel(channel);
        authSub?.subscription?.unsubscribe();
      };
    },
  };

  db.paymentLabel = (method) => {
    const m = String(method || 'cod');
    if (m === 'cod') return 'COD (Bayar di tempat)';
    const names = { dana: 'DANA', gopay: 'GoPay', ovo: 'OVO', shopeepay: 'ShopeePay' };
    const key = m.split(':')[1];
    return `E-Wallet · ${names[key] || key || '-'}`;
  };

  window.HihuDB = db;
})();
