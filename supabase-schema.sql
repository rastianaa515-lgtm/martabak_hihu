-- ============================================================
-- Martabak Tahu Hihu — SKEMA LENGKAP Supabase (sudah termasuk metode pembayaran)
-- Aman dijalankan berulang kali. Jalankan di Supabase > SQL Editor > Run
-- PENTING: pastikan membuka proyek Supabase yang URL-nya sama dengan supabase-config.js
-- ============================================================

-- 1. Tabel
CREATE TABLE IF NOT EXISTS public.products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT 'Menu Martabak Tahu Hihu.',
  price INTEGER NOT NULL CHECK (price > 0),
  initial_stock INTEGER NOT NULL DEFAULT 10 CHECK (initial_stock >= 0),
  style TEXT NOT NULL DEFAULT 'original',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.orders (
  id TEXT PRIMARY KEY,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  customer_address TEXT NOT NULL,
  total INTEGER NOT NULL CHECK (total >= 0),
  status TEXT NOT NULL DEFAULT 'diterima'
    CHECK (status IN ('diterima', 'diproses', 'diantarkan', 'selesai')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'cod';
ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_payment_method_check;
ALTER TABLE public.orders ADD CONSTRAINT orders_payment_method_check
  CHECK (payment_method ~ '^(cod|ewallet:(dana|gopay|ovo|shopeepay))$');

CREATE INDEX IF NOT EXISTS orders_created_at_idx ON public.orders (created_at DESC);

CREATE TABLE IF NOT EXISTS public.order_items (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
  qty INTEGER NOT NULL CHECK (qty > 0)
);

CREATE INDEX IF NOT EXISTS order_items_order_id_idx ON public.order_items (order_id);
CREATE INDEX IF NOT EXISTS order_items_product_id_idx ON public.order_items (product_id);

CREATE TABLE IF NOT EXISTS public.reviews (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS reviews_created_at_idx ON public.reviews (created_at DESC);

INSERT INTO public.products (id, name, description, price, initial_stock, style)
VALUES
  ('original', 'Martabak Tahu Original', 'Isi 3 pcs · Gurih lembut dengan saus spesial.', 5000, 10, 'original'),
  ('mercon', 'Martabak Tahu Mercon', 'Isi 2 pcs · Pedas menggigit, tetap renyah!', 5000, 10, 'mercon')
ON CONFLICT (id) DO NOTHING;

-- 2. Fungsi bantu (WIB)
CREATE OR REPLACE FUNCTION public.hihu_today_wib()
RETURNS DATE LANGUAGE SQL STABLE AS $$
  SELECT (now() AT TIME ZONE 'Asia/Jakarta')::DATE;
$$;

CREATE OR REPLACE FUNCTION public.hihu_sold_today(p_product_id TEXT, p_except_order TEXT DEFAULT NULL)
RETURNS INTEGER LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(SUM(oi.qty), 0)::INTEGER
  FROM public.order_items oi
  JOIN public.orders o ON o.id = oi.order_id
  WHERE oi.product_id = p_product_id
    AND (o.created_at AT TIME ZONE 'Asia/Jakarta')::DATE = public.hihu_today_wib()
    AND (p_except_order IS NULL OR oi.order_id <> p_except_order);
$$;

-- 3. RPC publik
CREATE OR REPLACE FUNCTION public.get_products_with_stock()
RETURNS TABLE (id TEXT, name TEXT, description TEXT, price INTEGER, initial_stock INTEGER, style TEXT, available_stock INTEGER)
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT
    p.id, p.name, p.description, p.price, p.initial_stock, p.style,
    CASE
      WHEN p.initial_stock = 0 THEN 0
      ELSE p.initial_stock - (COALESCE(SUM(CASE WHEN o.id IS NOT NULL THEN oi.qty ELSE 0 END), 0)::INTEGER % p.initial_stock)
    END AS available_stock
  FROM public.products p
  LEFT JOIN public.order_items oi ON oi.product_id = p.id
  LEFT JOIN public.orders o
    ON o.id = oi.order_id
    AND (o.created_at AT TIME ZONE 'Asia/Jakarta')::DATE = public.hihu_today_wib()
  GROUP BY p.id
  ORDER BY p.name;
$$;

DROP FUNCTION IF EXISTS public.place_order(TEXT, TEXT, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.place_order(TEXT, TEXT, TEXT, JSONB, TEXT);

CREATE OR REPLACE FUNCTION public.place_order(
  p_name TEXT,
  p_phone TEXT,
  p_address TEXT,
  p_items JSONB,
  p_payment_method TEXT DEFAULT 'cod'
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_name TEXT := btrim(COALESCE(p_name, ''));
  v_phone TEXT := btrim(COALESCE(p_phone, ''));
  v_address TEXT := btrim(COALESCE(p_address, ''));
  v_payment TEXT := COALESCE(p_payment_method, 'cod');
  v_order_id TEXT;
  v_total INTEGER := 0;
  v_created_at TIMESTAMPTZ := now();
  v_item RECORD;
  v_prod RECORD;
  v_sold INTEGER;
  v_available INTEGER;
  v_clean JSONB := '[]'::JSONB;
BEGIN
  IF char_length(v_name) < 1 OR char_length(v_name) > 100
     OR char_length(v_phone) < 6 OR char_length(v_phone) > 30
     OR char_length(v_address) < 1 OR char_length(v_address) > 300
     OR p_items IS NULL OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) < 1 OR jsonb_array_length(p_items) > 20 THEN
    RAISE EXCEPTION 'Nama, nomor telepon, alamat, dan menu wajib diisi.';
  END IF;

  IF v_payment !~ '^(cod|ewallet:(dana|gopay|ovo|shopeepay))$' THEN
    RAISE EXCEPTION 'Metode pembayaran tidak valid.';
  END IF;

  FOR v_item IN
    SELECT elem->>'productId' AS product_id, SUM((elem->>'qty')::INTEGER)::INTEGER AS qty
    FROM jsonb_array_elements(p_items) AS elem
    GROUP BY elem->>'productId'
    ORDER BY elem->>'productId'
  LOOP
    IF v_item.product_id IS NULL OR v_item.qty IS NULL OR v_item.qty < 1 OR v_item.qty > 100 THEN
      RAISE EXCEPTION 'Jumlah porsi tidak valid.';
    END IF;

    SELECT id, name, price, initial_stock INTO v_prod
      FROM public.products WHERE id = v_item.product_id FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Menu tidak ditemukan.';
    END IF;

    v_sold := public.hihu_sold_today(v_prod.id, NULL);
    v_available := CASE
      WHEN v_prod.initial_stock > 0 THEN v_prod.initial_stock - (v_sold % v_prod.initial_stock)
      ELSE 0
    END;

    IF v_item.qty > v_available THEN
      RAISE EXCEPTION 'Stok % tidak mencukupi.', v_prod.name;
    END IF;

    v_total := v_total + (v_prod.price * v_item.qty);
    v_clean := v_clean || jsonb_build_array(jsonb_build_object(
      'productId', v_prod.id, 'name', v_prod.name, 'price', v_prod.price, 'qty', v_item.qty
    ));
  END LOOP;

  v_order_id := 'HIHU-' || upper(substr(md5(gen_random_uuid()::TEXT || clock_timestamp()::TEXT), 1, 10));

  INSERT INTO public.orders (id, customer_name, customer_phone, customer_address, total, status, created_at, payment_method)
  VALUES (v_order_id, v_name, v_phone, v_address, v_total, 'diterima', v_created_at, v_payment);

  INSERT INTO public.order_items (order_id, product_id, product_name, unit_price, qty)
  SELECT v_order_id, elem->>'productId', elem->>'name', (elem->>'price')::INTEGER, (elem->>'qty')::INTEGER
  FROM jsonb_array_elements(v_clean) AS elem;

  RETURN jsonb_build_object(
    'id', v_order_id, 'name', v_name, 'items', v_clean, 'total', v_total,
    'status', 'diterima', 'paymentMethod', v_payment, 'reviewed', false, 'createdAt', v_created_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.track_order(p_order_id TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_id TEXT := upper(btrim(COALESCE(p_order_id, '')));
  v_order RECORD;
  v_items JSONB;
  v_reviewed BOOLEAN;
BEGIN
  SELECT id, total, status, created_at, payment_method INTO v_order
    FROM public.orders WHERE upper(id) = v_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT EXISTS(SELECT 1 FROM public.reviews WHERE order_id = v_order.id) INTO v_reviewed;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'productId', oi.product_id, 'name', oi.product_name, 'price', oi.unit_price, 'qty', oi.qty
  ) ORDER BY oi.id), '[]'::JSONB)
    INTO v_items FROM public.order_items oi WHERE oi.order_id = v_order.id;

  RETURN jsonb_build_object(
    'id', v_order.id, 'total', v_order.total, 'status', v_order.status,
    'paymentMethod', v_order.payment_method,
    'createdAt', v_order.created_at, 'reviewed', v_reviewed, 'items', v_items
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_review(p_order_id TEXT, p_phone TEXT, p_rating INTEGER, p_comment TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_id TEXT := upper(btrim(COALESCE(p_order_id, '')));
  v_phone TEXT := regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g');
  v_comment TEXT := btrim(COALESCE(p_comment, ''));
  v_order RECORD;
  v_display_name TEXT;
BEGIN
  IF p_rating IS NULL OR p_rating < 1 OR p_rating > 5
     OR char_length(v_comment) < 3 OR char_length(v_comment) > 500 THEN
    RAISE EXCEPTION 'Pilih nilai 1–5 bintang dan tulis ulasan 3–500 karakter.';
  END IF;

  SELECT id, customer_name, customer_phone, status INTO v_order
    FROM public.orders WHERE upper(id) = v_id;

  IF NOT FOUND OR regexp_replace(v_order.customer_phone, '\D', '', 'g') <> v_phone THEN
    RAISE EXCEPTION 'Nomor pesanan atau nomor WhatsApp tidak cocok.';
  END IF;
  IF v_order.status <> 'selesai' THEN
    RAISE EXCEPTION 'Ulasan dapat dikirim setelah status pesanan Selesai.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.reviews WHERE order_id = v_order.id) THEN
    RAISE EXCEPTION 'Pesanan ini sudah memiliki ulasan.';
  END IF;

  v_display_name := split_part(btrim(v_order.customer_name), ' ', 1);
  IF v_display_name = '' THEN v_display_name := 'Pelanggan Hihu'; END IF;

  INSERT INTO public.reviews (order_id, display_name, rating, comment)
  VALUES (v_order.id, v_display_name, p_rating, v_comment);

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 4. RPC admin
CREATE OR REPLACE FUNCTION public.admin_edit_order(
  p_order_id TEXT, p_name TEXT, p_phone TEXT, p_address TEXT, p_items JSONB
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_name TEXT := btrim(COALESCE(p_name, ''));
  v_phone TEXT := btrim(COALESCE(p_phone, ''));
  v_address TEXT := btrim(COALESCE(p_address, ''));
  v_order RECORD;
  v_is_today BOOLEAN;
  v_item RECORD;
  v_prod RECORD;
  v_sold INTEGER;
  v_available INTEGER;
  v_total INTEGER := 0;
  v_clean JSONB := '[]'::JSONB;
BEGIN
  IF auth.role() <> 'authenticated' THEN
    RAISE EXCEPTION 'Silakan masuk sebagai admin.';
  END IF;

  IF char_length(v_name) < 1 OR char_length(v_name) > 100
     OR char_length(v_phone) < 6 OR char_length(v_phone) > 30
     OR char_length(v_address) < 1 OR char_length(v_address) > 300
     OR p_items IS NULL OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) < 1 THEN
    RAISE EXCEPTION 'Data pesanan tidak valid.';
  END IF;

  SELECT id, created_at INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pesanan tidak ditemukan.'; END IF;

  v_is_today := (v_order.created_at AT TIME ZONE 'Asia/Jakarta')::DATE = public.hihu_today_wib();

  FOR v_item IN
    SELECT elem->>'productId' AS product_id, SUM((elem->>'qty')::INTEGER)::INTEGER AS qty
    FROM jsonb_array_elements(p_items) AS elem
    GROUP BY elem->>'productId'
    ORDER BY elem->>'productId'
  LOOP
    IF v_item.product_id IS NULL OR v_item.qty IS NULL OR v_item.qty < 1 OR v_item.qty > 100 THEN
      RAISE EXCEPTION 'Jumlah item tidak valid.';
    END IF;

    SELECT id, name, price, initial_stock INTO v_prod
      FROM public.products WHERE id = v_item.product_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Menu tidak ditemukan.'; END IF;

    IF v_is_today THEN
      v_sold := public.hihu_sold_today(v_prod.id, p_order_id);
      v_available := CASE
        WHEN v_prod.initial_stock > 0 THEN v_prod.initial_stock - (v_sold % v_prod.initial_stock)
        ELSE 0
      END;
      IF v_item.qty > v_available THEN
        RAISE EXCEPTION 'Stok % tidak mencukupi.', v_prod.name;
      END IF;
    END IF;

    v_total := v_total + (v_prod.price * v_item.qty);
    v_clean := v_clean || jsonb_build_array(jsonb_build_object(
      'productId', v_prod.id, 'name', v_prod.name, 'price', v_prod.price, 'qty', v_item.qty
    ));
  END LOOP;

  UPDATE public.orders
     SET customer_name = v_name, customer_phone = v_phone, customer_address = v_address, total = v_total
   WHERE id = p_order_id;

  DELETE FROM public.order_items WHERE order_id = p_order_id;

  INSERT INTO public.order_items (order_id, product_id, product_name, unit_price, qty)
  SELECT p_order_id, elem->>'productId', elem->>'name', (elem->>'price')::INTEGER, (elem->>'qty')::INTEGER
  FROM jsonb_array_elements(v_clean) AS elem;

  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_update_product(
  p_product_id TEXT, p_price INTEGER DEFAULT NULL, p_initial_stock INTEGER DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_prod RECORD;
  v_used INTEGER;
BEGIN
  IF auth.role() <> 'authenticated' THEN
    RAISE EXCEPTION 'Silakan masuk sebagai admin.';
  END IF;

  SELECT id, initial_stock INTO v_prod FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Menu tidak ditemukan.'; END IF;

  IF p_price IS NOT NULL THEN
    IF p_price < 1 THEN RAISE EXCEPTION 'Harga tidak valid.'; END IF;
    UPDATE public.products SET price = p_price WHERE id = p_product_id;
  END IF;

  IF p_initial_stock IS NOT NULL THEN
    v_used := CASE
      WHEN v_prod.initial_stock > 0 THEN public.hihu_sold_today(p_product_id, NULL) % v_prod.initial_stock
      ELSE 0
    END;
    IF p_initial_stock < v_used THEN
      RAISE EXCEPTION 'Stok awal tidak boleh di bawah porsi yang terjual pada siklus ini.';
    END IF;
    UPDATE public.products SET initial_stock = p_initial_stock WHERE id = p_product_id;
  END IF;

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 5. Row Level Security
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reviews ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "products_public_read" ON public.products;
CREATE POLICY "products_public_read" ON public.products FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS "products_admin_all" ON public.products;
CREATE POLICY "products_admin_all" ON public.products FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "orders_admin_all" ON public.orders;
CREATE POLICY "orders_admin_all" ON public.orders FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "order_items_admin_all" ON public.order_items;
CREATE POLICY "order_items_admin_all" ON public.order_items FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "reviews_public_read" ON public.reviews;
CREATE POLICY "reviews_public_read" ON public.reviews FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS "reviews_admin_all" ON public.reviews;
CREATE POLICY "reviews_admin_all" ON public.reviews FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- 6. Izin akses
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT ON TABLE public.products, public.reviews TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.products, public.orders, public.order_items, public.reviews TO authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;

GRANT EXECUTE ON FUNCTION public.get_products_with_stock() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.place_order(TEXT, TEXT, TEXT, JSONB, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.track_order(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_review(TEXT, TEXT, INTEGER, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_edit_order(TEXT, TEXT, TEXT, TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_product(TEXT, INTEGER, INTEGER) TO authenticated;

-- 7. Realtime
DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.products;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.orders;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.reviews;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 8. Muat ulang cache API Supabase
NOTIFY pgrst, 'reload schema';
