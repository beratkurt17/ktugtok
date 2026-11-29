-- ==============================================================================
-- KTÜ GTOK - BAŞVURU OTOMATİK AÇILIŞ SAATİ
-- supabase_basvuru.sql'den SONRA, Supabase SQL Editor'de bir kez çalıştırın. Tekrar çalıştırılabilir.
--
-- settings.basvuru_ayarlari değerine "acilis" alanı eklenir (ISO zaman, örn. "2026-11-29T17:00:00.000Z").
--   acik = true  ve  acilis boş            → hemen açık
--   acik = true  ve  acilis gelecekte      → o saate kadar kapalı, sonra kendiliğinden açık
--   acik = false                           → kapalı
-- Saat kontrolü SUNUCU saatiyle yapılır; ziyaretçinin telefon saati önemsizdir.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.gtok_basvuru_acik(v jsonb)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((v->>'acik')::boolean, false)
     AND (nullif(v->>'acilis', '') IS NULL OR now() >= (v->>'acilis')::timestamptz);
$$;

-- Herkese açık: başvuru henüz açılmadıysa açılış zamanı + sunucu saati (geri sayım için)
CREATE OR REPLACE FUNCTION public.basvuru_acilis()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN coalesce((value->>'acik')::boolean, false)
     AND nullif(value->>'acilis', '') IS NOT NULL
     AND now() < (value->>'acilis')::timestamptz
    THEN jsonb_build_object('acilis', value->>'acilis', 'simdi', now())
    ELSE NULL
  END
  FROM settings WHERE key = 'basvuru_ayarlari';
$$;

-- Kalan kontenjan: açılış saati gelmeden boş döner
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
    AND public.gtok_basvuru_acik(s.value)
  ORDER BY k.key;
$$;

-- Başvuru: açılış saatinden önce kabul edilmez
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
  IF v_ayar IS NULL OR NOT public.gtok_basvuru_acik(v_ayar) THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', 'Başvurular şu anda kapalı.');
  END IF;

  IF length(v_norm) < 5 OR position(' ' IN v_norm) = 0 OR length(v_ad) > 80 THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', 'Lütfen adınızı ve soyadınızı eksiksiz yazın.');
  END IF;
  IF length(v_no) NOT BETWEEN 6 AND 12 THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', 'Lütfen geçerli bir öğrenci numarası girin.');
  END IF;
  IF length(v_tel) NOT BETWEEN 10 AND 13 THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', 'Lütfen geçerli bir telefon numarası girin.');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('gtok_basvuru'));

  IF EXISTS (SELECT 1 FROM basvurular WHERE ogrenci_no = v_no) THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', 'Bu öğrenci numarasıyla daha önce başvuru yapılmış.');
  END IF;

  IF EXISTS (SELECT 1 FROM engelliler WHERE ad_norm = v_norm) THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', v_red);
  END IF;

  IF EXISTS (SELECT 1 FROM students WHERE gtok_normalize(name) = v_norm) THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', v_red);
  END IF;

  v_kontenjan := coalesce(nullif(v_ayar->'kontenjan'->>p_seans, '')::int, 0);
  IF v_kontenjan <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', 'Seçtiğiniz seans için açık kontenjan bulunmuyor.');
  END IF;
  SELECT count(*) INTO v_dolu FROM basvurular WHERE seans = p_seans AND durum <> 'reddedildi';
  IF v_dolu >= v_kontenjan THEN
    RETURN jsonb_build_object('ok', false, 'mesaj', 'Bu seansın kontenjanı doldu. Lütfen başka bir seans seçin.');
  END IF;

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

REVOKE ALL ON FUNCTION public.basvuru_acilis() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.basvuru_kontenjan() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.basvuru_yap(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.basvuru_acilis() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.basvuru_kontenjan() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.basvuru_yap(text, text, text, text) TO anon, authenticated;
