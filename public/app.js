(function () {
  'use strict';

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let WHATSAPP_NUMBER = '212715962484';

  const VIBE_IMAGES = [
    'hero-salon.jpg',
    'vibe-1.jpg',
    'vibe-2.jpg',
    'vibe-3.jpg'
  ];

  // Resolve any image path through bundled window.SOLA_IMAGES first so images NEVER fail on GitHub Pages!
  function resolveImg(rawPath) {
    if (!rawPath) return '';
    const str = String(rawPath).trim();
    if (str.startsWith('data:image/')) return str;
    if (str.startsWith('tgimg:')) {
      const p = str.slice(6);
      try {
        const cached = localStorage.getItem('sola_img_cache_' + p);
        if (cached) return cached;
      } catch (_) {}
      return resolveImg('prod-pomade.jpg');
    }
    const baseName = str.split('?')[0].split('#')[0].split('/').pop();
    if (window.SOLA_IMAGES && baseName && window.SOLA_IMAGES[baseName]) {
      return window.SOLA_IMAGES[baseName];
    }
    if (str.startsWith('/images/')) return '.' + str;
    return str;
  }

  function bindCloudImgElement(imgEl, rawPath) {
    if (!imgEl || !rawPath) return;
    imgEl.src = resolveImg(rawPath);
    if (String(rawPath).startsWith('tgimg:') && typeof window.resolveSolaCloudImg === 'function') {
      window.resolveSolaCloudImg(rawPath).then(realSrc => {
        if (realSrc) imgEl.src = realSrc;
      });
    }
  }

  // Normalize Eastern Arabic / Persian digits (٠-٩ / ۰-۹) to standard ASCII 0-9
  function toAsciiDigits(val) {
    return String(val || '')
      .replace(/[٠-٩]/g, ch => String(ch.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, ch => String(ch.charCodeAt(0) - 0x06f0));
  }

  // Application State
  const state = {
    lang: localStorage.getItem('sola_lang') || 'ar',
    catalogServices: [],
    catalogProducts: [],
    siteSettings: null,
    selectedServices: ['haircut'],
    wizardStep: 1, // 1..4 Luxury Wizard Stage
    selectedDateStr: '', // YYYY-MM-DD
    selectedTimeStr: '', // HH:MM
    bookedSlotsForDate: [],
    confirmedTimesOnDate: [],
    isBlockedDate: false,
    totalClientsBooked: 0,
    todayBookingsCount: 0,
    cart: JSON.parse(localStorage.getItem('sola_cart') || '[]'),
    lastConfirmedBooking: null,
    // Phone video state
    videoPlaying: true,
    videoScene: 0,
    videoProgress: 0
  };

  function getMoroccoNow() {
    const now = new Date();
    const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
    return new Date(utcMs + 3600000);
  }

  function formatYMD(d) {
    const dt = d instanceof Date && !isNaN(d.getTime()) ? d : getMoroccoNow();
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function parseYMD(ymd) {
    const clean = toAsciiDigits(ymd);
    const match = clean.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (match) {
      const y = parseInt(match[1], 10);
      const m = parseInt(match[2], 10);
      const d = parseInt(match[3], 10);
      const dt = new Date(y, m - 1, d);
      if (!isNaN(dt.getTime())) return dt;
    }
    const fallback = getMoroccoNow();
    return new Date(fallback.getFullYear(), fallback.getMonth(), fallback.getDate());
  }

  function t(path) {
    const dictObj = window.SOLA_I18N[state.lang] || window.SOLA_I18N.ar;
    return path.split('.').reduce((acc, k) => (acc && acc[k] !== undefined ? acc[k] : ''), dictObj);
  }

  function dict() {
    return window.SOLA_I18N[state.lang] || window.SOLA_I18N.ar;
  }

  function locField(obj, prefix) {
    if (!obj) return '';
    if (state.lang === 'ar') return obj[prefix + 'Ar'] || obj[prefix + 'Fr'] || '';
    if (state.lang === 'fr') return obj[prefix + 'Fr'] || obj[prefix + 'Ar'] || '';
    return obj[prefix + 'Ma'] || obj[prefix + 'Fr'] || obj[prefix + 'Ar'] || '';
  }

  function getActiveServices() {
    if (state.catalogServices && state.catalogServices.length > 0) {
      return state.catalogServices;
    }
    const d = dict();
    const icons = { haircut: '✂️', beard: '🪒', facial: '✨', trim: '📐', protein: '💎' };
    return Object.keys(d.services).map(id => ({
      id,
      icon: icons[id] || '💈',
      price: d.services[id].price,
      durationMin: parseInt(toAsciiDigits(d.services[id].duration), 10) || 35,
      nameAr: window.SOLA_I18N.ar.services[id].name,
      nameFr: window.SOLA_I18N.fr.services[id].name,
      nameMa: window.SOLA_I18N.ma.services[id].name,
      descAr: window.SOLA_I18N.ar.services[id].desc,
      descFr: window.SOLA_I18N.fr.services[id].desc,
      descMa: window.SOLA_I18N.ma.services[id].desc
    }));
  }

  function getServiceById(id) {
    return getActiveServices().find(s => s.id === id);
  }

  function getServiceName(id) {
    const srv = getServiceById(id);
    if (srv) return locField(srv, 'name');
    const d = dict();
    return d.services[id] ? d.services[id].name : id;
  }

  function getActiveProducts() {
    if (state.catalogProducts && state.catalogProducts.length > 0) {
      return state.catalogProducts;
    }
    const arP = window.SOLA_I18N.ar.store.products;
    const frP = window.SOLA_I18N.fr.store.products;
    const maP = window.SOLA_I18N.ma.store.products;
    return arP.map((p, i) => ({
      id: p.id,
      price: p.price,
      image: p.image,
      tagAr: p.tag,
      tagFr: frP[i]?.tag || p.tag,
      tagMa: maP[i]?.tag || p.tag,
      nameAr: p.name,
      nameFr: frP[i]?.name || p.name,
      nameMa: maP[i]?.name || p.name,
      descAr: p.desc,
      descFr: frP[i]?.desc || p.desc,
      descMa: maP[i]?.desc || p.desc
    }));
  }

  function showToast(message) {
    const el = document.getElementById('toastMsg');
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => {
      el.hidden = true;
    }, 2800);
  }

  // Switch active stage (1..4) in the Luxury Booking Wizard Card
  function goToWizardStep(stepNum, shouldScrollCard = false) {
    const step = Math.max(1, Math.min(4, Number(stepNum) || 1));
    const d = dict();

    if (step > 1 && state.selectedServices.length === 0) {
      showBookingError(d.booking.errors.selectService);
      return;
    }

    hideBookingError();
    state.wizardStep = step;

    for (let i = 1; i <= 4; i++) {
      const pane = document.getElementById(`wizardPane${i}`);
      if (pane) {
        const isCurrent = i === step;
        pane.hidden = !isCurrent;
        pane.classList.toggle('active', isCurrent);
      }
    }

    // Update 4 horizontal segmented bars
    document.querySelectorAll('#wizardSegBars .wiz-seg').forEach((seg, idx) => {
      const segStep = idx + 1;
      seg.classList.toggle('active', segStep === step);
      seg.classList.toggle('done', segStep < step);
    });

    // Update stage title & fraction pill (e.g. 1 / 4)
    const stageTitles = {
      1: d.booking.wizardStep1Title || d.booking.step1,
      2: d.booking.wizardStep2Title || d.booking.step2,
      3: d.booking.wizardStep3Title || d.booking.step3,
      4: d.booking.wizardStep4Title || d.booking.step4
    };
    const titleEl = document.getElementById('wizardStageTitle');
    if (titleEl) titleEl.textContent = stageTitles[step] || '';

    const fracEl = document.getElementById('wizardStepFraction');
    if (fracEl) {
      fracEl.textContent = state.lang === 'ar' ? `4 / ${step}` : `${step} / 4`;
    }

    // Update Prev / Next / Confirm buttons visibility
    const prevBtn = document.getElementById('wizardPrevBtn');
    const nextBtn = document.getElementById('wizardNextBtn');
    const confirmBtn = document.getElementById('confirmBookingBtn');
    const hintWrap = document.getElementById('wizScreenshotHintWrap');

    if (prevBtn) prevBtn.hidden = step === 1;
    if (nextBtn) {
      nextBtn.hidden = step === 4;
      nextBtn.disabled = step === 1 && state.selectedServices.length === 0;
    }
    if (confirmBtn) confirmBtn.hidden = step !== 4;
    if (hintWrap) hintWrap.hidden = step !== 4;

    if (step === 3) {
      const chosenDayStep3 = document.getElementById('wizChosenDayInStep3');
      if (chosenDayStep3) {
        chosenDayStep3.textContent = `📅 ${formatReadableDate(state.selectedDateStr)}`;
      }
    }

    if (shouldScrollCard) {
      const card = document.getElementById('bookingWizardCard');
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }

  function getUpcomingDays(count = 14) {
    const base = getMoroccoNow();
    const days = [];
    for (let i = 0; i < count; i++) {
      const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i);
      days.push({
        ymd: formatYMD(dt),
        dayNum: String(dt.getDate()).padStart(2, '0'),
        weekdayIdx: dt.getDay(),
        monthIdx: dt.getMonth(),
        year: dt.getFullYear(),
        isToday: i === 0,
        isTomorrow: i === 1
      });
    }
    return days;
  }

  // Open 7 days a week from 11:00 AM to 10:00 PM (last appointment slot 21:30 so 30 min finishes by 22:00)
  function getSlotsForDate(ymd) {
    parseYMD(ymd); // validate
    const slots = [];
    for (let hour = 11; hour <= 21; hour++) {
      for (const min of [0, 30]) {
        const hh = String(hour).padStart(2, '0');
        const mm = String(min).padStart(2, '0');
        slots.push(`${hh}:${mm}`);
      }
    }
    return slots;
  }

  function slotToMinutes(slotStr) {
    const clean = toAsciiDigits(slotStr);
    const [hh, mm] = clean.split(':').map(Number);
    return (hh || 0) * 60 + (mm || 0);
  }

  function isSlotInPast(ymd, slotStr) {
    const nowMa = getMoroccoNow();
    const todayStr = formatYMD(nowMa);
    if (ymd !== todayStr) return false;
    const slotMinutes = slotToMinutes(slotStr);
    const nowMinutes = nowMa.getHours() * 60 + nowMa.getMinutes();
    return slotMinutes <= nowMinutes + 5;
  }

  // Compute REAL number of booked clients ahead of the user on the selected date before the selected slot
  function computePeopleAhead(ymd, slotStr) {
    if (!ymd) return 0;
    const list = Array.isArray(state.confirmedTimesOnDate) && state.confirmedTimesOnDate.length
      ? state.confirmedTimesOnDate
      : state.bookedSlotsForDate.filter(s => s && s !== 'ALL_BLOCKED');

    const nowMa = getMoroccoNow();
    const todayStr = formatYMD(nowMa);
    const nowMins = nowMa.getHours() * 60 + nowMa.getMinutes();
    const targetMins = slotStr ? slotToMinutes(slotStr) : 24 * 60;

    return list.filter(bookedTime => {
      const bMins = slotToMinutes(bookedTime);
      if (ymd === todayStr && bMins + 35 < nowMins) return false;
      return bMins < targetMins;
    }).length;
  }

  function formatPeopleAheadLabel(count) {
    const d = dict();
    const n = Math.max(0, Number(count) || 0);
    if (n === 0) return d.booking.youAreFirstLabel || '0';
    if (n === 1) return d.booking.personUnit || '1';
    return `${n} ${d.booking.peopleUnit || ''}`.trim();
  }

  function animateNumber(el, targetVal) {
    if (!el) return;
    const safeTarget = Math.max(0, Number(targetVal) || 0);
    const current = parseInt(toAsciiDigits(el.textContent).replace(/\D/g, ''), 10);
    if (isNaN(current) || current === safeTarget) {
      el.textContent = safeTarget.toLocaleString('en-US');
      return;
    }
    const diff = safeTarget - current;
    const steps = 16;
    let step = 0;
    const timer = setInterval(() => {
      step++;
      const val = Math.round(current + (diff * step) / steps);
      el.textContent = val.toLocaleString('en-US');
      if (step >= steps) {
        clearInterval(timer);
        el.textContent = safeTarget.toLocaleString('en-US');
      }
    }, 24);
  }

  function updateCounterDisplays(total, todayCount) {
    state.totalClientsBooked = Math.max(0, Number(total) || 0);
    if (typeof todayCount === 'number') {
      state.todayBookingsCount = Math.max(0, todayCount);
    }
    animateNumber(document.getElementById('heroTotalBooked'), state.totalClientsBooked);
    const todayEl = document.getElementById('heroTodayBooked');
    if (todayEl) todayEl.textContent = String(state.todayBookingsCount);
  }

  function hydrateHeroBackground() {
    const heroBg = document.querySelector('.hero-bg');
    if (!heroBg) return;
    const customHero = state.siteSettings && state.siteSettings.heroImage ? state.siteSettings.heroImage : 'hero-salon.jpg';
    const heroSrc = resolveImg(customHero);
    if (heroSrc) {
      heroBg.style.backgroundImage = `url('${heroSrc}')`;
    }
    if (String(customHero).startsWith('tgimg:') && typeof window.resolveSolaCloudImg === 'function') {
      window.resolveSolaCloudImg(customHero).then(realSrc => {
        if (realSrc) heroBg.style.backgroundImage = `url('${realSrc}')`;
      });
    }
  }

  function applyDynamicAdminSiteSettings() {
    const s = state.siteSettings;
    if (!s) return;

    hydrateHeroBackground();

    // Salon Name in Brand, Hero, Footer, Ticket
    if (s.salonName) {
      const heroGold = document.querySelector('[data-i18n="hero.titleGold"]');
      if (heroGold) heroGold.textContent = s.salonName;
      const footerBrandStrong = document.querySelector('.footer-brand strong');
      if (footerBrandStrong) footerBrandStrong.textContent = s.salonName;
      const vipBrand = document.querySelector('.vip-brand');
      if (vipBrand) vipBrand.textContent = s.salonName;
    }

    // Hero custom texts (localized or admin custom overrides)
    const heroBadge = document.querySelector('[data-i18n="hero.badge"]');
    if (heroBadge && locField(s, 'heroBadge')) {
      heroBadge.textContent = locField(s, 'heroBadge');
    }
    const heroTitleStart = document.querySelector('[data-i18n="hero.titleStart"]');
    if (heroTitleStart && locField(s, 'heroTitleStart')) {
      heroTitleStart.textContent = locField(s, 'heroTitleStart');
    }
    const heroSubtitle = document.querySelector('[data-i18n="hero.subtitle"]');
    if (heroSubtitle && locField(s, 'heroSubtitle')) {
      heroSubtitle.textContent = locField(s, 'heroSubtitle');
    }

    // Store custom header texts
    const storeTitle = document.querySelector('[data-i18n="store.title"]');
    if (storeTitle && locField(s, 'storeTitle')) {
      storeTitle.textContent = locField(s, 'storeTitle');
    }
    const storeSub = document.querySelector('[data-i18n="store.subtitle"]');
    if (storeSub && locField(s, 'storeSubtitle')) {
      storeSub.textContent = locField(s, 'storeSubtitle');
    }

    // Dynamic WhatsApp, Phone Display & Instagram Links across the entire page
    const waNum = s.whatsappNumber ? toAsciiDigits(s.whatsappNumber).replace(/\D/g, '') : WHATSAPP_NUMBER;
    if (waNum) WHATSAPP_NUMBER = waNum;
    const phoneDisp = s.phoneDisplay || '+212 715-962484';
    const instaUrl = s.instagramUrl || 'https://www.instagram.com/barbershopsola';
    const instaHandle = s.instagramHandle || ('@' + instaUrl.replace(/\/+$/, '').split('/').pop());

    document.querySelectorAll('.quick-social-pill.whatsapp').forEach(a => {
      a.href = `https://wa.me/${WHATSAPP_NUMBER}`;
      const spans = a.querySelectorAll('span');
      if (spans[1]) spans[1].textContent = phoneDisp;
    });
    document.querySelectorAll('.quick-social-pill.insta').forEach(a => {
      a.href = instaUrl;
      const sp = a.querySelector('span');
      if (sp) sp.textContent = instaHandle;
    });

    const chPhone = document.querySelector('.channel-phone');
    if (chPhone) chPhone.textContent = phoneDisp;
    document.querySelectorAll('.whatsapp-card a.btn-whatsapp, .float-whatsapp').forEach(a => {
      a.href = `https://wa.me/${WHATSAPP_NUMBER}`;
    });

    const chHandle = document.querySelector('.channel-handle');
    if (chHandle) chHandle.textContent = instaHandle;
    document.querySelectorAll('.insta-card a.btn-insta, .float-insta').forEach(a => {
      a.href = instaUrl;
    });

    const footerContactSpan = document.querySelector('.footer-brand span');
    if (footerContactSpan) {
      footerContactSpan.textContent = `${phoneDisp} • ${instaHandle}`;
    }

    // Dynamic Google Map coordinates if changed by Admin
    if (s.mapCoords) {
      const cleanCoords = String(s.mapCoords).trim();
      const mapIframe = document.querySelector('.map-iframe-wrap iframe');
      if (mapIframe && cleanCoords.includes(',')) {
        const targetSrc = `https://maps.google.com/maps?q=${encodeURIComponent(cleanCoords)}&hl=fr&z=16&output=embed`;
        if (mapIframe.getAttribute('src') !== targetSrc) {
          mapIframe.setAttribute('src', targetSrc);
        }
      }
      const openMapBtn = document.querySelector('.map-card-top a.btn');
      const turnMapBtn = document.getElementById('turnAlertMapBtn');
      const mapUrl = s.mapPlaceUrl || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(cleanCoords)}`;
      if (openMapBtn && cleanCoords.includes(',')) {
        openMapBtn.href = mapUrl;
      }
      if (turnMapBtn && cleanCoords.includes(',')) {
        turnMapBtn.href = mapUrl;
      }
    }
  }

  async function fetchPublicConfig() {
    try {
      const res = await fetch('/api/public-config');
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.services) && data.services.length > 0) {
        state.catalogServices = data.services;
        const validIds = new Set(data.services.map(s => s.id));
        state.selectedServices = state.selectedServices.filter(id => validIds.has(id));
        if (state.selectedServices.length === 0 && data.services[0]) {
          state.selectedServices = [data.services[0].id];
        }
      }
      if (Array.isArray(data.products)) {
        state.catalogProducts = data.products;
      }
      if (data.settings) {
        state.siteSettings = data.settings;
        if (data.settings.whatsappNumber) {
          WHATSAPP_NUMBER = toAsciiDigits(data.settings.whatsappNumber).replace(/\D/g, '');
        }
      }
      applyDynamicAdminSiteSettings();
      renderServicesGrid();
      renderVibeGallery();
      renderStoreProducts();
      renderCartDrawer();
      renderWorkingHours();
      renderFaqAccordion();
      renderBookingSummary();
    } catch (err) {
      console.error('Failed to load public config:', err);
    }
  }

  async function fetchServerState(dateStr) {
    const cleanDate = formatYMD(parseYMD(dateStr));
    try {
      const res = await fetch(`/api/state?date=${encodeURIComponent(cleanDate)}`);
      if (!res.ok) return;
      const data = await res.json();
      state.bookedSlotsForDate = data.bookedSlots || [];
      state.confirmedTimesOnDate = data.confirmedTimesOnDate || (data.bookedSlots || []).filter(s => s !== 'ALL_BLOCKED');
      state.isBlockedDate = Boolean(data.isBlockedDate) || data.bookingEnabled === false;
      updateCounterDisplays(data.totalClientsBooked, data.todayBookingsCount);
      renderTimeSlots();
      renderBookingSummary();
    } catch (err) {
      console.error('Failed to fetch server state:', err);
    }
  }

  function updateLiveClockAndOpenStatus() {
    const nowMa = getMoroccoNow();
    const hh = String(nowMa.getHours()).padStart(2, '0');
    const mm = String(nowMa.getMinutes()).padStart(2, '0');
    const ss = String(nowMa.getSeconds()).padStart(2, '0');

    const clockEl = document.getElementById('liveMoroccoClock');
    if (clockEl) clockEl.textContent = `${hh}:${mm}:${ss}`;

    const phoneTimeEl = document.getElementById('phoneMockTime');
    if (phoneTimeEl) phoneTimeEl.textContent = `${hh}:${mm}`;

    // Working hours: Open all week 11:00 AM to 10:00 PM (660 .. 1320 mins)
    const mins = nowMa.getHours() * 60 + nowMa.getMinutes();
    const isOpen = mins >= 11 * 60 && mins < 22 * 60;

    const pill = document.getElementById('salonOpenStatusPill');
    const txt = document.getElementById('salonOpenStatusText');
    if (pill && txt) {
      pill.classList.toggle('closed', !isOpen);
      txt.textContent = isOpen ? t('hours.openNow') : t('hours.closedNow');
    }
  }

  function applyLanguage(lang) {
    if (!window.SOLA_I18N[lang]) lang = 'ar';
    state.lang = lang;
    localStorage.setItem('sola_lang', lang);

    const d = dict();
    document.documentElement.lang = lang === 'ma' ? 'fr' : lang;
    document.documentElement.dir = d.dir;

    document.querySelectorAll('.lang-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.lang === lang);
    });

    document.querySelectorAll('[data-i18n]').forEach(el => {
      const key = el.getAttribute('data-i18n');
      const val = t(key);
      if (val) el.textContent = val;
    });

    const nameInput = document.getElementById('bookingNameInput');
    const phoneInput = document.getElementById('bookingPhoneInput');
    if (nameInput) nameInput.placeholder = t('booking.namePlaceholder');
    if (phoneInput) phoneInput.placeholder = t('booking.phonePlaceholder');

    const cancelInput = document.getElementById('cancelSearchInput');
    if (cancelInput) cancelInput.placeholder = t('cancelSection.inputPlaceholder');

    const cartName = document.getElementById('cartCustomerName');
    const cartPhone = document.getElementById('cartCustomerPhone');
    if (cartName) cartName.placeholder = t('store.customerNamePlaceholder');
    if (cartPhone) cartPhone.placeholder = t('store.customerPhonePlaceholder');

    const hintInline = document.getElementById('screenshotHintInline');
    if (hintInline) {
      hintInline.textContent =
        lang === 'ar'
          ? 'عند تأكيد الحجز ستظهر تذكرتك الخاصة لالتقاط الشاشة وتقديمها عند الموعد'
          : lang === 'fr'
            ? 'Un ticket s’affichera après validation pour prendre une capture d’écran'
            : 'Mli t2ekked l7ajz ghattle3 lik Ticket bach dir liha Screenshot';
    }

    applyDynamicAdminSiteSettings();
    renderServicesGrid();
    renderDaysStrip();
    renderTimeSlots();
    renderBookingSummary();
    goToWizardStep(state.wizardStep, false);
    renderPhoneVideoTexts();
    renderVideoStepsList();
    renderVibeGallery();
    renderStoreProducts();
    renderCartDrawer();
    renderWorkingHours();
    renderFaqAccordion();
    updateLiveClockAndOpenStatus();
    renderClientLiveBookingBar();
    updateBellBtnUI();
  }

  function calculateTotalDuration() {
    return state.selectedServices.reduce((sum, id) => {
      const srv = getServiceById(id);
      const dur = srv ? Number(srv.durationMin) || 35 : 35;
      return sum + dur;
    }, 0);
  }

  function formatDurationLabel(mins) {
    const unit = state.lang === 'ar' ? 'دقيقة' : 'min';
    return `${mins} ${unit}`;
  }

  function renderServicesGrid() {
    const container = document.getElementById('servicesGrid');
    if (!container) return;
    const d = dict();
    const services = getActiveServices();
    container.innerHTML = '';

    const minUnit = state.lang === 'ar' ? 'دقيقة' : 'min';

    services.forEach((srv, idx) => {
      const isSelected = state.selectedServices.includes(srv.id);
      const dur = Number(srv.durationMin) || 35;
      const isLastOdd = services.length % 2 === 1 && idx === services.length - 1;
      const showPopularTag = srv.id === 'haircut';

      const card = document.createElement('div');
      card.className =
        'wiz-srv-card' +
        (isSelected ? ' selected' : '') +
        (isLastOdd ? ' span-full-last' : '');

      card.innerHTML = `
        ${showPopularTag ? `<span class="wiz-srv-pop-tag">${esc(d.booking.popularBadge || 'VIP')}</span>` : ''}
        <div class="wiz-srv-icon-ring">${esc(srv.icon || '✂️')}</div>
        <div class="wiz-srv-info">
          <div class="wiz-srv-name">${esc(locField(srv, 'name'))}</div>
          <div class="wiz-srv-meta">
            <span class="wiz-srv-price" dir="ltr">DH ${esc(srv.price)}</span>
            <span class="wiz-srv-dur">⏱ ${esc(dur)} ${esc(minUnit)}</span>
          </div>
        </div>
        <div class="wiz-srv-radio">✓</div>
      `;
      card.addEventListener('click', () => {
        const sIdx = state.selectedServices.indexOf(srv.id);
        if (sIdx >= 0) {
          state.selectedServices.splice(sIdx, 1);
        } else {
          state.selectedServices.push(srv.id);
        }
        hideBookingError();
        renderServicesGrid();
        renderBookingSummary();
      });
      container.appendChild(card);
    });

    const totalDur = calculateTotalDuration();
    const totalPrice = calculateTotalServicesPrice();
    const durTxtEl = document.getElementById('wizStep1DurationTxt');
    const totTxtEl = document.getElementById('wizStep1TotalTxt');
    if (durTxtEl) {
      durTxtEl.textContent =
        totalDur > 0 ? `⏱ ${formatDurationLabel(totalDur)}` : d.booking.noServiceSelected;
    }
    if (totTxtEl) {
      totTxtEl.textContent = `${totalPrice} ${d.currency}`;
    }

    const nextBtn = document.getElementById('wizardNextBtn');
    if (nextBtn && state.wizardStep === 1) {
      nextBtn.disabled = state.selectedServices.length === 0;
    }
  }

  function formatReadableDate(ymd) {
    if (!ymd) return '--';
    const d = dict();
    const dt = parseYMD(ymd);
    const wIdx = dt.getDay();
    const mIdx = dt.getMonth();
    const wName = (d.weekdaysShort && d.weekdaysShort[wIdx]) || window.SOLA_I18N.ar.weekdaysShort[wIdx] || '';
    const mName = (d.months && d.months[mIdx]) || window.SOLA_I18N.ar.months[mIdx] || '';
    const dayNum = String(dt.getDate()).padStart(2, '0');
    const yearNum = dt.getFullYear();
    return `${wName} ${dayNum} ${mName} ${yearNum}`.trim();
  }

  function renderDaysStrip() {
    const strip = document.getElementById('daysStrip');
    if (!strip) return;
    const d = dict();
    const days = getUpcomingDays(14);

    if (!state.selectedDateStr || !/^\d{4}-\d{2}-\d{2}$/.test(toAsciiDigits(state.selectedDateStr))) {
      const todaySlots = getSlotsForDate(days[0].ymd).filter(s => !isSlotInPast(days[0].ymd, s));
      state.selectedDateStr = todaySlots.length > 0 ? days[0].ymd : days[1].ymd;
    } else {
      state.selectedDateStr = formatYMD(parseYMD(state.selectedDateStr));
    }

    // Update top active month(s) banner
    const monthBanner = document.getElementById('calendarMonthBanner');
    if (monthBanner && days.length > 0) {
      const firstM = d.months[days[0].monthIdx] || '';
      const lastM = d.months[days[days.length - 1].monthIdx] || '';
      monthBanner.textContent =
        firstM === lastM
          ? `${firstM} ${days[0].year}`
          : `${firstM} — ${lastM} ${days[days.length - 1].year}`;
    }

    strip.innerHTML = '';
    days.forEach(dayObj => {
      const isSelected = dayObj.ymd === state.selectedDateStr;
      const weekdayName = d.weekdaysShort[dayObj.weekdayIdx] || '';
      const monthName = d.months[dayObj.monthIdx] || '';

      let badgeHtml = '';
      if (dayObj.isToday) {
        badgeHtml = `<span class="day-today-pill">${d.booking.todayTag}</span>`;
      } else if (dayObj.isTomorrow && d.booking.tomorrowTag) {
        badgeHtml = `<span class="day-today-pill">${d.booking.tomorrowTag}</span>`;
      }

      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'day-card' + (isSelected ? ' selected' : '');
      card.innerHTML = `
        <span class="day-check-badge">✓</span>
        ${badgeHtml}
        <span class="day-weekday">${weekdayName}</span>
        <strong class="day-number" dir="ltr">${dayObj.dayNum}</strong>
        <span class="day-month-under">${monthName}</span>
      `;
      card.addEventListener('click', async () => {
        state.selectedDateStr = dayObj.ymd;
        state.selectedTimeStr = '';
        hideBookingError();
        renderDaysStrip();
        await fetchServerState(dayObj.ymd);
        // Auto-advance from Step 2 (Day & Month) -> Step 3 (Hour) inside the Wizard Card!
        setTimeout(() => goToWizardStep(3, false), 200);
      });
      strip.appendChild(card);
    });

    const selectedBannerTxt = document.getElementById('selectedDayBannerText');
    if (selectedBannerTxt) {
      selectedBannerTxt.textContent = formatReadableDate(state.selectedDateStr);
    }
  }

  function renderTimeSlots() {
    const grid = document.getElementById('timeSlotsGrid');
    if (!grid || !state.selectedDateStr) return;
    const d = dict();
    const allSlots = getSlotsForDate(state.selectedDateStr);
    grid.innerHTML = '';

    const allBlocked = state.isBlockedDate || state.bookedSlotsForDate.includes('ALL_BLOCKED');

    // Count free slots
    const freeSlots = allSlots.filter(
      s => !allBlocked && !isSlotInPast(state.selectedDateStr, s) && !state.bookedSlotsForDate.includes(s)
    );

    const counterPill = document.getElementById('freeSlotsCounterPill');
    if (counterPill) {
      counterPill.textContent = `${freeSlots.length} ${d.booking.availableCountLabel || ''}`.trim();
    }

    if (!state.selectedTimeStr && freeSlots.length > 0) {
      state.selectedTimeStr = freeSlots[0];
    }

    const groups = [
      {
        title: d.booking.morningPeriod || '11:00 - 12:30',
        slots: allSlots.filter(s => slotToMinutes(s) < 13 * 60)
      },
      {
        title: d.booking.afternoonPeriod || '13:00 - 17:30',
        slots: allSlots.filter(s => slotToMinutes(s) >= 13 * 60 && slotToMinutes(s) < 18 * 60)
      },
      {
        title: d.booking.eveningPeriod || '18:00 - 21:30',
        slots: allSlots.filter(s => slotToMinutes(s) >= 18 * 60)
      }
    ];

    groups.forEach(grp => {
      if (grp.slots.length === 0) return;
      const groupWrap = document.createElement('div');
      groupWrap.className = 'time-period-group';

      const titleEl = document.createElement('div');
      titleEl.className = 'time-period-title';
      titleEl.textContent = grp.title;
      groupWrap.appendChild(titleEl);

      const slotsBox = document.createElement('div');
      slotsBox.className = 'time-slots-grid';

      grp.slots.forEach(slot => {
        const past = isSlotInPast(state.selectedDateStr, slot);
        const booked = allBlocked || state.bookedSlotsForDate.includes(slot);
        const disabled = past || booked;
        if (disabled && state.selectedTimeStr === slot) {
          state.selectedTimeStr = '';
        }
        const isSelected = state.selectedTimeStr === slot && !disabled;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.disabled = disabled;
        btn.className =
          'time-slot-btn' +
          (isSelected ? ' selected' : '') +
          (booked ? ' booked-slot' : '') +
          (past && !booked ? ' past-slot' : '');

        let statusLabel = '●';
        if (booked) statusLabel = d.booking.slotBooked;
        else if (past) statusLabel = d.booking.slotPast;

        btn.innerHTML = `
          <strong>${slot}</strong>
          <small>${statusLabel}</small>
        `;

        btn.addEventListener('click', () => {
          if (disabled) return;
          state.selectedTimeStr = slot;
          hideBookingError();
          renderTimeSlots();
          renderBookingSummary();

          // Auto-advance from Step 3 (Hour) -> Step 4 (Client Info) inside the Wizard Card!
          setTimeout(() => {
            goToWizardStep(4, false);
            const nameInp = document.getElementById('bookingNameInput');
            if (nameInp && !nameInp.value.trim()) {
              nameInp.focus({ preventScroll: true });
            }
          }, 200);
        });

        slotsBox.appendChild(btn);
      });

      groupWrap.appendChild(slotsBox);
      grid.appendChild(groupWrap);
    });
  }

  function calculateTotalServicesPrice() {
    return state.selectedServices.reduce((sum, id) => {
      const srv = getServiceById(id);
      return sum + (srv ? Number(srv.price) || 0 : 0);
    }, 0);
  }

  function renderBookingSummary() {
    const d = dict();
    const minUnit = state.lang === 'ar' ? 'دقيقة' : 'min';

    const srvContainer = document.getElementById('summaryServicesList');
    if (srvContainer) {
      if (state.selectedServices.length === 0) {
        srvContainer.innerHTML = `<span class="empty-srv-note">${d.booking.noServiceSelected}</span>`;
      } else {
        srvContainer.innerHTML = '';
        state.selectedServices.forEach(id => {
          const srv = getServiceById(id);
          const icon = srv ? srv.icon : '💈';
          const price = srv ? srv.price : 0;
          const dur = srv ? srv.durationMin || 35 : 35;
          const row = document.createElement('div');
          row.className = 'summary-srv-row';
          row.innerHTML = `
            <span>${esc(icon)} ${esc(getServiceName(id))} <small style="opacity:0.7;">(${esc(dur)} ${esc(minUnit)})</small></span>
            <div style="display:flex;align-items:center;gap:6px;">
              <b>${esc(price)} ${esc(d.currency)}</b>
              <button type="button" class="srv-remove-x" aria-label="Remove">✕</button>
            </div>
          `;
          row.querySelector('.srv-remove-x').addEventListener('click', () => {
            state.selectedServices = state.selectedServices.filter(x => x !== id);
            renderServicesGrid();
            renderBookingSummary();
          });
          srvContainer.appendChild(row);
        });
      }
    }

    const dateEl = document.getElementById('summaryDateVal');
    if (dateEl) dateEl.textContent = formatReadableDate(state.selectedDateStr);

    const timeEl = document.getElementById('summaryTimeVal');
    if (timeEl) timeEl.textContent = state.selectedTimeStr || '--:--';

    const totalDur = calculateTotalDuration();
    const durValEl = document.getElementById('summaryDurationVal');
    if (durValEl) durValEl.textContent = formatDurationLabel(totalDur);

    // Real live People-Ahead counter for the chosen date & time + Top Wizard Pill
    const aheadCount = computePeopleAhead(state.selectedDateStr, state.selectedTimeStr);
    const aheadFullLabel = formatPeopleAheadLabel(aheadCount);

    const wizAheadNumEl = document.getElementById('wizardPeopleAheadNum');
    const wizAheadLblEl = document.getElementById('wizardPeopleAheadLabel');
    if (wizAheadNumEl && wizAheadLblEl) {
      // On Step 1 & 2 (before choosing exact hour), show total active bookings today or ahead on date; on Step 3 & 4 show exact people ahead of chosen slot
      const displayCount =
        state.wizardStep <= 2
          ? Math.max(aheadCount, state.confirmedTimesOnDate.length || state.todayBookingsCount || 0)
          : aheadCount;
      wizAheadNumEl.textContent = String(displayCount);
      wizAheadLblEl.textContent = d.booking.bookedBeforeYouSuffix || '';
    }

    const summaryQueueRowVal = document.getElementById('summaryQueueRowVal');
    if (summaryQueueRowVal) summaryQueueRowVal.textContent = aheadFullLabel;

    const totalEl = document.getElementById('summaryTotalVal');
    if (totalEl) totalEl.textContent = `${calculateTotalServicesPrice()} ${d.currency}`;
  }

  function showBookingError(msg) {
    const el = document.getElementById('bookingErrorMsg');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
  }

  function hideBookingError() {
    const el = document.getElementById('bookingErrorMsg');
    if (el) el.hidden = true;
  }

  async function handleConfirmBooking() {
    hideBookingError();
    const d = dict();

    if (state.selectedServices.length === 0) {
      goToWizardStep(1, true);
      return showBookingError(d.booking.errors.selectService);
    }
    if (!state.selectedDateStr || !state.selectedTimeStr) {
      goToWizardStep(3, true);
      return showBookingError(d.booking.errors.selectTime);
    }

    const nameVal = document.getElementById('bookingNameInput').value.trim();
    const phoneVal = toAsciiDigits(document.getElementById('bookingPhoneInput').value.trim());

    if (!nameVal) {
      goToWizardStep(4, false);
      document.getElementById('bookingNameInput').focus();
      return showBookingError(d.booking.errors.enterName);
    }
    if (phoneVal.replace(/\D/g, '').length < 8) {
      goToWizardStep(4, false);
      document.getElementById('bookingPhoneInput').focus();
      return showBookingError(d.booking.errors.enterPhone);
    }

    const btn = document.getElementById('confirmBookingBtn');
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = d.booking.submittingBtn;

    const cleanDate = formatYMD(parseYMD(state.selectedDateStr));

    try {
      const res = await fetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: nameVal,
          phone: phoneVal,
          services: state.selectedServices,
          date: cleanDate,
          time: state.selectedTimeStr,
          totalPrice: calculateTotalServicesPrice(),
          totalDuration: calculateTotalDuration()
        })
      });

      const payload = await res.json();
      if (!res.ok) {
        if (res.status === 409 || res.status === 403) {
          await fetchServerState(cleanDate);
          showBookingError(d.booking.errors.slotTaken);
        } else {
          showBookingError(d.booking.errors.enterPhone);
        }
        return;
      }

      await fetchServerState(cleanDate);

      document.getElementById('bookingNameInput').value = '';
      document.getElementById('bookingPhoneInput').value = '';
      goToWizardStep(1, false);
      renderBookingSummary();

      openTicketModal(payload.booking);
    } catch (err) {
      console.error('Booking submit error:', err);
      showBookingError('Connection error — please try again.');
    } finally {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }

  function drawBookingMatrixQr(canvas, codeStr) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const size = canvas.width;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);

    const cells = 11;
    const pad = 4;
    const cellSize = (size - pad * 2) / cells;

    let seed = 0;
    for (let i = 0; i < codeStr.length; i++) {
      seed = (seed * 31 + codeStr.charCodeAt(i)) >>> 0;
    }

    function drawFinder(cx, cy) {
      ctx.fillStyle = '#09090b';
      ctx.fillRect(pad + cx * cellSize, pad + cy * cellSize, 3 * cellSize, 3 * cellSize);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(pad + (cx + 0.5) * cellSize, pad + (cy + 0.5) * cellSize, 2 * cellSize, 2 * cellSize);
      ctx.fillStyle = '#d4af37';
      ctx.fillRect(pad + (cx + 1) * cellSize, pad + (cy + 1) * cellSize, 1 * cellSize, 1 * cellSize);
    }

    drawFinder(0, 0);
    drawFinder(cells - 3, 0);
    drawFinder(0, cells - 3);

    ctx.fillStyle = '#09090b';
    for (let r = 0; r < cells; r++) {
      for (let c = 0; c < cells; c++) {
        const inFinder =
          (r < 4 && c < 4) ||
          (r < 4 && c >= cells - 4) ||
          (r >= cells - 4 && c < 4);
        if (inFinder) continue;
        seed = (seed * 1664525 + 1013904223) >>> 0;
        if ((seed & 3) === 0 || (seed & 5) === 1) {
          ctx.fillRect(
            pad + c * cellSize + 0.5,
            pad + r * cellSize + 0.5,
            cellSize - 1,
            cellSize - 1
          );
        }
      }
    }
  }

  const MY_BOOKINGS_STORAGE_KEY = 'sola_client_my_bookings_v1';

  function loadMyTrackedBookings() {
    try {
      const raw = localStorage.getItem(MY_BOOKINGS_STORAGE_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  }

  function saveMyTrackedBookings(list) {
    try {
      localStorage.setItem(MY_BOOKINGS_STORAGE_KEY, JSON.stringify((list || []).slice(-10)));
    } catch (_) {}
  }

  function registerMyBookingForAlerts(booking) {
    if (!booking || !booking.id) return;
    const list = loadMyTrackedBookings();
    const idx = list.findIndex(x => x.id === booking.id || x.code === booking.code);
    if (idx === -1) {
      list.push({
        id: booking.id,
        code: booking.code,
        name: booking.name,
        phone: booking.phone,
        date: booking.date,
        time: booking.time,
        services: booking.services || [],
        totalPrice: booking.totalPrice,
        totalDuration: booking.totalDuration,
        status: booking.status || 'confirmed',
        fired15m: false,
        firedNow: false,
        lastBarberCallMs: Number(booking.notifiedAtMs) || 0
      });
    } else {
      const prevCallMs = Number(list[idx].lastBarberCallMs) || 0;
      list[idx] = {
        ...list[idx],
        name: booking.name || list[idx].name,
        phone: booking.phone || list[idx].phone,
        date: booking.date || list[idx].date,
        time: booking.time || list[idx].time,
        services: booking.services || list[idx].services || [],
        totalPrice: booking.totalPrice ?? list[idx].totalPrice,
        totalDuration: booking.totalDuration ?? list[idx].totalDuration,
        status: booking.status || list[idx].status || 'confirmed',
        lastBarberCallMs: prevCallMs
      };
    }
    saveMyTrackedBookings(list);
    renderClientLiveBookingBar();
  }

  function playLuxuryChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const notes = [587.33, 783.99, 1046.5]; // D5 - G5 - C6 warm chime
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        const start = ctx.currentTime + i * 0.16;
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.22, start + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.55);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.6);
      });
    } catch (_) {}
    try {
      if (navigator.vibrate) navigator.vibrate([250, 120, 250]);
    } catch (_) {}
  }

  function triggerClientTurnAlert(bk, mode) {
    const d = dict();
    const ta = d.turnAlert || {};
    let title = ta.nowTitle || '💈 حان وقت حلاقتك الآن!';
    let body = ta.nowBody || 'وصل وقت موعدك في Sola Barbershop — مرحباً بك!';

    if (mode === 'soon') {
      title = ta.soonTitle || '⏰ اقترب موعد حلاقتك (15 دقيقة)!';
      body = ta.soonBody || 'يرجى الاستعداد والتوجه للصالون.';
    } else if (mode === 'barber_call') {
      title = ta.barberCallTitle || '🔔 الحلاق يناديك الآن — دورك جاهز!';
      body = ta.barberCallBody || 'كرسي الحلاقة جاهز لاستقبالك الآن في Sola Barbershop.';
    }

    // Show System / PWA Notification via ServiceWorkerRegistration (works on Android Chrome!) or standard Notification
    const notifBody = `${bk.name} • ${bk.code} • ⏰ ${bk.time}\n${body}`;
    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        if ('serviceWorker' in navigator && navigator.serviceWorker.ready) {
          navigator.serviceWorker.getRegistration().then(reg => {
            if (reg && typeof reg.showNotification === 'function') {
              reg.showNotification(title, {
                body: notifBody,
                tag: `sola-turn-${bk.id}-${mode}-${Date.now()}`,
                vibrate: [250, 120, 250]
              });
            } else {
              new Notification(title, { body: notifBody });
            }
          }).catch(() => {
            try { new Notification(title, { body: notifBody }); } catch (_) {}
          });
        } else {
          new Notification(title, { body: notifBody });
        }
      }
    } catch (_) {}

    // 2. Audible Chime + Vibration
    playLuxuryChime();

    // 3. Full-screen In-App Luxury Modal
    const modal = document.getElementById('turnArrivalModal');
    if (modal) {
      const codeEl = document.getElementById('turnAlertCodeBadge');
      const titleEl = document.getElementById('turnAlertTitle');
      const bodyEl = document.getElementById('turnAlertBody');
      const metaEl = document.getElementById('turnAlertMeta');
      if (codeEl) codeEl.textContent = bk.code || 'SOLA';
      if (titleEl) titleEl.textContent = title;
      if (bodyEl) bodyEl.textContent = body;
      if (metaEl) metaEl.textContent = `👤 ${bk.name || ''}  •  📅 ${bk.date}  •  ⏰ ${bk.time}`;
      modal.hidden = false;
    }
  }

  function updateBellBtnUI() {
    const btn = document.getElementById('enableTurnAlertsBtn');
    const lbl = document.getElementById('enableTurnAlertsLabel');
    if (!btn || !lbl) return;
    const d = dict();
    const granted = 'Notification' in window && Notification.permission === 'granted';
    if (granted || state.turnAlertsSubscribed) {
      btn.classList.add('active-bell');
      lbl.textContent = d.ticketModal.alertsEnabledBtn || '✅ الإشعارات مفعّلة — سننبهك عند اقتراب وقتك!';
    } else {
      btn.classList.remove('active-bell');
      lbl.textContent = d.ticketModal.enableAlertsBtn || '🔔 تفعيل إشعار وتنبيهات موعد الحلاقة';
    }
  }

  async function requestCustomerTurnAlerts() {
    state.turnAlertsSubscribed = true;
    // Unlock WebAudio context on user gesture so chime works reliably later
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') await ctx.resume();
        ctx.close();
      }
    } catch (_) {}

    if ('Notification' in window && Notification.permission === 'default') {
      try {
        await Notification.requestPermission();
      } catch (_) {}
    }
    updateBellBtnUI();
    const d = dict();
    showToast(d.ticketModal.alertsEnabledBtn || '✅ تم تفعيل تنبيهات الموعد بنجاح!');
  }

  function renderClientLiveBookingBar() {
    const bar = document.getElementById('clientLiveBookingBar');
    const txt = document.getElementById('clientLiveBookingText');
    if (!bar || !txt) return;

    const list = loadMyTrackedBookings();
    const nowMa = getMoroccoNow();
    const todayStr = formatYMD(nowMa);
    const nowMins = nowMa.getHours() * 60 + nowMa.getMinutes();

    // Find next upcoming active booking for this customer
    const upcoming = list.find(b => {
      if (!b || b.status === 'cancelled' || b.status === 'completed') return false;
      if (b.date > todayStr) return true;
      if (b.date === todayStr) {
        const sm = slotToMinutes(b.time);
        return sm + 35 >= nowMins;
      }
      return false;
    });

    if (!upcoming) {
      bar.hidden = true;
      return;
    }

    const d = dict();
    const ta = d.turnAlert || {};
    txt.textContent = `${ta.liveBarPrefix || '🔔 موعدك:'} ${upcoming.code} • ${formatReadableDate(upcoming.date)} ${ta.liveBarAt || '•'} ${upcoming.time}`;
    bar.hidden = false;
    bar.onclick = () => openTicketModal(upcoming);
  }

  async function checkTrackedBookingsTimeAndAlerts() {
    const list = loadMyTrackedBookings();
    if (list.length === 0) {
      renderClientLiveBookingBar();
      return;
    }

    const nowMa = getMoroccoNow();
    const todayStr = formatYMD(nowMa);
    const nowMins = nowMa.getHours() * 60 + nowMa.getMinutes();
    let changed = false;

    for (const item of list) {
      if (item.status === 'cancelled' || item.status === 'completed') continue;
      if (item.date < todayStr) continue;

      // Sync latest status / live Barber Call signal using high-entropy code & secret (prevents IDOR!)
      if (item.date === todayStr && item.code) {
        try {
          const qs = `code=${encodeURIComponent(item.code)}${item.clientSecret ? '&secret=' + encodeURIComponent(item.clientSecret) : ''}`;
          const r = await fetch(`/api/bookings/status?${qs}`, { cache: 'no-store' });
          if (r.ok) {
            const j = await r.json();
            if (j && j.booking) {
              if (j.booking.status && j.booking.status !== item.status) {
                item.status = j.booking.status;
                changed = true;
              }
              const remoteCallMs = Number(j.booking.notifiedAtMs) || 0;
              if (remoteCallMs > (Number(item.lastBarberCallMs) || 0)) {
                item.lastBarberCallMs = remoteCallMs;
                changed = true;
                if (item.status === 'confirmed') {
                  triggerClientTurnAlert(item, 'barber_call');
                }
              }
            }
          }
        } catch (_) {}
      }

      if (item.status === 'cancelled' || item.status === 'completed') continue;

      // Check automatic time-based reminders on appointment day (Morocco time)
      if (item.date === todayStr) {
        const diffMins = slotToMinutes(item.time) - nowMins;
        if (diffMins <= 15 && diffMins > 1 && !item.fired15m) {
          item.fired15m = true;
          changed = true;
          triggerClientTurnAlert(item, 'soon');
        } else if (diffMins <= 1 && diffMins >= -10 && !item.firedNow) {
          item.firedNow = true;
          item.fired15m = true;
          changed = true;
          triggerClientTurnAlert(item, 'now');
        }
      }
    }

    if (changed) saveMyTrackedBookings(list);
    renderClientLiveBookingBar();
  }

  function openTicketModal(booking) {
    state.lastConfirmedBooking = booking;
    registerMyBookingForAlerts(booking);
    updateBellBtnUI();
    const d = dict();

    const readableDate = formatReadableDate(booking.date);
    document.getElementById('modalTicketCode').textContent = booking.code;
    document.getElementById('modalClientName').textContent = booking.name;
    document.getElementById('modalClientPhone').textContent = booking.phone;
    document.getElementById('modalDateDisplay').textContent = readableDate;
    document.getElementById('modalTimeDisplay').textContent = booking.time;

    const srvNames = (booking.services || []).map(k => getServiceName(k)).join(' + ');
    const durPart = booking.totalDuration ? ` (${formatDurationLabel(booking.totalDuration)})` : '';
    document.getElementById('modalServicesDisplay').textContent = srvNames + durPart;
    document.getElementById('modalTotalDisplay').textContent = `${booking.totalPrice} ${d.currency}`;

    const aheadCount =
      typeof booking.peopleAhead === 'number'
        ? booking.peopleAhead
        : computePeopleAhead(booking.date, booking.time);
    const queueLabel = formatPeopleAheadLabel(aheadCount);
    const modalQueueEl = document.getElementById('modalQueueAheadDisplay');
    if (modalQueueEl) {
      modalQueueEl.textContent = `${d.booking.peopleAheadLabel || ''} ${queueLabel}`.trim();
    }

    drawBookingMatrixQr(
      document.getElementById('ticketQrCanvas'),
      `${booking.code}|${booking.date}|${booking.time}`
    );

    const waText = [
      `✨ *SOLA BARBERSHOP — TICKET* ✨`,
      `🔖 Code: *${booking.code}*`,
      `👤 ${booking.name}`,
      `📞 ${booking.phone}`,
      `💈 ${srvNames}${durPart}`,
      `📅 ${readableDate}`,
      `⏰ ${booking.time}`,
      `👥 ${d.booking.peopleAheadLabel || ''} ${queueLabel}`,
      `💰 ${booking.totalPrice} ${d.currency}`
    ].join('\n');

    const waBtn = document.getElementById('sendTicketWhatsappBtn');
    if (waBtn) {
      waBtn.href = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(waText)}`;
    }

    document.getElementById('ticketModal').hidden = false;
  }

  function downloadTicketAsPng() {
    const b = state.lastConfirmedBooking;
    if (!b) return;
    const srvNames = (b.services || []).map(k => getServiceName(k)).join(' + ');
    const readableDate = formatReadableDate(b.date);

    const canvas = document.createElement('canvas');
    canvas.width = 760;
    canvas.height = 480;
    const ctx = canvas.getContext('2d');

    const grad = ctx.createLinearGradient(0, 0, 760, 480);
    grad.addColorStop(0, '#181822');
    grad.addColorStop(1, '#09090d');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 760, 480);

    ctx.strokeStyle = '#d4af37';
    ctx.lineWidth = 5;
    ctx.strokeRect(16, 16, 728, 448);

    ctx.fillStyle = '#f3d473';
    ctx.font = 'bold 30px Georgia, serif';
    ctx.fillText('SOLA BARBERSHOP — TANGER', 42, 68);

    ctx.fillStyle = '#d4af37';
    ctx.fillRect(540, 38, 180, 44);
    ctx.fillStyle = '#09090b';
    ctx.font = 'bold 22px sans-serif';
    ctx.fillText(b.code, 568, 68);

    ctx.setLineDash([8, 6]);
    ctx.strokeStyle = 'rgba(212,175,55,0.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(32, 102);
    ctx.lineTo(728, 102);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#a5a6b3';
    ctx.font = '16px sans-serif';
    ctx.fillText('CLIENT:', 44, 148);
    ctx.fillText('PHONE:', 400, 148);
    ctx.fillText('DATE:', 44, 232);
    ctx.fillText('TIME:', 400, 232);
    ctx.fillText('SERVICES:', 44, 316);

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 23px sans-serif';
    ctx.fillText(b.name, 44, 180);
    ctx.fillText(b.phone, 400, 180);
    ctx.fillText(readableDate, 44, 264);

    ctx.fillStyle = '#f3d473';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText(b.time, 400, 264);

    ctx.font = 'bold 20px sans-serif';
    ctx.fillText(srvNames.slice(0, 52), 44, 348);

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 28px sans-serif';
    ctx.fillText(`TOTAL: ${b.totalPrice} DH`, 44, 418);

    const qrSource = document.getElementById('ticketQrCanvas');
    if (qrSource) {
      ctx.drawImage(qrSource, 608, 336, 98, 98);
    }

    ctx.fillStyle = '#a5a6b3';
    ctx.font = '14px sans-serif';
    ctx.fillText('+212 715-962484 • @barbershopsola', 310, 442);

    const link = document.createElement('a');
    link.download = `${b.code}-SolaBarbershop.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  }

  function renderPhoneVideoTexts() {
    const d = dict();
    const ps = d.videoGuide.phoneScreen;

    const setTxt = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };

    setTxt('pSceneTitle1', d.booking.step1);
    setTxt('pSceneTitle2', d.booking.step2);
    setTxt('pSceneTitle3', d.booking.step4);

    setTxt('pSrvLabel1', d.services.haircut.name);
    setTxt('pSrvLabel2', d.services.beard.name);
    setTxt('pSrvLabel3', d.services.facial.name);
    setTxt('pSrvLabel5', d.services.protein.name);

    setTxt('pMockDayName', ps.s2Day);
    setTxt('pMockMonthName', ps.s2Month);
    setTxt('pNameLbl', d.booking.nameLabel);
    setTxt('pMockClientName', ps.s3Name);
    setTxt('pMockSubmitBtn', d.booking.submitBtn + ' ✓');
    setTxt('pMockScreenshotBanner', ps.s4Alert);
    setTxt('pTicketMetaText', `${ps.s1Label} • 16:30`);
  }

  function renderVideoStepsList() {
    const container = document.getElementById('videoStepsList');
    if (!container) return;
    const steps = t('videoGuide.steps') || [];
    container.innerHTML = '';

    steps.forEach((st, idx) => {
      const item = document.createElement('div');
      item.className = 'video-step-item' + (state.videoScene === idx ? ' active' : '');
      item.innerHTML = `
        <div class="v-step-num">${st.num}</div>
        <div class="v-step-text">
          <h4>${st.title}</h4>
          <p>${st.desc}</p>
        </div>
      `;
      item.addEventListener('click', () => {
        setPhoneScene(idx);
        state.videoProgress = idx * 25;
      });
      container.appendChild(item);
    });
  }

  function setPhoneScene(sceneIdx) {
    state.videoScene = sceneIdx % 4;

    document.querySelectorAll('.phone-scene').forEach((sc, i) => {
      sc.classList.toggle('active', i === state.videoScene);
    });

    const stepInd = document.getElementById('phoneStepIndicator');
    if (stepInd) stepInd.textContent = `${state.videoScene + 1} / 4`;

    document.querySelectorAll('.video-step-item').forEach((item, i) => {
      item.classList.toggle('active', i === state.videoScene);
    });

    const cursor = document.getElementById('phoneTouchCursor');
    const flash = document.getElementById('phoneScreenshotFlash');
    if (cursor) {
      const positions = [
        { top: '38%', left: '54%' },
        { top: '46%', left: '50%' },
        { top: '68%', left: '50%' },
        { top: '34%', left: '50%' }
      ];
      const pos = positions[state.videoScene];
      cursor.style.top = pos.top;
      cursor.style.left = pos.left;

      setTimeout(() => {
        cursor.classList.add('tap');
        setTimeout(() => cursor.classList.remove('tap'), 260);
      }, 650);
    }

    if (state.videoScene === 3 && flash) {
      setTimeout(() => {
        flash.classList.add('flash-now');
        setTimeout(() => flash.classList.remove('flash-now'), 280);
      }, 950);
    }
  }

  function startAutoPhoneVideoLoop() {
    setPhoneScene(0);
    setInterval(() => {
      if (!state.videoPlaying) return;
      state.videoProgress += 2;
      if (state.videoProgress >= 100) {
        state.videoProgress = 0;
      }
      const nextScene = Math.min(3, Math.floor(state.videoProgress / 25));
      if (nextScene !== state.videoScene) {
        setPhoneScene(nextScene);
      }
      const fill = document.getElementById('phoneVideoProgress');
      if (fill) fill.style.width = `${state.videoProgress}%`;
    }, 240);
  }

  function renderVibeGallery() {
    const grid = document.getElementById('vibeGalleryGrid');
    if (!grid) return;
    const defaultCards = t('vibe.cards') || [];
    const customVibe = state.siteSettings && Array.isArray(state.siteSettings.vibeCards) && state.siteSettings.vibeCards.length > 0
      ? state.siteSettings.vibeCards
      : null;

    grid.innerHTML = '';

    const count = customVibe ? customVibe.length : defaultCards.length;
    for (let i = 0; i < count; i++) {
      const defInfo = defaultCards[i] || { title: 'Sola Barbershop', desc: '' };
      const customItem = customVibe ? customVibe[i] : null;

      const cardTitle = customItem
        ? (locField(customItem, 'title') || defInfo.title)
        : defInfo.title;
      const cardDesc = customItem
        ? (locField(customItem, 'desc') || defInfo.desc)
        : defInfo.desc;
      const rawImg = customItem && customItem.image
        ? customItem.image
        : VIBE_IMAGES[i % VIBE_IMAGES.length];
      const imgSrc = resolveImg(rawImg);

      const div = document.createElement('div');
      div.className = 'vibe-card';
      div.innerHTML = `
        <div class="vibe-img-wrap">
          <img src="${esc(imgSrc)}" alt="${esc(cardTitle)}" loading="lazy" />
        </div>
        <div class="vibe-caption">
          <h3>${esc(cardTitle)}</h3>
          <p>${esc(cardDesc)}</p>
        </div>
      `;
      const imgEl = div.querySelector('img');
      bindCloudImgElement(imgEl, rawImg);

      div.addEventListener('click', () => {
        const lbImg = document.getElementById('lightboxImg');
        lbImg.src = imgEl.src || imgSrc;
        document.getElementById('lightboxCaption').textContent = `${cardTitle} — ${cardDesc}`;
        document.getElementById('lightboxModal').hidden = false;
      });
      grid.appendChild(div);
    }
  }

  function saveCart() {
    localStorage.setItem('sola_cart', JSON.stringify(state.cart));
    const count = state.cart.reduce((s, item) => s + item.qty, 0);
    const badge = document.getElementById('cartCountBadge');
    if (badge) badge.textContent = String(count);
  }

  function renderStoreProducts() {
    const grid = document.getElementById('productsGrid');
    if (!grid) return;
    const d = dict();
    const products = getActiveProducts();
    grid.innerHTML = '';

    products.forEach(prod => {
      const pName = locField(prod, 'name');
      const pDesc = locField(prod, 'desc');
      const pTag = locField(prod, 'tag');
      const imgSrc = resolveImg(prod.image);
      const inCartItem = state.cart.find(c => c.id === prod.id);
      let draftQty = 1;

      const card = document.createElement('div');
      card.className = 'product-card';
      card.innerHTML = `
        <div class="product-img-box">
          ${pTag ? `<span class="product-tag">${esc(pTag)}</span>` : ''}
          ${inCartItem ? `<span class="product-incart-pill">✓ ${esc(d.store.inCartLabel || 'في السلة')}: ${esc(inCartItem.qty)}</span>` : ''}
          <img src="${esc(imgSrc)}" alt="${esc(pName)}" loading="lazy" />
        </div>
        <div class="product-body">
          <div>
            <h3>${esc(pName)}</h3>
            <p>${esc(pDesc)}</p>
          </div>
          <div class="product-card-controls">
            <div class="product-qty-row">
              <span class="product-price">${esc(prod.price)} ${esc(d.currency)}</span>
              <div class="prod-qty-stepper" dir="ltr">
                <button type="button" class="prod-step-btn dec-q" aria-label="Decrease quantity">−</button>
                <span class="prod-step-val">1</span>
                <button type="button" class="prod-step-btn inc-q" aria-label="Increase quantity">+</button>
              </div>
            </div>
            <button type="button" class="btn btn-gold btn-sm btn-block add-prod-btn">
              <span>🛍️</span> <span>${d.store.addToCart}</span>
            </button>
          </div>
        </div>
      `;

      const imgEl = card.querySelector('.product-img-box img');
      bindCloudImgElement(imgEl, prod.image);

      const qtyValEl = card.querySelector('.prod-step-val');
      card.querySelector('.dec-q').addEventListener('click', () => {
        if (draftQty > 1) {
          draftQty -= 1;
          qtyValEl.textContent = String(draftQty);
        }
      });
      card.querySelector('.inc-q').addEventListener('click', () => {
        const maxStock = prod.stock && Number(prod.stock) > 0 ? Number(prod.stock) : 50;
        if (draftQty < maxStock) {
          draftQty += 1;
          qtyValEl.textContent = String(draftQty);
        }
      });

      card.querySelector('.add-prod-btn').addEventListener('click', () => {
        const existing = state.cart.find(c => c.id === prod.id);
        if (existing) {
          existing.qty += draftQty;
          existing.price = prod.price;
          existing.image = prod.image;
        } else {
          state.cart.push({ id: prod.id, price: prod.price, image: prod.image, qty: draftQty });
        }
        saveCart();
        renderStoreProducts();
        renderCartDrawer();
        // Open cart drawer immediately so customer sees their items, can adjust qty, and fill Name + Phone to confirm!
        const drawer = document.getElementById('cartDrawerBackdrop');
        if (drawer) drawer.hidden = false;
        showToast(`${d.store.addedToast} (×${draftQty})`);
      });

      grid.appendChild(card);
    });
  }

  function getLocalizedProductName(prodId) {
    const prods = getActiveProducts();
    const found = prods.find(p => p.id === prodId);
    return found ? locField(found, 'name') : prodId;
  }

  function updateCartCheckoutButtonsState() {
    const nameInp = document.getElementById('cartCustomerName');
    const phoneInp = document.getElementById('cartCustomerPhone');
    const waBtn = document.getElementById('checkoutWhatsappBtn');
    const dirBtn = document.getElementById('checkoutDirectBtn');
    const hintEl = document.getElementById('cartFillInfoHint');

    const cName = nameInp ? nameInp.value.trim() : '';
    const cPhoneDigits = phoneInp ? toAsciiDigits(phoneInp.value).replace(/\D/g, '') : '';
    const isValid = state.cart.length > 0 && cName.length >= 2 && cPhoneDigits.length >= 8;

    if (waBtn) {
      waBtn.classList.toggle('btn-locked', !isValid);
    }
    if (dirBtn) {
      dirBtn.classList.toggle('btn-locked', !isValid);
    }
    if (hintEl) {
      hintEl.hidden = isValid;
    }
    return isValid;
  }

  function renderCartDrawer() {
    saveCart();
    const container = document.getElementById('cartItemsContainer');
    const footer = document.getElementById('cartDrawerFooter');
    if (!container || !footer) return;
    const d = dict();

    if (state.cart.length === 0) {
      container.innerHTML = `<p style="text-align:center;color:var(--text-muted);margin-top:40px;">${d.store.emptyCart}</p>`;
      footer.style.display = 'none';
      return;
    }

    footer.style.display = 'flex';
    container.innerHTML = '';
    let total = 0;

    state.cart.forEach(item => {
      total += item.price * item.qty;
      const name = getLocalizedProductName(item.id);
      const itemImgSrc = resolveImg(item.image);
      const row = document.createElement('div');
      row.className = 'cart-item-row';
      row.innerHTML = `
        <img src="${esc(itemImgSrc)}" alt="${esc(name)}" />
        <div class="cart-item-meta">
          <h4>${esc(name)}</h4>
          <span>${esc(item.price)} ${esc(d.currency)} × ${esc(item.qty)} = <b>${esc(item.price * item.qty)} ${esc(d.currency)}</b></span>
        </div>
        <div class="cart-qty-controls" dir="ltr">
          <button type="button" class="qty-btn dec" title="-">−</button>
          <span class="cart-qty-num">${item.qty}</span>
          <button type="button" class="qty-btn inc" title="+">+</button>
        </div>
      `;
      bindCloudImgElement(row.querySelector('img'), item.image);

      row.querySelector('.dec').addEventListener('click', () => {
        item.qty -= 1;
        if (item.qty <= 0) {
          state.cart = state.cart.filter(x => x.id !== item.id);
        }
        renderCartDrawer();
        renderStoreProducts();
      });
      row.querySelector('.inc').addEventListener('click', () => {
        item.qty += 1;
        renderCartDrawer();
        renderStoreProducts();
      });
      container.appendChild(row);
    });

    const totalEl = document.getElementById('cartTotalPrice');
    if (totalEl) totalEl.textContent = `${total} ${d.currency}`;

    updateCartCheckoutButtonsState();
  }

  async function checkoutCart(viaWhatsapp) {
    if (state.cart.length === 0) return;
    const d = dict();
    const nameInp = document.getElementById('cartCustomerName');
    const phoneInp = document.getElementById('cartCustomerPhone');
    const errEl = document.getElementById('cartValidationError');

    const cName = nameInp ? nameInp.value.trim() : '';
    const rawPhone = phoneInp ? toAsciiDigits(phoneInp.value).trim() : '';
    const cleanPhoneDigits = rawPhone.replace(/\D/g, '');

    // STRICT REQUIREMENT: Do NOT confirm order until Customer fills Full Name + Valid Phone Number!
    if (cName.length < 2 || cleanPhoneDigits.length < 8) {
      if (errEl) {
        errEl.textContent = '⚠️ ' + (d.store.fillInfoAlert || 'يرجى إدخال الاسم الكامل ورقم الهاتف لتأكيد الطلب.');
        errEl.hidden = false;
      }
      if (cName.length < 2 && nameInp) {
        nameInp.classList.add('input-invalid');
        nameInp.focus();
      } else if (phoneInp) {
        phoneInp.classList.add('input-invalid');
        phoneInp.focus();
      }
      return;
    }

    if (errEl) errEl.hidden = true;
    if (nameInp) nameInp.classList.remove('input-invalid');
    if (phoneInp) phoneInp.classList.remove('input-invalid');

    const totalAmount = state.cart.reduce((s, i) => s + i.price * i.qty, 0);

    const itemsDetailed = state.cart.map(i => ({
      id: i.id,
      name: getLocalizedProductName(i.id),
      qty: i.qty,
      price: i.price
    }));

    if (viaWhatsapp) {
      const lines = [
        `🛍️ *${(state.siteSettings && state.siteSettings.salonName) || 'SOLA BARBERSHOP'} — STORE ORDER*`,
        `👤 ${cName}`,
        `📞 ${rawPhone}`,
        `----------------`,
        ...itemsDetailed.map(it => `• ${it.name} (x${it.qty}) = ${it.price * it.qty} DH`),
        `----------------`,
        `💰 *TOTAL: ${totalAmount} DH*`
      ].filter(Boolean).join('\n');

      window.open(`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(lines)}`, '_blank');
    }

    try {
      await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: cName,
          customerPhone: rawPhone,
          items: itemsDetailed,
          totalAmount
        })
      });

      const msgEl = document.getElementById('cartOrderMsg');
      if (msgEl) {
        msgEl.textContent = '✓ ' + d.store.orderSuccess;
        msgEl.hidden = false;
        setTimeout(() => {
          msgEl.hidden = true;
          state.cart = [];
          if (nameInp) nameInp.value = '';
          if (phoneInp) phoneInp.value = '';
          renderCartDrawer();
          renderStoreProducts();
          fetchPublicConfig();
        }, 2600);
      }
    } catch (e) {
      console.error(e);
    }
  }

  function renderWorkingHours() {
    const col = document.getElementById('hoursListCol');
    if (!col) return;
    const nowMa = getMoroccoNow();
    const mappedTodayIdx = (nowMa.getDay() + 6) % 7;

    let rows = [];
    if (state.siteSettings && Array.isArray(state.siteSettings.workingHours)) {
      rows = state.siteSettings.workingHours.map(wh => ({
        day: locField(wh, 'day'),
        hours: wh.isOpen === false
          ? (state.lang === 'ar' ? 'مغلق' : state.lang === 'fr' ? 'Fermé' : 'Msdoud')
          : locField(wh, 'hours')
      }));
    } else {
      rows = t('hours.days') || [];
    }

    col.innerHTML = '';
    rows.forEach((row, idx) => {
      const div = document.createElement('div');
      div.className = 'hour-row-item' + (idx === mappedTodayIdx ? ' today-highlight' : '');
      div.innerHTML = `
        <span class="hour-day-name">${esc(row.day)}</span>
        <span class="hour-time-range">${esc(row.hours)}</span>
      `;
      col.appendChild(div);
    });
  }

  async function handleBookingLookup(e) {
    e.preventDefault();
    const q = toAsciiDigits(document.getElementById('cancelSearchInput').value.trim());
    const resArea = document.getElementById('cancelResultsArea');
    if (!q || !resArea) return;
    const d = dict();

    try {
      const res = await fetch(`/api/bookings/lookup?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      const matches = data.bookings || [];

      if (matches.length === 0) {
        resArea.innerHTML = `<div class="cancel-feedback">${esc(d.cancelSection.noResults)}</div>`;
        return;
      }

      resArea.innerHTML = '';
      matches.forEach(bk => {
        const srvNames = (bk.services || []).map(k => getServiceName(k)).join(' + ');
        const card = document.createElement('div');
        card.className = 'found-booking-card';
        card.innerHTML = `
          <div class="found-booking-info">
            <h4>${esc(bk.code)} — ${esc(bk.name)}</h4>
            <p>📅 ${esc(formatReadableDate(bk.date))} • ⏰ <b dir="ltr">${esc(bk.time)}</b></p>
            <p>💈 ${esc(srvNames)} (${esc(bk.totalPrice)} ${esc(d.currency)})</p>
          </div>
          <div class="found-booking-actions">
            <button type="button" class="btn btn-outline btn-sm view-tkt-btn">${d.cancelSection.showTicketBtn}</button>
            <button type="button" class="btn btn-danger btn-sm do-cancel-btn">${d.cancelSection.cancelBtn}</button>
          </div>
        `;

        card.querySelector('.view-tkt-btn').addEventListener('click', () => {
          openTicketModal(bk);
        });

        card.querySelector('.do-cancel-btn').addEventListener('click', async () => {
          const cancelRes = await fetch('/api/bookings/cancel', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: bk.id, code: bk.code })
          });
          if (cancelRes.ok) {
            const tracked = loadMyTrackedBookings().map(item =>
              item.id === bk.id || item.code === bk.code ? { ...item, status: 'cancelled' } : item
            );
            saveMyTrackedBookings(tracked);
            renderClientLiveBookingBar();
            resArea.innerHTML = `<div class="cancel-feedback success">✓ ${d.cancelSection.cancelledSuccess}</div>`;
            await fetchServerState(state.selectedDateStr);
          }
        });

        resArea.appendChild(card);
      });
    } catch (err) {
      console.error(err);
    }
  }

  function renderFaqAccordion() {
    const acc = document.getElementById('faqAccordion');
    if (!acc) return;
    const defaultItems = t('faq.items') || [];
    const customFaq = state.siteSettings && Array.isArray(state.siteSettings.faqItems) && state.siteSettings.faqItems.length > 0
      ? state.siteSettings.faqItems
      : null;

    acc.innerHTML = '';

    const items = customFaq
      ? customFaq.map((f, idx) => ({
          q: locField(f, 'q') || defaultItems[idx]?.q || '',
          a: locField(f, 'a') || defaultItems[idx]?.a || ''
        })).filter(x => x.q)
      : defaultItems;

    items.forEach((item, idx) => {
      const div = document.createElement('div');
      div.className = 'faq-item' + (idx === 0 ? ' open' : '');
      div.innerHTML = `
        <button type="button" class="faq-question-btn">
          <span>${esc(item.q)}</span>
          <span class="faq-icon">+</span>
        </button>
        <div class="faq-answer">${esc(item.a)}</div>
      `;
      div.querySelector('.faq-question-btn').addEventListener('click', () => {
        div.classList.toggle('open');
      });
      acc.appendChild(div);
    });
  }

  function initEvents() {
    document.querySelectorAll('.lang-btn').forEach(btn => {
      btn.addEventListener('click', () => applyLanguage(btn.dataset.lang));
    });

    // Discreet owner-only 5-tap shortcut on the brand logo (invisible to normal customers)
    const brandLogo = document.querySelector('.brand');
    if (brandLogo) {
      let tapCount = 0;
      let tapTimer = null;
      brandLogo.addEventListener('click', e => {
        tapCount++;
        clearTimeout(tapTimer);
        if (tapCount >= 5) {
          e.preventDefault();
          tapCount = 0;
          window.location.href = './admin.html';
          return;
        }
        tapTimer = setTimeout(() => {
          tapCount = 0;
        }, 1200);
      });
    }

    const mobBtn = document.getElementById('mobileMenuBtn');
    const navLinks = document.getElementById('navLinks');
    if (mobBtn && navLinks) {
      mobBtn.addEventListener('click', () => navLinks.classList.toggle('mobile-open'));
      navLinks.querySelectorAll('a').forEach(a => {
        a.addEventListener('click', () => navLinks.classList.remove('mobile-open'));
      });
    }

    // Calendar strip left/right navigation arrows
    const calPrev = document.getElementById('calPrevBtn');
    const calNext = document.getElementById('calNextBtn');
    const daysStrip = document.getElementById('daysStrip');
    if (calPrev && daysStrip) {
      calPrev.addEventListener('click', () => {
        const dirFactor = document.documentElement.dir === 'rtl' ? 1 : -1;
        daysStrip.scrollBy({ left: dirFactor * 260, behavior: 'smooth' });
      });
    }
    if (calNext && daysStrip) {
      calNext.addEventListener('click', () => {
        const dirFactor = document.documentElement.dir === 'rtl' ? -1 : 1;
        daysStrip.scrollBy({ left: dirFactor * 260, behavior: 'smooth' });
      });
    }

    // Wizard Next & Prev Buttons + 4 Segmented Progress Bars
    const wizNextBtn = document.getElementById('wizardNextBtn');
    const wizPrevBtn = document.getElementById('wizardPrevBtn');
    if (wizNextBtn) {
      wizNextBtn.addEventListener('click', () => {
        if (state.wizardStep < 4) {
          goToWizardStep(state.wizardStep + 1, false);
          renderBookingSummary();
        }
      });
    }
    if (wizPrevBtn) {
      wizPrevBtn.addEventListener('click', () => {
        if (state.wizardStep > 1) {
          goToWizardStep(state.wizardStep - 1, false);
          renderBookingSummary();
        }
      });
    }

    document.querySelectorAll('[data-wiz-goto]').forEach(seg => {
      seg.addEventListener('click', () => {
        const targetStep = Number(seg.getAttribute('data-wiz-goto')) || 1;
        goToWizardStep(targetStep, false);
        renderBookingSummary();
      });
    });

    // Live input listeners for Step 4
    ['bookingNameInput', 'bookingPhoneInput'].forEach(id => {
      const inp = document.getElementById(id);
      if (inp) inp.addEventListener('input', renderBookingSummary);
    });

    document.getElementById('confirmBookingBtn').addEventListener('click', handleConfirmBooking);

    const closeTicket = () => {
      document.getElementById('ticketModal').hidden = true;
    };
    document.getElementById('closeTicketModalX').addEventListener('click', closeTicket);
    document.getElementById('doneTicketBtn').addEventListener('click', closeTicket);
    document.getElementById('downloadTicketPngBtn').addEventListener('click', downloadTicketAsPng);

    const bellBtn = document.getElementById('enableTurnAlertsBtn');
    if (bellBtn) {
      bellBtn.addEventListener('click', requestCustomerTurnAlerts);
    }

    const dismissTurnBtn = document.getElementById('dismissTurnAlertBtn');
    if (dismissTurnBtn) {
      dismissTurnBtn.addEventListener('click', () => {
        document.getElementById('turnArrivalModal').hidden = true;
      });
    }
    const turnBackdrop = document.getElementById('turnArrivalModal');
    if (turnBackdrop) {
      turnBackdrop.addEventListener('click', e => {
        if (e.target.id === 'turnArrivalModal') turnBackdrop.hidden = true;
      });
    }

    const playPauseBtn = document.getElementById('toggleVideoPlayBtn');
    if (playPauseBtn) {
      playPauseBtn.addEventListener('click', () => {
        state.videoPlaying = !state.videoPlaying;
        playPauseBtn.textContent = state.videoPlaying ? '⏸' : '▶';
      });
    }
    const restartBtn = document.getElementById('restartVideoBtn');
    if (restartBtn) {
      restartBtn.addEventListener('click', () => {
        state.videoProgress = 0;
        state.videoPlaying = true;
        if (playPauseBtn) playPauseBtn.textContent = '⏸';
        setPhoneScene(0);
      });
    }

    document.getElementById('openCartBtn').addEventListener('click', () => {
      document.getElementById('cartDrawerBackdrop').hidden = false;
      updateCartCheckoutButtonsState();
    });
    document.getElementById('closeCartBtn').addEventListener('click', () => {
      document.getElementById('cartDrawerBackdrop').hidden = true;
    });
    document.getElementById('cartDrawerBackdrop').addEventListener('click', e => {
      if (e.target.id === 'cartDrawerBackdrop') {
        document.getElementById('cartDrawerBackdrop').hidden = true;
      }
    });
    ['cartCustomerName', 'cartCustomerPhone'].forEach(inpId => {
      const el = document.getElementById(inpId);
      if (el) {
        el.addEventListener('input', () => {
          el.classList.remove('input-invalid');
          const errEl = document.getElementById('cartValidationError');
          if (errEl) errEl.hidden = true;
          updateCartCheckoutButtonsState();
        });
      }
    });
    document.getElementById('checkoutWhatsappBtn').addEventListener('click', () => checkoutCart(true));
    document.getElementById('checkoutDirectBtn').addEventListener('click', () => checkoutCart(false));

    document.getElementById('cancelLookupForm').addEventListener('submit', handleBookingLookup);

    document.getElementById('closeLightboxBtn').addEventListener('click', () => {
      document.getElementById('lightboxModal').hidden = true;
    });
    document.getElementById('lightboxModal').addEventListener('click', e => {
      if (e.target.id === 'lightboxModal') {
        document.getElementById('lightboxModal').hidden = true;
      }
    });
  }

  document.addEventListener('DOMContentLoaded', async () => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw-alerts.js').catch(() => {});
    }
    hydrateHeroBackground();
    initEvents();
    applyLanguage(state.lang);
    await fetchPublicConfig();
    await fetchServerState(state.selectedDateStr);
    startAutoPhoneVideoLoop();
    setInterval(updateLiveClockAndOpenStatus, 1000);
    renderClientLiveBookingBar();
    checkTrackedBookingsTimeAndAlerts();
    setInterval(checkTrackedBookingsTimeAndAlerts, 20000);

    // Instant live Barber Call alert when Barber taps "🔔 إشعار الزبون" in Admin Dashboard!
    window.addEventListener('sola:client-call-alert', ev => {
      const incoming = ev && ev.detail;
      if (!incoming) return;
      const list = loadMyTrackedBookings();
      const match = list.find(x => x.id === incoming.id || x.code === incoming.code);
      if (match && match.status !== 'cancelled' && match.status !== 'completed') {
        const ts = Number(incoming.notifiedAtMs || incoming.callAlertNow) || Date.now();
        if (ts > (Number(match.lastBarberCallMs) || 0)) {
          match.lastBarberCallMs = ts;
          saveMyTrackedBookings(list);
          triggerClientTurnAlert(match, 'barber_call');
        }
      }
    });

    // Live cross-device synchronization: update slots & counters immediately when another customer books!
    window.addEventListener('sola:cloud-sync-updated', () => {
      if (state.selectedDateStr) {
        fetchServerState(state.selectedDateStr);
      }
      fetchPublicConfig();
      checkTrackedBookingsTimeAndAlerts();
    });

    // Periodic background refresh & tab visibility refresh so all phones stay 100% in sync
    setInterval(() => {
      if (!document.hidden && state.selectedDateStr) {
        fetchServerState(state.selectedDateStr);
      }
    }, 10000);

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        if (state.selectedDateStr) fetchServerState(state.selectedDateStr);
        checkTrackedBookingsTimeAndAlerts();
      }
    });
  });
})();
