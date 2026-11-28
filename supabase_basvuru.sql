-- ==============================================================================
-- KTÜ GTOK - KONTENJAN BAŞVURU SİSTEMİ
-- Supabase Dashboard > SQL Editor'e yapıştırıp "Run" deyin. Tekrar çalıştırılabilir.
--
-- Mantık:
--   * Ziyaretçi tablolara doğrudan erişemez. Sadece iki fonksiyonu çağırabilir:
--       basvuru_kontenjan()  → açık seanslar ve kalan yer sayısı
--       basvuru_yap(...)     → kontrolleri sunucuda yapıp başvuruyu kaydeder
--   * Elenenler listesi (engelliler) hiçbir zaman ziyaretçiye gönderilmez; sadece giriş yapan antrenör yönetir.
--   * Kontenjan: "bekliyor" + "onaylandi" başvurular yer kaplar (ilk gelen alır).
--     Antrenör bir başvuruyu reddederse yer tekrar açılır.
-- ==============================================================================

-- ---------- İSİM NORMALİZE ----------
-- "Mehmet  KAĞAN Çevik" → "mehmet kagan cevik"
CREATE OR REPLACE FUNCTION public.gtok_normalize(t text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT trim(regexp_replace(
           regexp_replace(
             lower(translate(coalesce(t, ''),
               'ÇĞİIÖŞÜÂÎÛçğıöşüâîû',
               'CGIIOSUAIUcgiosuaiu')),
             '[^a-z ]', '', 'g'),
           '\s+', ' ', 'g'));
$$;

-- ---------- TABLOLAR ----------
CREATE TABLE IF NOT EXISTS public.basvurular (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ad_soyad    TEXT NOT NULL,
  ad_norm     TEXT NOT NULL,
  ogrenci_no  TEXT NOT NULL UNIQUE,
  telefon     TEXT NOT NULL,
  seans       TEXT NOT NULL,                       -- Seans adı, örn: "SALI 1 (17:15 - 18:15)"
  durum       TEXT NOT NULL DEFAULT 'bekliyor'
              CHECK (durum IN ('bekliyor', 'onaylandi', 'reddedildi')),
  uyari       TEXT NOT NULL DEFAULT '',            -- Benzer isim vb. antrenöre not
  ogrenci_id  TEXT,                                -- Onaylanınca oluşturulan GTOK-xxx
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.engelliler (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ad_soyad    TEXT NOT NULL,
  ad_norm     TEXT NOT NULL UNIQUE,
  student_id  TEXT,
  sebep       TEXT NOT NULL DEFAULT 'Devamsızlık',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ad_norm her zaman sunucuda hesaplanır
CREATE OR REPLACE FUNCTION public.gtok_set_ad_norm()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.ad_norm := public.gtok_normalize(NEW.ad_soyad);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS engelliler_ad_norm ON public.engelliler;
CREATE TRIGGER engelliler_ad_norm BEFORE INSERT OR UPDATE ON public.engelliler
  FOR EACH ROW EXECUTE FUNCTION public.gtok_set_ad_norm();

DROP TRIGGER IF EXISTS basvurular_ad_norm ON public.basvurular;
CREATE TRIGGER basvurular_ad_norm BEFORE INSERT OR UPDATE ON public.basvurular
  FOR EACH ROW EXECUTE FUNCTION public.gtok_set_ad_norm();

-- ---------- GÜVENLİK: sadece giriş yapmış antrenör ----------
ALTER TABLE public.basvurular ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.engelliler ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Antrenor tam erisim basvurular" ON public.basvurular;
CREATE POLICY "Antrenor tam erisim basvurular" ON public.basvurular
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Antrenor tam erisim engelliler" ON public.engelliler;
CREATE POLICY "Antrenor tam erisim engelliler" ON public.engelliler
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- ---------- HERKESE AÇIK: KALAN KONTENJAN ----------
-- Ayar: settings tablosunda key = 'basvuru_ayarlari'
--   { "acik": true, "kontenjan": { "SALI 1 (17:15 - 18:15)": 3, ... } }
CREATE OR REPLACE FUNCTION public.basvuru_kontenjan()
RETURNS TABLE (seans text, kalan int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT k.key,
         greatest(0, coalesce(nullif(k.value, '')::int, 0) - (
           SELECT count(*) FROM basvurular b
           WHERE b.seans = k.key AND b.durum <> 'reddedildi'
         ))::int
  FROM settings s, jsonb_each_text(coalesce(s.value->'kontenjan', '{}'::jsonb)) k
  WHERE s.key = 'basvuru_ayarlari'
    AND coalesce((s.value->>'acik')::boolean, false)
  ORDER BY k.key;
$$;

-- ---------- HERKESE AÇIK: BAŞVURU YAP ----------
CREATE OR REPLACE FUNCTION public.basvuru_yap(p_ad text, p_no text, p_tel text, p_seans text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_ayar      jsonb;
  v_ad        text := trim(regexp_replace(coalesce(p_ad, ''), '\s+', ' ', 'g'));
  v_norm      text := gtok_normalize(p_ad);
  v_no        text := regexp_replace(coalesce(p_no, ''), '\D', '', 'g');
  v_tel       text := regexp_replace(coalesce(p_tel, ''), '\D', '', 'g');
  v_kontenjan int;
  v_dolu      int;
  v_ilk       text;
  v_son       text;
  v_benzer    text;
  v_red       text := 'Başvurunuz kabul edilemedi. Bilgi için kulüp yönetimiyle iletişime geçebilirsiniz.';
BEGIN
  SELECT value INTO v_ayar FROM settings WHERE key = 'basvuru_ayarlari';
  IF v_ayar IS NULL OR NOT coalesce((v_ayar->>'acik')::boolean, false) THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', 'Başvurular şu anda kapalı.');
  END IF;

  -- Biçim kontrolleri
  IF length(v_norm) < 5 OR position(' ' IN v_norm) = 0 OR length(v_ad) > 80 THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', 'Lütfen adınızı ve soyadınızı eksiksiz yazın.');
  END IF;
  IF length(v_no) NOT BETWEEN 6 AND 12 THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', 'Lütfen geçerli bir öğrenci numarası girin.');
  END IF;
  IF length(v_tel) NOT BETWEEN 10 AND 13 THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', 'Lütfen geçerli bir telefon numarası girin.');
  END IF;

  -- Aynı anda gelen başvurularda kontenjan aşılmasın
  PERFORM pg_advisory_xact_lock(hashtext('gtok_basvuru'));

  IF EXISTS (SELECT 1 FROM basvurular WHERE ogrenci_no = v_no) THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', 'Bu öğrenci numarasıyla daha önce başvuru yapılmış.');
  END IF;

  -- Elenenler listesi (tam isim eşleşmesi) → reddet
  IF EXISTS (SELECT 1 FROM engelliler WHERE ad_norm = v_norm) THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', v_red);
  END IF;

  -- Hâlihazırda kayıtlı sporcu → reddet (elenenler zaten yukarıda yakalandı)
  IF EXISTS (SELECT 1 FROM students WHERE gtok_normalize(name) = v_norm) THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', v_red);
  END IF;

  -- Kontenjan
  v_kontenjan := coalesce(nullif(v_ayar->'kontenjan'->>p_seans, '')::int, 0);
  IF v_kontenjan <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', 'Seçtiğiniz seans için açık kontenjan bulunmuyor.');
  END IF;
  SELECT count(*) INTO v_dolu FROM basvurular WHERE seans = p_seans AND durum <> 'reddedildi';
  IF v_dolu >= v_kontenjan THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', 'Bu seansın kontenjanı doldu. Lütfen başka bir seans seçin.');
  END IF;

  -- Benzer isim (ilk ad + soyad aynı, ortası farklı) → kabul et ama antrenöre uyar
  v_ilk := split_part(v_norm, ' ', 1);
  v_son := regexp_replace(v_norm, '^.* ', '');
  SELECT string_agg(ad_soyad, ', ') INTO v_benzer
  FROM engelliler
  WHERE split_part(ad_norm, ' ', 1) = v_ilk
    AND regexp_replace(ad_norm, '^.* ', '') = v_son;

  INSERT INTO basvurular (ad_soyad, ad_norm, ogrenci_no, telefon, seans, uyari)
  VALUES (v_ad, v_norm, v_no, v_tel, p_seans,
          CASE WHEN v_benzer IS NOT NULL THEN 'Elenenler listesinde benzer isim: ' || v_benzer ELSE '' END);

  RETURN jsonb_build_object('ok', true, 'mesaj', 'Başvurunuz alındı. Onaylandığında sizinle iletişime geçilecektir.');
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('ok', false, 'mesaj', 'Bu öğrenci numarasıyla daha önce başvuru yapılmış.');
END;
$$;

REVOKE ALL ON FUNCTION public.basvuru_kontenjan() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.basvuru_yap(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.basvuru_kontenjan() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.basvuru_yap(text, text, text, text) TO anon, authenticated;
