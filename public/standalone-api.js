/**
 * Sola Barbershop — Hardened Client & Offline Preview API Adapter (Zero Hardcoded Secrets!)
 * - Primary Production Mode: Routes all `/api/*` requests directly to the secure Node.js/Express backend (`server.js`)
 *   with `credentials: 'same-origin'` so `HttpOnly; SameSite=Strict` session cookies work seamlessly.
 * - Offline / Static Preview Fallback: Uses isolated browser memory/localStorage ONLY — zero external cloud tokens,
 *   zero plaintext passwords, PBKDF2-SHA256 WebCrypto verification, brute-force lockout, and server-equivalent price calculation!
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'sola_local_demo_db_v6_clean';
  const origFetch = window.fetch.bind(window);
  let backendMode = null; // null = probe server, 'server' = Node backend active, 'offline_demo' = local sandbox preview

  const memStore = {};
  function safeGet(k) {
    try { return window.localStorage.getItem(k); } catch (_) { return memStore[k] || null; }
  }
  function safeSet(k, v) {
    memStore[k] = String(v);
    try { window.localStorage.setItem(k, String(v)); } catch (_) {}
  }

  function getMoroccoDate() {
    const now = new Date();
    const utc = now.getTime() + now.getTimezoneOffset() * 60000;
    return new Date(utc + 3600000);
  }

  function getTodayStr() {
    const ma = getMoroccoDate();
    return `${ma.getFullYear()}-${String(ma.getMonth() + 1).padStart(2, '0')}-${String(ma.getDate()).padStart(2, '0')}`;
  }

  function cleanText(val, maxLen = 100) {
    return String(val ?? '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
  }

  function randomHex(byteLen = 16) {
    const arr = new Uint8Array(byteLen);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(arr);
    } else {
      for (let i = 0; i < byteLen; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
  }

  async function pbkdf2Hex(password, saltHex) {
    const enc = new TextEncoder();
    if (window.crypto && window.crypto.subtle) {
      const keyMat = await window.crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
      const bits = await window.crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt: enc.encode(saltHex), iterations: 100000, hash: 'SHA-256' },
        keyMat,
        256
      );
      return Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, '0')).join('');
    }
    return '';
  }

  function getDefaultOfflineDB() {
    return {
      // No plaintext password or static token in browser bundle!
      adminUser: 'admin',
      adminSalt: 'sola_demo_kdf_v6',
      adminVerifierHash: '', // Initialized lazily only if offline demo mode is used
      sessions: [],
      loginAttempts: [],
      settings: {
        salonName: 'SOLA BARBERSHOP',
        phoneDisplay: '+212 715-962484',
        whatsappNumber: '212715962484',
        instagramUrl: 'https://www.instagram.com/barbershopsola',
        instagramHandle: '@barbershopsola',
        mapCoords: '35.758891,-5.848048',
        baseHistoricalClients: 0,
        bookingEnabled: true,
        telegramEnabled: false,
        blockedDates: [],
        adsTxtContent: 'google.com, pub-0000000000000000, DIRECT, f08c47fec0942fa0',
        adsenseClientId: '',
        googleSiteVerification: '',
        heroBadgeAr: 'طنجة • الفخامة في أدق التفاصيل',
        heroTitleStartAr: 'أسلوبك يبدأ من',
        heroSubtitleAr: 'تجربة حلاقة وعناية رجالية استثنائية تجمع بين الحرفية العالية، الأجواء الراقية، والحجز الفوري بالوقت الحقيقي.',
        storeTitleAr: 'متجر منتوجات Sola Barbershop',
        storeSubtitleAr: 'منتوجات أصلية مختارة بعناية للحفاظ على أناقة شعرك، لحيتك، وبشرتك كل يوم في المنزل.',
        heroImage: 'hero-salon.jpg',
        vibeCards: [
          { image: 'hero-salon.jpg', titleAr: 'تصميم ملكي فاخر', descAr: 'ديكور عصري بلمسات ذهبية وكراسي حلاقة مريحة تمنحك الاسترخاء التام.' },
          { image: 'vibe-1.jpg', titleAr: 'دقة واحترافية عالية', descAr: 'أحدث معدات الحلاقة والتدريج مع تعقيم كامل للأدوات قبل كل زبون.' },
          { image: 'vibe-2.jpg', titleAr: 'طقوس الفوطة الساخنة', descAr: 'عناية كلاسيكية باللحية بالبخار والزيوت المغربية الطبيعية المهدئة.' },
          { image: 'vibe-3.jpg', titleAr: 'تنظيف وعناية بالبشرة', descAr: 'أجهزة بخار وأقنعة نقية لتجديد نضارة الوجه وإزالة الإرهاق.' }
        ],
        faqItems: [
          { qAr: 'كيف أؤكد موعدي عند الوصول إلى الصالون؟', aAr: 'بمجرد تسجيل حجزك في الموقع تنبثق لك بطاقة تذكرة الحجز وبها رقم الموعد. فقط التقط لها لقطة شاشة (Screenshot) وأظهرها للحلاق عند وصولك.' },
          { qAr: 'هل يمكنني اختيار أكثر من خدمة في حجز واحد؟', aAr: 'نعم بالتأكيد! يمكنك جمع حلاقة الرأس، حلاقة اللحية، تنظيف البشرة، التعديل، أو بروتين الشعر في نفس الحجز وسيحسب الموقع السعر تلقائياً.' }
        ],
        workingHours: [
          { key: 'mon', dayAr: 'الإثنين', dayFr: 'Lundi', dayMa: 'Tnin', hoursAr: '11:00 صباحاً — 10:00 ليلاً', hoursFr: '11h00 — 22h00', hoursMa: '11:00 Sba7 — 22:00 Lil', isOpen: true },
          { key: 'tue', dayAr: 'الثلاثاء', dayFr: 'Mardi', dayMa: 'Tlat', hoursAr: '11:00 صباحاً — 10:00 ليلاً', hoursFr: '11h00 — 22h00', hoursMa: '11:00 Sba7 — 22:00 Lil', isOpen: true },
          { key: 'wed', dayAr: 'الأربعاء', dayFr: 'Mercredi', dayMa: 'Larb3', hoursAr: '11:00 صباحاً — 10:00 ليلاً', hoursFr: '11h00 — 22h00', hoursMa: '11:00 Sba7 — 22:00 Lil', isOpen: true },
          { key: 'thu', dayAr: 'الخميس', dayFr: 'Jeudi', dayMa: 'Lkhmis', hoursAr: '11:00 صباحاً — 10:00 ليلاً', hoursFr: '11h00 — 22h00', hoursMa: '11:00 Sba7 — 22:00 Lil', isOpen: true },
          { key: 'fri', dayAr: 'الجمعة', dayFr: 'Vendredi', dayMa: 'Jem3a', hoursAr: '11:00 صباحاً — 10:00 ليلاً', hoursFr: '11h00 — 22h00', hoursMa: '11:00 Sba7 — 22:00 Lil', isOpen: true },
          { key: 'sat', dayAr: 'الثلاثاء', dayFr: 'Samedi', dayMa: 'Sebt', hoursAr: '11:00 صباحاً — 10:00 ليلاً', hoursFr: '11h00 — 22h00', hoursMa: '11:00 Sba7 — 22:00 Lil', isOpen: true },
          { key: 'sun', dayAr: 'الأحد', dayFr: 'Dimanche', dayMa: 'L7ed', hoursAr: '11:00 صباحاً — 10:00 ليلاً', hoursFr: '11h00 — 22h00', hoursMa: '11:00 Sba7 — 22:00 Lil', isOpen: true }
        ]
      },
      services: [
        { id: 'haircut', icon: '✂️', price: 70, durationMin: 35, active: true, nameAr: 'حلاقة رأس', nameFr: 'Coupe de Cheveux', nameMa: '7sana d Ras', descAr: 'قص وتدريج احترافي يناسب ملامح وجهك مع غسيل وتصفيف عصري', descFr: 'Coupe sur mesure, dégradé de précision, shampoing relaxant et coiffage', descMa: 'Dégradé wla coupe 3la 7sab wejhek m3a ghsil d cha3r w brushing pro' },
        { id: 'beard', icon: '🪒', price: 45, durationMin: 30, active: true, nameAr: 'حلاقة لحية', nameFr: 'Taille de Barbe', nameMa: '7sana d L7ya', descAr: 'تحديد وتنعيم اللحية بالبخار الدافئ والفوطة الساخنة وزيوت طبيعية', descFr: 'Traçage précis au rasoir, serviette chaude à la vapeur et huile nourrissante', descMa: 'T7did w traçage m9ad b lmos, fouta skhouna b lbokhar w zit tabi3i' },
        { id: 'facial', icon: '✨', price: 90, durationMin: 40, active: true, nameAr: 'تنظيف بشرة', nameFr: 'Soin du Visage', nameMa: 'Tandif Lbachra', descAr: 'تنظيف عميق بالبخار، إزالة الرؤوس السوداء، قناع الفحم وترطيب منعش', descFr: 'Nettoyage profond vapeur, extraction points noirs, masque charbon & hydratation', descMa: 'Nettoyage 3ami9 b lbokhar, t7yad les points noirs, masque k7el w tartib' },
        { id: 'trim', icon: '📐', price: 40, durationMin: 30, active: true, nameAr: 'تعديل وتحديد', nameFr: 'Contours & Finition', nameMa: 'Ta3dil & Traçage', descAr: 'تعديل دقيق لأطراف الشعر واللحية وترتيب المظهر السريع بأعلى إتقان', descFr: 'Retouche rapide et nette des contours cheveux et barbe pour un look impeccable', descMa: 'Ta3dil khfif w m9ad l jnab cha3r w l7ya bach tb9a dayman n9i w frais' },
        { id: 'protein', icon: '💎', price: 250, durationMin: 45, active: true, nameAr: 'بروتين الشعر', nameFr: 'Protéine Capillaire', nameMa: 'Protéine d Cha3r', descAr: 'جلسة معالجة وتنعيم وتغذية الشعر بالبروتين الأصلي للمعان وانسيابية تدوم', descFr: 'Soin lissant et réparateur intense à la protéine pour des cheveux souples et brillants', descMa: 'Soin d protéine asli kayrطب cha3r w kay3tih lam3an w rtoubiya katdoum' }
      ],
      products: [
        { id: 'p_pomade', price: 120, stock: 25, active: true, image: './images/prod-pomade.jpg', tagAr: 'الأكثر مبيعاً', tagFr: 'Best-Seller', tagMa: 'Top Mabi3at', nameAr: 'واكس وبوماد Sola المطفي (Matte Clay)', nameFr: 'Cire Coiffante Matte Clay Sola', nameMa: 'Cire & Pomade Matte Clay Sola', descAr: 'ثبات قوي ومظهر طبيعي غير لامع يدوم طوال اليوم برائحة رجالية فاخرة.', descFr: 'Fixation forte et fini mat naturel longue durée au parfum masculin raffiné.', descMa: 'Katched cha3r mzyan بلا لمعان زايد وبريحة رجالية واعرة كتبقى النهار كامل.' },
        { id: 'p_beardoil', price: 140, stock: 18, active: true, image: './images/prod-beardoil.jpg', tagAr: 'طبيعي 100%', tagFr: '100% Argan Pur', tagMa: '100% Tabi3i', nameAr: 'زيت الأركان المغربي الملكي للحية', nameFr: 'Huile à Barbe Royale à l’Argan', nameMa: 'Zit Argan Malaki l L7ya', descAr: 'ينعم اللحية، يمنع الحكة والتقصف، ويمنحها لمعاناً صحياً وعطراً خشبياً دافئاً.', descFr: 'Adoucit, nourrit en profondeur et parfume délicatement votre barbe.', descMa: 'Kayrteb l7ya, kay7iyed l7ekka w kay3tiha ri7a w mander n9i بزاف.' },
        { id: 'p_protein', price: 190, stock: 12, active: true, image: './images/prod-protein.jpg', tagAr: 'عناية احترافية', tagFr: 'Soin Pro', tagMa: '3inaya Pro', nameAr: 'سيروم البروتين والكيراتين المغذي للشعر', nameFr: 'Sérum Capillaire Protéine & Kératine', nameMa: 'Sérum Protéine & Kératine d Cha3r', descAr: 'يحافظ على نتائج جلسة البروتين ويحمي الشعر من الجفاف والحرارة.', descFr: 'Prolonge l’effet du soin protéine, protège et fait briller les cheveux.', descMa: 'Kay7afed 3la cha3rek men ba3d lprotéine w kay7mih men chmch w nchoufiya.' },
        { id: 'p_scrub', price: 110, stock: 20, active: true, image: './images/prod-facescrub.jpg', tagAr: 'نضارة الوجه', tagFr: 'Purifiant', tagMa: 'Safa2 Lwejh', nameAr: 'غسول ومقشر الفحم النشط للبشرة', nameFr: 'Nettoyant & Gommage Visage au Charbon', nameMa: 'Ghasoul w Gommage d Lfa7m l Lbachra', descAr: 'ينظف المسام بعمق ويزيل الدهون الزائدة والرؤوس السوداء لبشرة صافية.', descFr: 'Désincruste les pores, élimine l’excès de sébum et ravive le teint.', descMa: 'Kayn9i lmasam men l3om9 w kay7iyed les points noirs w dhouniyat.' },
        { id: 'p_pack', price: 480, stock: 10, active: true, image: './images/products-collection.jpg', tagAr: 'توفير خاص VIP', tagFr: 'Pack VIP', tagMa: 'Pack VIP', nameAr: 'المجموعة الكاملة للعناية الرجالية (4 منتوجات)', nameFr: 'Coffret Complet Sola Grooming (4 Produits)', nameMa: 'Pack Kamel Sola Grooming (4 Mantoujat)', descAr: 'احصل على البوماد + زيت اللحية + سيروم البروتين + غسول الفحم بسعر تفضيلي.', descFr: 'Cire Matte + Huile Barbe + Sérum Protéine + Soin Charbon à tarif avantageux.', descMa: 'Khod Cire + Zit L7ya + Sérum Protéine + Ghasoul Lfa7m b taman mna9ess!' }
      ],
      bookings: [],
      orders: []
    };
  }

  function loadOfflineDB() {
    const def = getDefaultOfflineDB();
    try {
      const raw = safeGet(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return { ...def, ...parsed, settings: { ...def.settings, ...(parsed.settings || {}) } };
      }
    } catch (_) {}
    saveOfflineDB(def);
    return def;
  }

  function saveOfflineDB(db) {
    safeSet(STORAGE_KEY, JSON.stringify(db));
  }

  function jsonRes(obj, status = 200) {
    return new Response(JSON.stringify(obj), {
      status,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  function toSafeBooking(bk) {
    const digits = String(bk.phone || '').replace(/\D/g, '');
    return {
      ...bk,
      phone: digits.length >= 4 ? `******${digits.slice(-4)}` : '****'
    };
  }

  async function handleOfflineDemoApi(urlStr, options = {}) {
    const base = window.location.origin && window.location.origin !== 'null' ? window.location.origin : 'http://sola.local';
    const u = new URL(urlStr, base);
    const path = u.pathname.replace(/^.*\/api\//, '/api/');
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : {};
    const db = loadOfflineDB();
    const today = getTodayStr();

    if (path === '/api/public-config' && method === 'GET') {
      return jsonRes({
        settings: db.settings,
        services: db.services.filter(s => s.active !== false),
        products: db.products.filter(p => p.active !== false)
      });
    }

    if (path === '/api/state' && method === 'GET') {
      const dt = u.searchParams.get('date') || today;
      const nonCancelled = db.bookings.filter(b => b.status !== 'cancelled');
      const confirmedOnDate = db.bookings.filter(b => b.status === 'confirmed' && b.date === dt);
      return jsonRes({
        totalClientsBooked: (Number(db.settings.baseHistoricalClients) || 0) + nonCancelled.length,
        todayBookingsCount: nonCancelled.filter(b => b.date === today).length,
        bookingEnabled: db.settings.bookingEnabled !== false,
        isBlockedDate: (db.settings.blockedDates || []).includes(dt),
        bookedSlots: (db.settings.blockedDates || []).includes(dt) ? ['ALL_BLOCKED'] : confirmedOnDate.map(b => b.time),
        confirmedTimesOnDate: confirmedOnDate.map(b => b.time)
      });
    }

    if (path === '/api/bookings' && method === 'POST') {
      const name = cleanText(body.name, 60);
      const phone = cleanText(body.phone, 24);
      const services = Array.isArray(body.services) ? body.services : [];
      if (!name || !phone || !services.length || !body.date || !body.time) {
        return jsonRes({ error: 'INVALID_INPUT' }, 400);
      }
      if (db.bookings.some(b => b.status === 'confirmed' && b.date === body.date && b.time === body.time)) {
        return jsonRes({ error: 'SLOT_ALREADY_BOOKED' }, 409);
      }
      // Server-equivalent price computation from catalog
      const srvMap = new Map(db.services.filter(s => s.active !== false).map(s => [s.id, s]));
      let calcPrice = 0;
      let calcDur = 0;
      for (const sid of services) {
        const s = srvMap.get(sid);
        if (!s) return jsonRes({ error: 'INVALID_SERVICE' }, 400);
        calcPrice += Number(s.price) || 0;
        calcDur += Number(s.durationMin) || 35;
      }
      const code = 'SOLA-' + randomHex(4).toUpperCase();
      const bk = {
        id: 'bk_' + randomHex(6),
        code,
        name,
        phone,
        services,
        date: cleanText(body.date, 10),
        time: cleanText(body.time, 5),
        totalPrice: calcPrice,
        totalDuration: calcDur,
        peopleAhead: 0,
        status: 'confirmed',
        createdAt: new Date().toISOString()
      };
      db.bookings.push(bk);
      saveOfflineDB(db);
      return jsonRes({ booking: bk, peopleAhead: 0, totalClientsBooked: db.bookings.length }, 201);
    }

    if (path === '/api/bookings/lookup' && method === 'GET') {
      const q = cleanText(u.searchParams.get('q'), 30).toUpperCase();
      if (!q.startsWith('SOLA-')) return jsonRes({ bookings: [] });
      return jsonRes({
        bookings: db.bookings.filter(b => b.status === 'confirmed' && b.code.toUpperCase() === q).map(toSafeBooking)
      });
    }

    if (path === '/api/bookings/status' && method === 'GET') {
      const code = cleanText(u.searchParams.get('code'), 30).toUpperCase();
      const bk = db.bookings.find(b => code && b.code.toUpperCase() === code);
      if (!bk) return jsonRes({ error: 'NOT_FOUND' }, 404);
      return jsonRes({ booking: toSafeBooking(bk) });
    }

    if (path === '/api/bookings/cancel' && method === 'POST') {
      const code = cleanText(body.code, 30).toUpperCase();
      const target = db.bookings.find(b => b.status === 'confirmed' && code && b.code.toUpperCase() === code);
      if (!target) return jsonRes({ error: 'NOT_FOUND' }, 404);
      target.status = 'cancelled';
      saveOfflineDB(db);
      return jsonRes({ success: true, cancelledBooking: toSafeBooking(target) });
    }

    if (path === '/api/orders' && method === 'POST') {
      const rawItems = Array.isArray(body.items) ? body.items : [];
      if (!rawItems.length) return jsonRes({ error: 'EMPTY_CART' }, 400);
      const verifiedItems = [];
      let total = 0;
      for (const it of rawItems) {
        const qty = Number(it && it.qty);
        if (!Number.isInteger(qty) || qty < 1) return jsonRes({ error: 'INVALID_QTY' }, 400);
        const p = db.products.find(x => x.id === it.id && x.active !== false);
        if (!p) return jsonRes({ error: 'INVALID_PRODUCT' }, 400);
        verifiedItems.push({ id: p.id, name: p.nameAr, price: Number(p.price), qty });
        total += Number(p.price) * qty;
      }
      const ord = {
        id: 'ord_' + randomHex(6),
        orderCode: 'ORD-' + randomHex(4).toUpperCase(),
        customerName: cleanText(body.customerName || 'زبون المتجر', 60),
        customerPhone: cleanText(body.customerPhone, 24),
        items: verifiedItems,
        totalAmount: total,
        status: 'pending',
        createdAt: new Date().toISOString()
      };
      db.orders.push(ord);
      saveOfflineDB(db);
      return jsonRes({ success: true, order: ord }, 201);
    }

    if (path === '/api/admin/login' && method === 'POST') {
      const now = Date.now();
      db.loginAttempts = (db.loginAttempts || []).filter(t => now - t < 15 * 60 * 1000);
      if (db.loginAttempts.length >= 5) return jsonRes({ error: 'TOO_MANY_REQUESTS' }, 429);

      if (!db.adminVerifierHash) {
        return jsonRes({ error: 'OFFLINE_ADMIN_REQUIRES_SERVER_MODE' }, 403);
      }
      const candidate = await pbkdf2Hex(String(body.password || ''), db.adminSalt);
      if (cleanText(body.username, 40).toLowerCase() !== db.adminUser.toLowerCase() || candidate !== db.adminVerifierHash) {
        db.loginAttempts.push(now);
        saveOfflineDB(db);
        return jsonRes({ error: 'INVALID_CREDENTIALS' }, 401);
      }
      const csrfToken = randomHex(16);
      const token = randomHex(24);
      db.sessions = [{ token, csrfToken, expiresAt: now + 8 * 3600 * 1000 }];
      saveOfflineDB(db);
      return jsonRes({ success: true, token, csrfToken, username: db.adminUser });
    }

    return jsonRes({ error: 'SERVER_REQUIRED' }, 401);
  }

  window.resolveSolaCloudImg = async function (rawRef) {
    return rawRef ? String(rawRef).trim() : '';
  };

  window.fetch = async function (input, init = {}) {
    const urlStr = typeof input === 'string' ? input : input.url;
    if (!urlStr.includes('/api/')) {
      return origFetch(input, init);
    }

    const reqInit = { credentials: 'same-origin', ...init };
    if (backendMode === 'offline_demo') {
      return handleOfflineDemoApi(urlStr, reqInit);
    }

    try {
      const res = await origFetch(input, reqInit);
      const ct = res.headers.get('content-type') || '';
      if (res.status === 404 && !ct.includes('application/json')) {
        backendMode = 'offline_demo';
        return handleOfflineDemoApi(urlStr, reqInit);
      }
      backendMode = 'server';
      return res;
    } catch (_) {
      backendMode = 'offline_demo';
      return handleOfflineDemoApi(urlStr, reqInit);
    }
  };
})();
