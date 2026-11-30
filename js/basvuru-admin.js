// KTÜ GTOK - Kontenjan Başvuruları Yönetimi (Elenenler, Kontenjan Ayarı, Başvuru Onayı)
// Veriler Supabase'de: basvurular, engelliler tabloları + settings.basvuru_ayarlari
const BasvuruAdmin = {
  ayar: { acik: false, kontenjan: {} },
  basvurular: [],
  engelliler: [],
  filtre: 'bekliyor',

  esc(str) {
    return String(str == null ? '' : str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  },

  // SQL'deki gtok_normalize ile aynı
  normalize(t) {
    const map = { 'Ç': 'C', 'Ğ': 'G', 'İ': 'I', 'I': 'I', 'Ö': 'O', 'Ş': 'S', 'Ü': 'U', 'Â': 'A', 'Î': 'I', 'Û': 'U',
                  'ç': 'c', 'ğ': 'g', 'ı': 'i', 'ö': 'o', 'ş': 's', 'ü': 'u', 'â': 'a', 'î': 'i', 'û': 'u' };
    return String(t || '').replace(/[ÇĞİIÖŞÜÂÎÛçğıöşüâîû]/g, c => map[c]).toLowerCase()
      .replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
  },

  client() {
    return window.SupabaseDB ? window.SupabaseDB.getClient() : null;
  },

  formatTel(t) {
    const d = String(t || '');
    return d.length === 11 ? `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7, 9)} ${d.slice(9)}` : d;
  },

  // ─── Veri yükleme ──────────────────────────────────────────────────────────
  async load() {
    const root = document.getElementById('basvuru-admin-root');
    if (!root) return;
    const c = this.client();
    if (!c) { root.innerHTML = '<p style="color:#f43f5e;">Supabase bağlantısı kurulamadı.</p>'; return; }

    root.innerHTML = '<p style="color:#94a3b8;">Yükleniyor...</p>';
    const [ayarRes, bRes, eRes] = await Promise.all([
      c.from('settings').select('value').eq('key', 'basvuru_ayarlari').maybeSingle(),
      c.from('basvurular').select('*').order('created_at', { ascending: true }),
      c.from('engelliler').select('*').order('ad_soyad', { ascending: true })
    ]);

    if (bRes.error || eRes.error) {
      const msg = (bRes.error || eRes.error).message || '';
      root.innerHTML = `<div class="card"><p style="color:#f43f5e;">Başvuru tabloları okunamadı: ${this.esc(msg)}</p>
        <p style="color:#94a3b8;margin-top:0.5rem;">Supabase SQL Editor'de <b>supabase_basvuru.sql</b> dosyasının çalıştırıldığından ve giriş yapıldığından emin olun.</p></div>`;
      return;
    }

    this.ayar = (ayarRes.data && ayarRes.data.value) || { acik: false, kontenjan: {} };
    if (!this.ayar.kontenjan) this.ayar.kontenjan = {};
    this.basvurular = bRes.data || [];
    this.engelliler = eRes.data || [];
    this.render();
  },

  // ─── Devamsızlık analizi ───────────────────────────────────────────────────
  // Excel "Sporcu Devam Raporu" ile aynı mantık, HAFTA bazlı (Pazartesi-Pazar):
  //   * Grubun ders yaptığı haftalar = o gruptan en az bir yoklama kaydı olan haftalar.
  //     Hiç kaydı olmayan haftalar (tatil, ders yapılmayan hafta) sayılmaz.
  //   * Sporcu o hafta herhangi bir gün kaydı (Geldi / İzinli / Telafi) varsa katılmış sayılır.
  //   * Eksik = grubun ders yaptığı hafta sayısı − sporcunun katıldığı hafta sayısı.
  // Gün bazlı saymak hatalıydı: bir sporcunun başka gün telafiye gelmesi, o günü tüm grup için
  // "ders günü" yapıp herkese fazladan devamsızlık yazıyordu.
  haftaAnahtari(dateStr) {
    const d = new Date(dateStr + 'T00:00:00');
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // haftanın Pazartesi'si
    const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), g = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${g}`;
  },

  // Antrenörün işaretlediği tatil haftaları (Pazartesi tarihleri). Kulüp ayarlarında saklanır, buluta senkronlanır.
  // Kayıtlı ayar yoksa varsayılan: dönemin 4. ve 5. takvim haftası (bu dönem ders yapılmadı).
  tatilSeti() {
    const list = (Storage.getSettings() || {}).tatilHaftalari;
    if (Array.isArray(list)) return new Set(list);
    const ilk = Storage.getAttendance().reduce((m, a) => (a.date && (!m || a.date < m)) ? a.date : m, '');
    if (!ilk) return new Set();
    const d = new Date(this.haftaAnahtari(ilk) + 'T00:00:00');
    const key = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    const h4 = new Date(d); h4.setDate(d.getDate() + 21);
    const h5 = new Date(d); h5.setDate(d.getDate() + 28);
    return new Set([key(h4), key(h5)]);
  },

  analiz(baslangic) {
    const key = id => String(id || '').trim().toUpperCase();
    const tatil = this.tatilSeti();
    const students = Storage.getStudents();
    const byId = {};
    students.forEach(s => { byId[key(s.id)] = s; });

    const grupHaftalari = {};
    const grupHaftaSon = {};
    const sporcuHaftalari = {};
    Storage.getAttendance().forEach(a => {
      if (!a.date || (baslangic && a.date < baslangic)) return;
      const st = byId[key(a.studentId)];
      if (!st) return;
      const g = (st.session || '').trim();
      const h = this.haftaAnahtari(a.date);
      if (tatil.has(h)) return; // işaretli tatil haftası: içinde kayıt olsa bile sayılmaz
      (grupHaftalari[g] = grupHaftalari[g] || new Set()).add(h);
      // haftanın grup içindeki son ders tarihi (katılım tarihiyle karşılaştırmak için)
      grupHaftaSon[g + '|' + h] = (grupHaftaSon[g + '|' + h] || '') > a.date ? grupHaftaSon[g + '|' + h] : a.date;
      (sporcuHaftalari[key(st.id)] = sporcuHaftalari[key(st.id)] || new Set()).add(h);
    });

    return students.map(st => {
      const g = (st.session || '').trim();
      const katilim = Storage.getKatilimTarihi(st);
      // Sporcu kulübe katılmadan önce biten haftalar sayılmaz
      const haftalar = new Set([...(grupHaftalari[g] || new Set())].filter(h => !katilim || grupHaftaSon[g + '|' + h] >= katilim));
      const katildigi = sporcuHaftalari[key(st.id)] || new Set();
      let gelen = 0;
      katildigi.forEach(h => { if (haftalar.has(h)) gelen++; });
      return { st, yapilan: haftalar.size, gelen, eksik: haftalar.size - gelen };
    });
  },

  // ─── Arayüz ────────────────────────────────────────────────────────────────
  render() {
    const root = document.getElementById('basvuru-admin-root');
    if (!root) return;
    root.innerHTML = `
      ${this.renderAyarlar()}
      ${this.renderBasvurular()}
      ${this.renderAtilanlar()}
    `;
    this.renderAnaliz();
  },

  // Elenenler listesindeki kişileri seanslarına göre say (aynı kişinin farklı yazımları tek sayılır)
  elenenSayilari() {
    const key = id => String(id || '').trim().toUpperCase();
    const students = Storage.getStudents();
    const byId = {}, byName = {};
    students.forEach(st => { byId[key(st.id)] = st; byName[this.normalize(st.name)] = st; });

    const sayac = {};
    const sayilan = new Set();
    const eslesmeyen = [];
    this.engelliler.forEach(e => {
      const st = (e.student_id && byId[key(e.student_id)]) || byName[e.ad_norm || this.normalize(e.ad_soyad)];
      if (!st || !(st.session || '').trim()) { eslesmeyen.push(e.ad_soyad); return; }
      if (sayilan.has(key(st.id))) return; // alternatif yazım, kişi zaten sayıldı
      sayilan.add(key(st.id));
      const seans = st.session.trim();
      sayac[seans] = (sayac[seans] || 0) + 1;
    });
    return { sayac, eslesmeyen };
  },

  elenenlereGoreDoldur() {
    const { sayac, eslesmeyen } = this.elenenSayilari();
    let toplam = 0;
    document.querySelectorAll('.bv-kontenjan-input').forEach(inp => {
      const n = sayac[inp.dataset.seans] || 0;
      inp.value = n;
      toplam += n;
    });
    alert(`Kontenjanlar elenen sayısına göre dolduruldu (toplam ${toplam} yer).` +
      (eslesmeyen.length ? `\n\nSeansı bulunamayan: ${eslesmeyen.join(', ')}` : '') +
      `\n\nKalıcı olması için "Ayarları Kaydet"e basın.`);
  },

  renderAyarlar() {
    const sessions = Storage.getSessions();
    const elenen = this.elenenSayilari().sayac;
    const kayitliYok = Object.keys(this.ayar.kontenjan || {}).length === 0;
    const pad = n => String(n).padStart(2, '0');
    const acilisDate = this.ayar.acilis ? new Date(this.ayar.acilis) : null;
    const acilisInput = acilisDate
      ? `${acilisDate.getFullYear()}-${pad(acilisDate.getMonth() + 1)}-${pad(acilisDate.getDate())}T${pad(acilisDate.getHours())}:${pad(acilisDate.getMinutes())}`
      : '';
    const bekliyor = this.ayar.acik && acilisDate && acilisDate > new Date();
    const durumYazi = !this.ayar.acik ? 'Başvurular kapalı'
      : bekliyor ? `⏰ ${acilisDate.toLocaleString('tr-TR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}'da açılacak`
      : 'Başvurular AÇIK';
    const durumRenk = !this.ayar.acik ? '#94a3b8' : bekliyor ? '#fbbf24' : '#4ade80';
    const doluluk = {};
    this.basvurular.forEach(b => { if (b.durum !== 'reddedildi') doluluk[b.seans] = (doluluk[b.seans] || 0) + 1; });
    const link = location.origin + location.pathname.replace(/[^/]*$/, '') + '?basvuru';

    const rows = sessions.map(s => {
      // Henüz kontenjan kaydedilmediyse kutular elenen sayısıyla önceden doldurulur
      const k = kayitliYok ? (elenen[s.name] || 0) : (parseInt(this.ayar.kontenjan[s.name], 10) || 0);
      const d = doluluk[s.name] || 0;
      return `
        <tr>
          <td style="padding:0.45rem 0.5rem;color:#e2e8f0;">${this.esc(s.name)}</td>
          <td style="padding:0.45rem 0.5rem;"><input type="number" min="0" max="50" class="form-control bv-kontenjan-input"
            data-seans="${this.esc(s.name)}" value="${k}" style="width:80px;padding:0.35rem 0.5rem;"></td>
          <td style="padding:0.45rem 0.5rem;color:#f87171;">${elenen[s.name] || 0}</td>
          <td style="padding:0.45rem 0.5rem;color:#94a3b8;">${d} / ${k}</td>
        </tr>`;
    }).join('');

    return `
      <div class="card" style="margin-bottom:1.25rem;">
        <div class="card-header">
          <h2 class="card-title"><span class="icon">⚙️</span> Kontenjan Ayarları</h2>
          <label style="display:flex;align-items:center;gap:0.5rem;cursor:pointer;color:${durumRenk};font-weight:700;">
            <input type="checkbox" id="bv-acik" ${this.ayar.acik ? 'checked' : ''} style="width:18px;height:18px;">
            ${this.esc(durumYazi)}
          </label>
        </div>
        <div style="display:flex;gap:0.6rem;align-items:center;flex-wrap:wrap;margin-bottom:0.9rem;padding:0.7rem 0.8rem;background:rgba(255,255,255,0.02);border:1px solid var(--border-color);border-radius:var(--radius-md);">
          <label for="bv-acilis" style="color:#cbd5e1;font-size:0.88rem;font-weight:600;">⏰ Otomatik açılış:</label>
          <input type="datetime-local" id="bv-acilis" class="form-control" value="${acilisInput}" style="width:auto;padding:0.35rem 0.5rem;">
          <button class="btn btn-secondary" style="padding:0.3rem 0.7rem;font-size:0.8rem;" onclick="document.getElementById('bv-acilis').value=''">Temizle</button>
          <span style="color:#64748b;font-size:0.8rem;flex-basis:100%;">
            Saat girip kutuyu işaretleyerek kaydederseniz form o saatte kendiliğinden açılır; o zamana kadar sitede geri sayım görünür.
            Boş bırakırsanız kutu işaretlendiği anda açılır.
          </span>
        </div>
        <p style="color:#94a3b8;font-size:0.85rem;margin-bottom:0.75rem;">
          Her seans için açılacak boş yer sayısını girin. "Elenen" sütunu o seanstan elenen kişi sayısıdır.
          "Dolu" sütunu bekleyen + onaylanan başvuruları sayar; reddedilen başvurunun yeri tekrar açılır.
        </p>
        ${kayitliYok ? '<p style="color:#fbbf24;font-size:0.85rem;margin-bottom:0.75rem;">Kontenjanlar elenen sayısına göre önceden dolduruldu — henüz kaydedilmedi. Kontrol edip "Ayarları Kaydet"e basın.</p>' : ''}
        <div style="overflow-x:auto;">
          <table style="width:100%;border-collapse:collapse;font-size:0.9rem;">
            <thead><tr style="text-align:left;color:#94a3b8;font-size:0.8rem;">
              <th style="padding:0.4rem 0.5rem;">Seans</th><th style="padding:0.4rem 0.5rem;">Kontenjan</th><th style="padding:0.4rem 0.5rem;">Elenen</th><th style="padding:0.4rem 0.5rem;">Dolu</th>
            </tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        <div style="display:flex;gap:0.75rem;flex-wrap:wrap;align-items:center;margin-top:1rem;">
          <button class="btn btn-primary" onclick="BasvuruAdmin.ayarKaydet()">💾 Ayarları Kaydet</button>
          <button class="btn btn-secondary" onclick="BasvuruAdmin.elenenlereGoreDoldur()">🚫 Elenenlere Göre Doldur</button>
          <button class="btn btn-secondary" onclick="BasvuruAdmin.linkKopyala('${this.esc(link)}')">🔗 Başvuru Linkini Kopyala</button>
          <span style="color:#64748b;font-size:0.8rem;">${this.esc(link)}</span>
        </div>
      </div>`;
  },

  renderBasvurular() {
    const sayac = { bekliyor: 0, onaylandi: 0, reddedildi: 0 };
    this.basvurular.forEach(b => { sayac[b.durum] = (sayac[b.durum] || 0) + 1; });
    const liste = this.basvurular.filter(b => this.filtre === 'hepsi' || b.durum === this.filtre);

    const tab = (k, label) => `<button class="btn ${this.filtre === k ? 'btn-primary' : 'btn-secondary'}" style="padding:0.35rem 0.8rem;font-size:0.82rem;"
      onclick="BasvuruAdmin.filtre='${k}';BasvuruAdmin.render();">${label}</button>`;

    const durumRozet = {
      bekliyor: '<span style="color:#facc15;">⏳ Bekliyor</span>',
      onaylandi: '<span style="color:#4ade80;">✓ Onaylandı</span>',
      reddedildi: '<span style="color:#f87171;">✕ Reddedildi</span>'
    };

    const satirlar = liste.length === 0
      ? '<p style="color:#64748b;padding:0.75rem 0;">Bu filtrede başvuru yok.</p>'
      : liste.map(b => {
          const sira = this.basvurular.indexOf(b) + 1;
          const tarih = new Date(b.created_at).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
          const butonlar = b.durum === 'bekliyor'
            ? `<button class="btn btn-success" style="padding:0.3rem 0.7rem;font-size:0.8rem;" onclick="BasvuruAdmin.onayla(${b.id})">Onayla</button>
               <button class="btn btn-danger" style="padding:0.3rem 0.7rem;font-size:0.8rem;" onclick="BasvuruAdmin.durumDegistir(${b.id}, 'reddedildi')">Reddet</button>`
            : b.durum === 'reddedildi'
              ? `<button class="btn btn-secondary" style="padding:0.3rem 0.7rem;font-size:0.8rem;" onclick="BasvuruAdmin.durumDegistir(${b.id}, 'bekliyor')">Geri Al</button>`
              : `<span style="color:#64748b;font-size:0.8rem;">${this.esc(b.ogrenci_id || '')}</span>`;
          return `
            <div style="display:flex;flex-wrap:wrap;gap:0.5rem 1rem;align-items:center;justify-content:space-between;padding:0.7rem 0.5rem;border-bottom:1px solid rgba(255,255,255,0.05);">
              <div style="min-width:220px;flex:1;">
                <div style="color:#fff;font-weight:700;">${sira}. ${this.esc(b.ad_soyad)}</div>
                <div style="color:#94a3b8;font-size:0.8rem;">No: ${this.esc(b.ogrenci_no)} · ${this.esc(this.formatTel(b.telefon))} · ${tarih}</div>
                <div style="color:#cbd5e1;font-size:0.8rem;">${this.esc(b.seans)} · ${durumRozet[b.durum] || ''}</div>
                ${b.uyari ? `<div style="color:#fbbf24;font-size:0.8rem;margin-top:0.2rem;">⚠️ ${this.esc(b.uyari.replace('Atılanlar', 'Elenenler'))}</div>` : ''}
              </div>
              <div style="display:flex;gap:0.4rem;">${butonlar}</div>
            </div>`;
        }).join('');

    return `
      <div class="card" style="margin-bottom:1.25rem;">
        <div class="card-header">
          <h2 class="card-title"><span class="icon">📝</span> Başvurular</h2>
          <button class="btn btn-secondary" style="padding:0.35rem 0.8rem;font-size:0.82rem;" onclick="BasvuruAdmin.load()">↻ Yenile</button>
        </div>
        <div style="display:flex;gap:0.4rem;flex-wrap:wrap;margin-bottom:0.75rem;">
          ${tab('bekliyor', `Bekleyen (${sayac.bekliyor})`)}
          ${tab('onaylandi', `Onaylanan (${sayac.onaylandi})`)}
          ${tab('reddedildi', `Reddedilen (${sayac.reddedildi})`)}
          ${tab('hepsi', `Tümü (${this.basvurular.length})`)}
        </div>
        ${satirlar}
      </div>`;
  },

  renderAtilanlar() {
    const ilkTarih = Storage.getAttendance().reduce((m, a) => (!m || a.date < m) ? a.date : m, '');

    // Sistemin hesapladığı devamsızlık (tatil haftaları hariç) — listedeki sayıları doğrulamak için
    const sistem = {};
    this.analiz(ilkTarih).forEach(r => { sistem[String(r.st.id).trim().toUpperCase()] = r; });
    let dusukSayisi = 0;

    const kayitli = this.engelliler.map(e => {
      const r = e.student_id ? sistem[String(e.student_id).trim().toUpperCase()] : null;
      let kontrol = '';
      if (r) {
        const dusuk = r.eksik < 3;
        if (dusuk) dusukSayisi++;
        kontrol = `<span style="font-size:0.78rem;font-weight:700;color:${dusuk ? '#fbbf24' : '#f87171'};white-space:nowrap;"
          title="Grubun ders yaptığı ${r.yapilan} haftanın ${r.gelen} tanesine katıldı (tatil / ders olmayan haftalar hariç)">
          ${dusuk ? '⚠️ ' : ''}Sistem: ${r.eksik} eksik</span>`;
      }
      return `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:0.75rem;padding:0.4rem 0.5rem;border-bottom:1px solid rgba(255,255,255,0.05);">
        <span style="color:#e2e8f0;flex:1;">${this.esc(e.ad_soyad)} <span style="color:#64748b;font-size:0.78rem;">${this.esc([e.student_id, e.sebep].filter(Boolean).join(' · '))}</span></span>
        ${kontrol}
        <button class="btn btn-secondary" style="padding:0.25rem 0.6rem;font-size:0.78rem;" onclick="BasvuruAdmin.engelKaldir(${e.id})">Listeden çıkar</button>
      </div>`;
    }).join('') || '<p style="color:#64748b;padding:0.5rem 0;">Liste boş.</p>';

    const uyari = dusukSayisi > 0
      ? `<div style="background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.35);color:#fcd34d;border-radius:8px;padding:0.6rem 0.8rem;font-size:0.85rem;margin-bottom:0.75rem;">
           ⚠️ Listedeki ${dusukSayisi} kaydın sistemdeki devamsızlığı 3'ün altında (tatil haftaları hariç hesaplandı). Bu kişileri kontrol edin; yoklama eksik girilmiş olabilir.
         </div>`
      : '';

    return `
      <div class="card" style="margin-bottom:1.25rem;">
        <div class="card-header">
          <h2 class="card-title"><span class="icon">🚫</span> Elenenler Listesi (${this.engelliler.length})</h2>
        </div>
        <p style="color:#94a3b8;font-size:0.85rem;margin-bottom:0.75rem;">
          Bu listedeki isimler başvuru formundan geçemez. Benzer isimle gelen başvurular ⚠️ ile işaretlenir.
          Liste yalnızca bu panelden görülüp düzenlenebilir; kulüp sitesine ve başvuru formuna hiçbir zaman gönderilmez.
        </p>
        ${uyari}
        ${kayitli}

        <div style="display:flex;gap:0.5rem;margin-top:0.9rem;flex-wrap:wrap;">
          <input type="text" id="bv-manuel-ad" class="form-control" placeholder="Listede olmayan bir ismi elle ekle..." style="flex:1;min-width:200px;">
          <button class="btn btn-secondary" onclick="BasvuruAdmin.engelEkleManuel()">+ Ekle</button>
        </div>

        ${this.renderTatil()}

        <h3 style="color:#fff;font-size:1rem;margin:1.5rem 0 0.4rem;">Devamsızlık Analizi</h3>
        <p style="color:#94a3b8;font-size:0.82rem;margin-bottom:0.6rem;">
          Excel Sporcu Devam Raporu ile aynı hesap: grubun ders yaptığı haftalar ile sporcunun Geldi/İzinli/Telafi kaydı olan haftalar karşılaştırılır.
          Grubun hiç dersi olmayan haftalar (tatil, ders yapılmayan hafta) devamsızlık sayılmaz.
          3 ve üzeri eksiği olanlar otomatik işaretlenir — listeye eklemeden önce kontrol edin.
        </p>
        <div style="display:flex;gap:0.6rem;align-items:center;flex-wrap:wrap;margin-bottom:0.6rem;">
          <label style="color:#cbd5e1;font-size:0.85rem;">Dönem başlangıcı:</label>
          <input type="date" id="bv-baslangic" class="form-control" value="${this.esc(ilkTarih)}" style="width:auto;padding:0.35rem 0.5rem;" onchange="BasvuruAdmin.renderAnaliz()">
          <label style="color:#cbd5e1;font-size:0.85rem;">En az eksik:</label>
          <input type="number" id="bv-esik" class="form-control" value="3" min="1" style="width:70px;padding:0.35rem 0.5rem;" onchange="BasvuruAdmin.renderAnaliz()">
        </div>
        <div id="bv-analiz"></div>
        <button class="btn btn-danger" style="margin-top:0.75rem;" onclick="BasvuruAdmin.engelEkleSecili()">🚫 Seçilenleri Elenenler Listesine Ekle</button>
      </div>`;
  },

  renderAnaliz() {
    const el = document.getElementById('bv-analiz');
    if (!el) return;
    const baslangic = (document.getElementById('bv-baslangic') || {}).value || '';
    const esik = parseInt((document.getElementById('bv-esik') || {}).value, 10) || 3;
    const engelli = new Set(this.engelliler.map(e => e.ad_norm));

    const satirlar = this.analiz(baslangic)
      .filter(r => r.eksik >= esik && !engelli.has(this.normalize(r.st.name)))
      .sort((a, b) => b.eksik - a.eksik || (a.st.session || '').localeCompare(b.st.session || ''));

    if (satirlar.length === 0) {
      el.innerHTML = '<p style="color:#64748b;">Bu kritere uyan (ve henüz listede olmayan) sporcu yok.</p>';
      return;
    }
    el.innerHTML = `
      <div style="max-height:420px;overflow-y:auto;border:1px solid var(--border-color);border-radius:var(--radius-md);">
        ${satirlar.map(r => `
          <label style="display:flex;align-items:center;gap:0.6rem;padding:0.45rem 0.7rem;border-bottom:1px solid rgba(255,255,255,0.04);cursor:pointer;">
            <input type="checkbox" class="bv-analiz-cb" data-id="${this.esc(r.st.id)}" data-ad="${this.esc(r.st.name)}" checked style="width:16px;height:16px;">
            <span style="flex:1;color:#e2e8f0;">${this.esc(r.st.name)}
              <span style="color:#64748b;font-size:0.78rem;"> · ${this.esc(r.st.session || 'Seans yok')}</span></span>
            <span style="color:#f87171;font-weight:700;font-size:0.85rem;">${r.eksik} eksik</span>
            <span style="color:#64748b;font-size:0.78rem;" title="Katıldığı hafta / grubun ders yaptığı hafta">(${r.gelen}/${r.yapilan} hafta)</span>
          </label>`).join('')}
      </div>`;
  },

  // ─── İşlemler ──────────────────────────────────────────────────────────────
  renderTatil() {
    const att = Storage.getAttendance().filter(a => a.date);
    if (att.length === 0) return '';
    const tatil = this.tatilSeti();
    const sayim = {};
    att.forEach(a => { const h = this.haftaAnahtari(a.date); sayim[h] = (sayim[h] || 0) + 1; });

    const AY = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];
    const fmt = d => `${d.getDate()} ${AY[d.getMonth()]}`;
    const ilk = att.reduce((m, a) => (!m || a.date < m) ? a.date : m, '');
    const bugun = new Date(); const buHafta = this.haftaAnahtari(`${bugun.getFullYear()}-${String(bugun.getMonth() + 1).padStart(2, '0')}-${String(bugun.getDate()).padStart(2, '0')}`);
    const satirlar = [];
    const cursor = new Date(this.haftaAnahtari(ilk) + 'T00:00:00');
    for (let no = 1; no <= 60; no++) {
      const h = this.haftaAnahtari(`${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`);
      if (h > buHafta) break;
      const bitis = new Date(cursor); bitis.setDate(cursor.getDate() + 6);
      const n = sayim[h] || 0;
      const isaretli = tatil.has(h);
      satirlar.push(`
        <label style="display:flex;align-items:center;gap:0.6rem;padding:0.35rem 0.7rem;border-bottom:1px solid rgba(255,255,255,0.04);cursor:pointer;${isaretli ? 'background:rgba(251,191,36,0.07);' : ''}">
          <input type="checkbox" class="bv-tatil-cb" data-hafta="${h}" ${isaretli ? 'checked' : ''} style="width:16px;height:16px;">
          <span style="color:#e2e8f0;min-width:70px;font-weight:600;">${no}. hafta</span>
          <span style="color:#94a3b8;flex:1;">${fmt(cursor)} – ${fmt(bitis)}</span>
          <span style="color:${n === 0 ? '#64748b' : '#94a3b8'};font-size:0.8rem;">${n} yoklama kaydı</span>
          ${isaretli ? '<span style="color:#fbbf24;font-size:0.78rem;font-weight:700;">TATİL</span>' : ''}
        </label>`);
      cursor.setDate(cursor.getDate() + 7);
    }

    return `
        <h3 style="color:#fff;font-size:1rem;margin:1.5rem 0 0.4rem;">Tatil Haftaları</h3>
        <p style="color:#94a3b8;font-size:0.82rem;margin-bottom:0.6rem;">
          Ders yapılmayan haftaları işaretleyin. İşaretli haftalar <b>içinde yoklama kaydı olsa bile</b> devamsızlık analizinde
          ve Excel Sporcu Devam Raporu'nda sayılmaz. Hafta numaraları takvim haftasıdır (ilk yoklama haftası = 1. hafta).
        </p>
        <div style="max-height:300px;overflow-y:auto;border:1px solid var(--border-color);border-radius:var(--radius-md);">
          ${satirlar.join('')}
        </div>
        <button class="btn btn-secondary" style="margin-top:0.6rem;" onclick="BasvuruAdmin.tatilKaydet()">💾 Tatil Haftalarını Kaydet</button>`;
  },

  tatilKaydet() {
    const secili = [...document.querySelectorAll('.bv-tatil-cb:checked')].map(cb => cb.dataset.hafta).sort();
    const settings = { ...Storage.getSettings(), tatilHaftalari: secili };
    Storage.saveSettings(settings); // buluta da senkronlanır (club_settings)
    this.render();
    alert(secili.length ? `${secili.length} hafta tatil olarak kaydedildi. Analiz ve Excel raporu bu haftaları saymayacak.` : 'Tatil haftası işareti kaldırıldı.');
  },

  async ayarKaydet() {
    const kontenjan = {};
    document.querySelectorAll('.bv-kontenjan-input').forEach(inp => {
      const n = parseInt(inp.value, 10) || 0;
      if (n > 0) kontenjan[inp.dataset.seans] = n;
    });
    const acik = document.getElementById('bv-acik').checked;
    const acilisStr = (document.getElementById('bv-acilis') || {}).value || '';
    const acilis = acilisStr ? new Date(acilisStr).toISOString() : null; // yerel saat → ISO (UTC)
    const value = { acik, kontenjan, acilis };
    const { error } = await this.client().from('settings').upsert({ key: 'basvuru_ayarlari', value, updated_at: new Date().toISOString() });
    if (error) { alert('Kaydedilemedi: ' + error.message); return; }
    this.ayar = value;
    this.render();
    const ileride = acik && acilis && new Date(acilis) > new Date();
    alert(!acik ? 'Kaydedildi. Başvuru formu kapalı.'
      : ileride ? `Kaydedildi. Form ${new Date(acilis).toLocaleString('tr-TR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}'da kendiliğinden açılacak; o zamana kadar sitede geri sayım görünür.`
      : 'Kaydedildi. Başvuru formu açık.');
  },

  linkKopyala(link) {
    if (navigator.clipboard) navigator.clipboard.writeText(link).then(() => alert('Link kopyalandı:\n' + link));
    else prompt('Linki kopyalayın:', link);
  },

  async engelEkle(rows) {
    if (rows.length === 0) return;
    const payload = rows.map(r => ({ ad_soyad: r.ad, ad_norm: this.normalize(r.ad), student_id: r.id || null }))
      .filter(r => r.ad_norm);
    const { error } = await this.client().from('engelliler').upsert(payload, { onConflict: 'ad_norm', ignoreDuplicates: true });
    if (error) { alert('Eklenemedi: ' + error.message); return; }
    await this.load();
  },

  async engelEkleSecili() {
    const rows = [...document.querySelectorAll('.bv-analiz-cb:checked')].map(cb => ({ id: cb.dataset.id, ad: cb.dataset.ad }));
    if (rows.length === 0) { alert('Seçili sporcu yok.'); return; }
    if (!confirm(`${rows.length} sporcu elenenler listesine eklenecek. Bu kişiler başvuru formundan geçemeyecek. Devam edilsin mi?`)) return;
    await this.engelEkle(rows);
  },

  async engelEkleManuel() {
    const inp = document.getElementById('bv-manuel-ad');
    const ad = (inp.value || '').trim();
    if (this.normalize(ad).split(' ').length < 2) { alert('Ad ve soyadı birlikte yazın.'); return; }
    await this.engelEkle([{ ad }]);
  },

  async engelKaldir(id) {
    if (!confirm('Bu kişi elenenler listesinden çıkarılsın mı? Tekrar başvuru yapabilir hale gelir.')) return;
    const { error } = await this.client().from('engelliler').delete().eq('id', id);
    if (error) { alert('Silinemedi: ' + error.message); return; }
    await this.load();
  },

  async durumDegistir(id, durum) {
    if (durum === 'reddedildi' && !confirm('Başvuru reddedilsin mi? Yeri tekrar açılır.')) return;
    const { error } = await this.client().from('basvurular').update({ durum }).eq('id', id);
    if (error) { alert('Güncellenemedi: ' + error.message); return; }
    await this.load();
  },

  async onayla(id) {
    const b = this.basvurular.find(x => x.id === id);
    if (!b) return;
    const sess = Storage.getSessions().find(s => s.name === b.seans);
    if (!sess) { alert(`"${b.seans}" adlı seans bulunamadı. Seans adı değişmiş olabilir.`); return; }
    if (!confirm(`${b.ad_soyad} → ${b.seans}\nSporcu olarak kaydedilsin mi?`)) return;

    const students = Storage.getStudents();
    const maxNo = students.reduce((m, s) => {
      const mt = /^GTOK-(\d+)$/i.exec(String(s.id || '').trim());
      return mt ? Math.max(m, parseInt(mt[1], 10)) : m;
    }, 0);
    const no = maxNo + 1;
    const student = {
      id: 'GTOK-' + String(no).padStart(3, '0'),
      no,
      name: b.ad_soyad,
      group: sess.code || '',
      day: sess.day || '',
      time: `${sess.startTime || ''} - ${sess.endTime || ''}`,
      session: sess.name,
      category: 'Geleneksel Türk Okçuluğu',
      faculty: 'Karadeniz Teknik Üniversitesi',
      department: sess.name, // bulutta seans sütunu olmadığından diğer cihazlar seansı buradan okur
      location: sess.location || '',
      phone: b.telefon,
      role: '',
      notes: `Öğrenci No: ${b.ogrenci_no} · Kontenjan başvurusu (${new Date(b.created_at).toLocaleDateString('tr-TR')})`
    };

    const ok = await window.SupabaseDB.upsertStudent(student);
    if (!ok) { alert('Sporcu buluta kaydedilemedi. İnternet bağlantınızı kontrol edin.'); return; }
    Storage.saveStudents([...students, student], false);

    const { error } = await this.client().from('basvurular').update({ durum: 'onaylandi', ogrenci_id: student.id }).eq('id', id);
    if (error) alert('Sporcu eklendi ama başvuru durumu güncellenemedi: ' + error.message);
    if (typeof Storage.refreshActiveViews === 'function') Storage.refreshActiveViews();
    await this.load();
  }
};

window.BasvuruAdmin = BasvuruAdmin;
