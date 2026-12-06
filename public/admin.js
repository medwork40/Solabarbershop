(function () {
  'use strict';

  // XSS HTML Escaper (#9): sanitizes all untrusted customer & dynamic strings before any innerHTML interpolation!
  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function resolveAdminImg(rawPath) {
    if (!rawPath) return '';
    const str = String(rawPath).trim();
    if (str.startsWith('data:image/')) return str;
    if (str.startsWith('tgimg:')) {
      const p = str.slice(6);
      try {
        const cached = localStorage.getItem('sola_img_cache_' + p);
        if (cached) return cached;
      } catch (_) {}
      return resolveAdminImg('prod-pomade.jpg');
    }
    const baseName = str.split('?')[0].split('#')[0].split('/').pop();
    if (window.SOLA_IMAGES && baseName && window.SOLA_IMAGES[baseName]) {
      return window.SOLA_IMAGES[baseName];
    }
    if (str.startsWith('/images/')) return '.' + str;
    return str;
  }

  function bindAdminCloudImg(imgEl, rawPath) {
    if (!imgEl || !rawPath) return;
    imgEl.src = resolveAdminImg(rawPath);
    if (String(rawPath).startsWith('tgimg:') && typeof window.resolveSolaCloudImg === 'function') {
      window.resolveSolaCloudImg(rawPath).then(realSrc => {
        if (realSrc) imgEl.src = realSrc;
      });
    }
  }

  // Client-side Canvas JPEG optimizer so any smartphone camera photo (even 10MB!) compresses cleanly into ~22-38KB HD JPEG for instant cloud sync!
  function compressImageFileToDataUri(file, maxWidth = 720, quality = 0.68) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('READ_ERR'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => resolve(reader.result);
        img.onload = () => {
          let w = img.width || maxWidth;
          let h = img.height || maxWidth;
          if (w > maxWidth) {
            h = Math.round((h * maxWidth) / w);
            w = maxWidth;
          }
          if (h > maxWidth) {
            w = Math.round((w * maxWidth) / h);
            h = maxWidth;
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          // Fill subtle dark background so transparent PNGs render cleanly as JPEG
          ctx.fillStyle = '#121218';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);

          let q = quality;
          let out = canvas.toDataURL('image/jpeg', q);
          while (out.length > 48000 && q > 0.36) {
            q -= 0.12;
            out = canvas.toDataURL('image/jpeg', q);
          }
          if (out.length > 52000) {
            const smallCanvas = document.createElement('canvas');
            smallCanvas.width = Math.round(w * 0.72);
            smallCanvas.height = Math.round(h * 0.72);
            const sctx = smallCanvas.getContext('2d');
            sctx.fillStyle = '#121218';
            sctx.fillRect(0, 0, smallCanvas.width, smallCanvas.height);
            sctx.drawImage(img, 0, 0, smallCanvas.width, smallCanvas.height);
            out = smallCanvas.toDataURL('image/jpeg', 0.55);
          }
          resolve(out);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  let prodImagePreparingPromise = null;

  const state = {
    authenticated: false,
    csrfToken: '',
    fallbackToken: '',
    data: null,
    activeTab: 'overview',
    pendingImageBase64: '',
    pendingHeroImage: '',
    vibeCardsDraft: [],
    faqItemsDraft: [],
    blockedDatesDraft: []
  };

  const TAB_TITLES = {
    overview: 'الإحصائيات والنظرة العامة',
    bookings: 'إدارة جميع الحجوزات',
    products: 'إدارة منتوجات المتجر (إضافة وتعديل)',
    orders: 'طلبات شراء المنتوجات',
    services: 'التحكم في الخدمات والأسعار',
    appearance: 'صور الموقع، المعرض، النصوص والأسئلة الشائعة',
    settings: 'إعدادات الموقع وحماية حساب الأدمين'
  };

  function toast(msg) {
    const el = document.getElementById('adminToast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => {
      el.hidden = true;
    }, 2800);
  }

  async function api(url, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    };
    if (state.csrfToken) {
      headers['X-CSRF-Token'] = state.csrfToken;
    }
    if (state.fallbackToken) {
      headers.Authorization = `Bearer ${state.fallbackToken}`;
    }
    const res = await fetch(url, { ...options, headers, credentials: 'same-origin' });
    if (res.status === 401 && !url.endsWith('/login')) {
      forceLogout();
      throw new Error('UNAUTHORIZED');
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json.error || 'REQUEST_FAILED');
    }
    return json;
  }

  function showLoginScreen() {
    document.getElementById('adminLoginScreen').hidden = false;
    document.getElementById('adminDashboardShell').hidden = true;
  }

  function showDashboardScreen() {
    document.getElementById('adminLoginScreen').hidden = true;
    document.getElementById('adminDashboardShell').hidden = false;
  }

  function forceLogout() {
    state.authenticated = false;
    state.csrfToken = '';
    state.fallbackToken = '';
    showLoginScreen();
  }

  // Switch active dashboard tab
  function switchTab(tabKey) {
    state.activeTab = tabKey;
    document.querySelectorAll('.nav-tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tabKey);
    });
    document.querySelectorAll('.tab-panel').forEach(panel => {
      panel.classList.toggle('active', panel.id === `tab-${tabKey}`);
    });
    const titleEl = document.getElementById('currentTabTitle');
    if (titleEl) titleEl.textContent = TAB_TITLES[tabKey] || '';
    document.getElementById('adminSidebar').classList.remove('open');
  }

  function getServiceNameAr(id) {
    if (!state.data || !state.data.services) return id;
    const found = state.data.services.find(s => s.id === id);
    return found ? `${found.icon || ''} ${found.nameAr}` : id;
  }

  function statusLabel(st) {
    if (st === 'confirmed') return '<span class="status-badge status-confirmed">مؤكد</span>';
    if (st === 'completed') return '<span class="status-badge status-completed">مكتمل ✓</span>';
    if (st === 'cancelled') return '<span class="status-badge status-cancelled">ملغى</span>';
    if (st === 'pending') return '<span class="status-badge status-pending">قيد المعالجة</span>';
    if (st === 'delivered') return '<span class="status-badge status-delivered">تم التسليم ✓</span>';
    return `<span class="status-badge">${esc(st)}</span>`;
  }

  // Load full dashboard payload from server (validates HttpOnly session cookie directly)
  async function loadDashboard() {
    try {
      const payload = await api('/api/admin/dashboard');
      state.data = payload;
      state.authenticated = true;
      if (payload.csrfToken) state.csrfToken = payload.csrfToken;
      showDashboardScreen();
      renderAll();
    } catch (err) {
      showLoginScreen();
    }
  }

  function renderAll() {
    if (!state.data) return;
    const { stats, adminUsername, todayDate } = state.data;

    document.getElementById('adminNameBadge').textContent = adminUsername;
    document.getElementById('todayDateSubtitle').textContent = `تاريخ اليوم: ${todayDate} • متصل بالخادم مباشرة`;

    // Sidebar badges
    document.getElementById('badgeBookingsCount').textContent = String(stats.confirmedCount);
    document.getElementById('badgeProductsCount').textContent = String(state.data.products.length);
    document.getElementById('badgeOrdersCount').textContent = String(stats.pendingOrdersCount);

    // KPIs
    document.getElementById('kpiTodayBookings').textContent = String(stats.todayCount);
    document.getElementById('kpiActiveBookings').textContent = String(stats.confirmedCount + stats.completedCount);
    document.getElementById('kpiBookingsRev').textContent = `${stats.bookingsRevenue.toLocaleString('en-US')} د.م`;
    document.getElementById('kpiStoreRev').textContent = `${stats.storeRevenue.toLocaleString('en-US')} د.م`;
    document.getElementById('kpiPublicCounter').textContent = stats.publicCounterValue.toLocaleString('en-US');
    document.getElementById('kpiPendingOrders').textContent = String(stats.pendingOrdersCount);

    renderOverviewRecent();
    renderBookingsTable();
    renderProductsGrid();
    renderOrdersTable();
    renderServicesList();
    populateAppearanceStudio();
    populateSettingsForm();
  }

  // Helper: Send instant live web push call + open ready WhatsApp message for customer!
  async function notifyCustomerTurnReady(bk, openWhatsappToo = false) {
    const salonName = (state.data && state.data.settings && state.data.settings.salonName) || 'SOLA BARBERSHOP';
    const mapCoords = (state.data && state.data.settings && state.data.settings.mapCoords) || '35.758891,-5.848048';
    const mapLink = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapCoords)}`;

    try {
      await api(`/api/admin/bookings/${bk.id}/notify`, { method: 'POST', body: '{}' });
      toast(`🔔 تم إرسال إشعار مباشر لهاتف الزبون (${bk.name}) أن دوره جاهز الآن!`);
    } catch (_) {
      toast('⚠️ تعذر إرسال الإشعار المباشر، يمكنك إرساله عبر واتساب');
    }

    if (openWhatsappToo) {
      const cleanPhone = String(bk.phone || '').replace(/\D/g, '');
      const waPhone = cleanPhone.startsWith('0') ? '212' + cleanPhone.slice(1) : cleanPhone;
      const srvs = (bk.services || []).map(getServiceNameAr).join(' + ');
      const msg = [
        `💈 *${salonName}* — طنجة`,
        `مرحباً *${bk.name}* 👋`,
        `🔔 *حان وقت حلاقتك الآن! الكرسي جاهز لاستقبالك.*`,
        `🔖 كود الحجز: *${bk.code}*`,
        `⏰ الموعد: *${bk.time}* (${srvs})`,
        `📍 موقع الصالون: ${mapLink}`,
        `مرحباً بك، نحن في انتظارك! ✨`
      ].join('\n');
      window.open(`https://wa.me/${waPhone}?text=${encodeURIComponent(msg)}`, '_blank');
    }
    loadDashboard();
  }

  // 1. Overview Recent Bookings
  function renderOverviewRecent() {
    const box = document.getElementById('overviewRecentBookings');
    if (!box) return;
    const list = (state.data.bookings || []).slice(0, 6);
    if (list.length === 0) {
      box.innerHTML = `<p class="muted-txt">لا توجد حجوزات بعد.</p>`;
      return;
    }
    box.innerHTML = '';
    list.forEach(bk => {
      const srvs = (bk.services || []).map(getServiceNameAr).join(' + ');
      const row = document.createElement('div');
      row.className = 'compact-row';
      row.innerHTML = `
        <div>
          <strong>${esc(bk.code)} — ${esc(bk.name)}</strong>
          <div class="muted-txt">${esc(srvs)} • 📅 ${esc(bk.date)} ⏰ <b dir="ltr">${esc(bk.time)}</b></div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          ${bk.status === 'confirmed' ? `<button type="button" class="btn btn-outline btn-sm ov-notify-btn" title="إرسال إشعار للزبون بأن دوره وصل">🔔 إشعار الزبون</button>` : ''}
          <strong class="gold-txt">${esc(bk.totalPrice)} د.م</strong>
          ${statusLabel(bk.status)}
        </div>
      `;
      const nBtn = row.querySelector('.ov-notify-btn');
      if (nBtn) {
        nBtn.addEventListener('click', () => notifyCustomerTurnReady(bk, false));
      }
      box.appendChild(row);
    });
  }

  // 2. Bookings Table
  function renderBookingsTable() {
    const tbody = document.getElementById('adminBookingsTableBody');
    if (!tbody) return;

    const searchQ = document.getElementById('bookingSearchFilter').value.trim().toLowerCase();
    const dateFilter = document.getElementById('bookingDateFilter').value;
    const statusFilter = document.getElementById('bookingStatusFilter').value;

    const filtered = (state.data.bookings || []).filter(bk => {
      if (statusFilter !== 'all' && bk.status !== statusFilter) return false;
      if (dateFilter && bk.date !== dateFilter) return false;
      if (searchQ) {
        const hay = `${bk.code} ${bk.name} ${bk.phone}`.toLowerCase();
        if (!hay.includes(searchQ)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:30px;">لا توجد حجوزات مطابقة للبحث.</td></tr>`;
      return;
    }

    tbody.innerHTML = '';
    filtered.forEach(bk => {
      const srvs = (bk.services || []).map(getServiceNameAr).join(' + ');
      const cleanPhone = String(bk.phone || '').replace(/\D/g, '');
      const waPhone = cleanPhone.startsWith('0') ? '212' + cleanPhone.slice(1) : cleanPhone;

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong class="gold-txt" dir="ltr">${esc(bk.code)}</strong></td>
        <td>
          <strong>${esc(bk.name)}</strong><br/>
          <a href="https://wa.me/${esc(waPhone)}" target="_blank" class="muted-txt" dir="ltr">💬 ${esc(bk.phone)}</a>
        </td>
        <td>${esc(srvs)}</td>
        <td>📅 ${esc(bk.date)}<br/>⏰ <b dir="ltr">${esc(bk.time)}</b></td>
        <td><strong>${esc(bk.totalPrice)} د.م</strong></td>
        <td>${statusLabel(bk.status)}</td>
        <td>
          <div class="row-btns">
            ${bk.status === 'confirmed' ? `<button type="button" class="btn btn-gold btn-sm act-notify" title="يرسل إشعار صوتي وشاشة فورية لهاتف الزبون بأن وقت حلاقته وصل">${bk.notifiedAtMs ? '🔔 تم الإشعار' : '🔔 نادِ الزبون'}</button>` : ''}
            ${bk.status === 'confirmed' ? `<button type="button" class="btn btn-outline btn-sm act-wa-remind" title="إرسال تذكير واتساب جاهز للزبون">💬 واتساب دوره</button>` : ''}
            ${bk.status === 'confirmed' ? `<button type="button" class="btn btn-success btn-sm act-complete">✓ حضر</button>` : ''}
            <button type="button" class="btn btn-outline btn-sm act-edit">تعديل</button>
            ${bk.status !== 'cancelled' ? `<button type="button" class="btn btn-danger btn-sm act-cancel">إلغاء</button>` : ''}
            <button type="button" class="btn btn-ghost btn-sm act-del" title="حذف نهائي">🗑</button>
          </div>
        </td>
      `;

      const notifyBtn = tr.querySelector('.act-notify');
      if (notifyBtn) {
        notifyBtn.addEventListener('click', () => notifyCustomerTurnReady(bk, false));
      }

      const waRemindBtn = tr.querySelector('.act-wa-remind');
      if (waRemindBtn) {
        waRemindBtn.addEventListener('click', () => notifyCustomerTurnReady(bk, true));
      }

      const compBtn = tr.querySelector('.act-complete');
      if (compBtn) {
        compBtn.addEventListener('click', async () => {
          await api(`/api/admin/bookings/${bk.id}`, {
            method: 'PUT',
            body: JSON.stringify({ status: 'completed' })
          });
          toast('تم تأكيد حضور الزبون ✓');
          loadDashboard();
        });
      }

      tr.querySelector('.act-edit').addEventListener('click', () => openBookingModal(bk));

      const cancelBtn = tr.querySelector('.act-cancel');
      if (cancelBtn) {
        cancelBtn.addEventListener('click', async () => {
          await api(`/api/admin/bookings/${bk.id}`, {
            method: 'PUT',
            body: JSON.stringify({ status: 'cancelled' })
          });
          toast('تم إلغاء الحجز وتحرير الوقت');
          loadDashboard();
        });
      }

      tr.querySelector('.act-del').addEventListener('click', async () => {
        await api(`/api/admin/bookings/${bk.id}`, { method: 'DELETE' });
        toast('تم حذف الحجز نهائياً');
        loadDashboard();
      });

      tbody.appendChild(tr);
    });
  }

  // Open Add/Edit Booking Modal
  function openBookingModal(bk = null) {
    document.getElementById('bookingModalTitle').textContent = bk ? `تعديل الحجز (${bk.code})` : 'إضافة حجز جديد يدوياً';
    document.getElementById('bkIdInput').value = bk ? bk.id : '';
    document.getElementById('bkName').value = bk ? bk.name : '';
    document.getElementById('bkPhone').value = bk ? bk.phone : '';
    document.getElementById('bkDate').value = bk ? bk.date : state.data.todayDate;
    document.getElementById('bkTime').value = bk ? bk.time : '15:00';
    document.getElementById('bkTotalPrice').value = bk ? bk.totalPrice : 70;
    document.getElementById('bkStatus').value = bk ? bk.status : 'confirmed';

    const wrap = document.getElementById('bkServicesCheckboxes');
    wrap.innerHTML = '';
    const selectedSet = new Set(bk ? bk.services : ['haircut']);

    (state.data.services || []).forEach(srv => {
      const lbl = document.createElement('label');
      lbl.className = 'srv-chk-pill';
      lbl.innerHTML = `
        <input type="checkbox" value="${esc(srv.id)}" data-price="${esc(srv.price)}" ${selectedSet.has(srv.id) ? 'checked' : ''} />
        <span>${esc(srv.icon)} ${esc(srv.nameAr)} (${esc(srv.price)} د.م)</span>
      `;
      lbl.querySelector('input').addEventListener('change', () => {
        let sum = 0;
        wrap.querySelectorAll('input:checked').forEach(chk => {
          sum += Number(chk.dataset.price) || 0;
        });
        document.getElementById('bkTotalPrice').value = sum;
      });
      wrap.appendChild(lbl);
    });

    document.getElementById('bookingModal').hidden = false;
  }

  // 3. Products Management Grid
  function renderProductsGrid() {
    const grid = document.getElementById('adminProductsGrid');
    if (!grid) return;
    const products = state.data.products || [];
    grid.innerHTML = '';

    products.forEach(prod => {
      const card = document.createElement('div');
      card.className = 'adm-prod-card' + (prod.active === false ? ' inactive' : '');
      card.innerHTML = `
        <div class="adm-prod-img">
          <span class="adm-prod-tag">${esc(prod.tagAr || 'منتوج')}</span>
          <img src="${esc(resolveAdminImg(prod.image))}" alt="${esc(prod.nameAr)}" />
        </div>
        <div class="adm-prod-body">
          <div>
            <h4>${esc(prod.nameAr)}</h4>
            <p class="muted-txt">${esc(prod.descAr || '')}</p>
          </div>
          <div>
            <div class="adm-prod-meta" style="margin-bottom:10px;">
              <span>${esc(prod.price)} د.م</span>
              <small class="muted-txt">المخزون: ${esc(prod.stock ?? 20)} • ${prod.active !== false ? '🟢 معروض' : '🔴 مخفي'}</small>
            </div>
            <div class="row-btns">
              <button type="button" class="btn btn-gold btn-sm edit-p">✏️ تعديل المنتوج</button>
              <button type="button" class="btn btn-ghost btn-sm toggle-p">${prod.active !== false ? 'إخفاء' : 'إظهار'}</button>
              <button type="button" class="btn btn-danger btn-sm del-p">حذف</button>
            </div>
          </div>
        </div>
      `;

      card.querySelector('.edit-p').addEventListener('click', () => openProductModal(prod));
      bindAdminCloudImg(card.querySelector('.adm-prod-img img'), prod.image);
      card.querySelector('.toggle-p').addEventListener('click', async () => {
        await api(`/api/admin/products/${prod.id}`, {
          method: 'PUT',
          body: JSON.stringify({ active: prod.active === false })
        });
        toast('تم تحديث حالة ظهور المنتوج بالموقع');
        loadDashboard();
      });
      card.querySelector('.del-p').addEventListener('click', async () => {
        await api(`/api/admin/products/${prod.id}`, { method: 'DELETE' });
        toast('تم حذف المنتوج من المتجر');
        loadDashboard();
      });

      grid.appendChild(card);
    });
  }

  function openProductModal(prod = null) {
    state.pendingImageBase64 = '';
    prodImagePreparingPromise = null;
    document.getElementById('productModalTitle').textContent = prod ? 'تعديل بيانات المنتوج' : 'إضافة منتوج جديد للمتجر';
    document.getElementById('prodIdInput').value = prod ? prod.id : '';
    const defaultImgPath = './images/prod-pomade.jpg';
    const rawImg = prod ? prod.image : defaultImgPath;
    const previewEl = document.getElementById('prodPreviewImg');
    bindAdminCloudImg(previewEl, rawImg);
    document.getElementById('prodImageUrlInput').value =
      String(rawImg || '').startsWith('data:image/') || String(rawImg || '').startsWith('tgimg:')
        ? '[صورة مخصصة محفوظة ✓]'
        : rawImg;
    document.getElementById('prodImageFileInput').value = '';

    document.getElementById('prodNameAr').value = prod ? prod.nameAr : '';
    document.getElementById('prodNameFr').value = prod ? prod.nameFr : '';
    document.getElementById('prodNameMa').value = prod ? prod.nameMa : '';
    document.getElementById('prodTagAr').value = prod ? prod.tagAr : 'جديد';
    document.getElementById('prodPrice').value = prod ? prod.price : 120;
    document.getElementById('prodStock').value = prod ? (prod.stock ?? 20) : 20;
    document.getElementById('prodDescAr').value = prod ? prod.descAr : '';
    document.getElementById('prodDescFr').value = prod ? prod.descFr : '';
    document.getElementById('prodActiveCheck').checked = prod ? prod.active !== false : true;

    document.getElementById('productModal').hidden = false;
  }

  // 4. Store Orders Table
  function renderOrdersTable() {
    const tbody = document.getElementById('adminOrdersTableBody');
    if (!tbody) return;
    const orders = state.data.orders || [];

    if (orders.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:30px;">لا توجد طلبات شراء مسجلة بعد.</td></tr>`;
      return;
    }

    tbody.innerHTML = '';
    orders.forEach(ord => {
      const itemsHtml = (ord.items || [])
        .map(i => `<div>• ${esc(i.name)} <b>(×${esc(i.qty)})</b></div>`)
        .join('');
      const dateShort = esc((ord.createdAt || '').slice(0, 16).replace('T', ' '));
      const cleanPhone = String(ord.customerPhone || '').replace(/\D/g, '');
      const waPhone = cleanPhone.startsWith('0') ? '212' + cleanPhone.slice(1) : cleanPhone;

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong class="gold-txt" dir="ltr">${esc(ord.orderCode)}</strong></td>
        <td>
          <strong>${esc(ord.customerName)}</strong><br/>
          ${ord.customerPhone ? `<a href="https://wa.me/${esc(waPhone)}" target="_blank" class="muted-txt" dir="ltr">💬 ${esc(ord.customerPhone)}</a>` : ''}
        </td>
        <td>${itemsHtml}</td>
        <td><strong class="gold-txt">${esc(ord.totalAmount)} د.م</strong></td>
        <td dir="ltr" class="muted-txt">${dateShort}</td>
        <td>${statusLabel(ord.status || 'pending')}</td>
        <td>
          <div class="row-btns">
            ${ord.status !== 'delivered' ? `<button type="button" class="btn btn-success btn-sm ord-deliver">✓ تم التسليم</button>` : ''}
            <button type="button" class="btn btn-danger btn-sm ord-del">🗑 حذف</button>
          </div>
        </td>
      `;

      const delivBtn = tr.querySelector('.ord-deliver');
      if (delivBtn) {
        delivBtn.addEventListener('click', async () => {
          await api(`/api/admin/orders/${ord.id}`, {
            method: 'PUT',
            body: JSON.stringify({ status: 'delivered' })
          });
          toast('تم تحديث الطلب إلى: تم التسليم ✓');
          loadDashboard();
        });
      }

      tr.querySelector('.ord-del').addEventListener('click', async () => {
        await api(`/api/admin/orders/${ord.id}`, { method: 'DELETE' });
        toast('تم حذف الطلب');
        loadDashboard();
      });

      tbody.appendChild(tr);
    });
  }

  // 5. Services & Prices List
  function renderServicesList() {
    const container = document.getElementById('adminServicesList');
    if (!container) return;
    const services = state.data.services || [];
    container.innerHTML = '';

    services.forEach(srv => {
      const card = document.createElement('div');
      card.className = 'adm-srv-card';
      card.innerHTML = `
        <div class="adm-srv-top">
          <div style="display:flex;align-items:center;gap:10px;">
            <span class="adm-srv-icon">${esc(srv.icon || '💈')}</span>
            <div>
              <h4>${esc(srv.nameAr)}</h4>
              <small class="muted-txt">${esc(srv.nameFr)} • ${esc(srv.nameMa)}</small>
            </div>
          </div>
          <strong class="gold-txt" style="font-size:1.25rem;">${esc(srv.price)} د.م</strong>
        </div>
        <p class="muted-txt">${esc(srv.descAr || '')}</p>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;">
          <small class="muted-txt">⏱ ${esc(srv.durationMin)} دقيقة • ${srv.active !== false ? '🟢 مفعلة' : '🔴 معطلة'}</small>
          <div class="row-btns">
            <button type="button" class="btn btn-gold btn-sm edit-srv">✏️ تعديل السعر والبيانات</button>
            <button type="button" class="btn btn-danger btn-sm del-srv">🗑</button>
          </div>
        </div>
      `;

      card.querySelector('.edit-srv').addEventListener('click', () => openServiceModal(srv));
      card.querySelector('.del-srv').addEventListener('click', async () => {
        await api(`/api/admin/services/${srv.id}`, { method: 'DELETE' });
        toast('تم حذف الخدمة');
        loadDashboard();
      });

      container.appendChild(card);
    });
  }

  function openServiceModal(srv = null) {
    document.getElementById('serviceModalTitle').textContent = srv ? `تعديل خدمة: ${srv.nameAr}` : 'إضافة خدمة حلاقة جديدة';
    document.getElementById('srvIdInput').value = srv ? srv.id : '';
    document.getElementById('srvIcon').value = srv ? srv.icon : '💈';
    document.getElementById('srvPrice').value = srv ? srv.price : 60;
    document.getElementById('srvDuration').value = srv ? srv.durationMin : 30;
    document.getElementById('srvNameAr').value = srv ? srv.nameAr : '';
    document.getElementById('srvNameFr').value = srv ? srv.nameFr : '';
    document.getElementById('srvNameMa').value = srv ? srv.nameMa : '';
    document.getElementById('srvDescAr').value = srv ? srv.descAr : '';
    const srvDescFrEl = document.getElementById('srvDescFr');
    if (srvDescFrEl) srvDescFrEl.value = srv ? (srv.descFr || srv.descAr || '') : '';
    document.getElementById('srvActiveCheck').checked = srv ? srv.active !== false : true;

    document.getElementById('serviceModal').hidden = false;
  }

  // 5.5 Appearance Studio: Hero Image, Vibe Gallery Cards, Hero/Store Texts, Map Coords & FAQ
  function getDefaultVibeDraft() {
    return [
      { image: 'hero-salon.jpg', titleAr: 'تصميم ملكي فاخر', descAr: 'ديكور عصري بلمسات ذهبية وكراسي حلاقة مريحة تمنحك الاسترخاء التام.' },
      { image: 'vibe-1.jpg', titleAr: 'دقة واحترافية عالية', descAr: 'أحدث معدات الحلاقة والتدريج مع تعقيم كامل للأدوات قبل كل زبون.' },
      { image: 'vibe-2.jpg', titleAr: 'طقوس الفوطة الساخنة', descAr: 'عناية كلاسيكية باللحية بالبخار والزيوت المغربية الطبيعية المهدئة.' },
      { image: 'vibe-3.jpg', titleAr: 'تنظيف وعناية بالبشرة', descAr: 'أجهزة بخار وأقنعة نقية لتجديد نضارة الوجه وإزالة الإرهاق.' }
    ];
  }

  function getDefaultFaqDraft() {
    return [
      { qAr: 'كيف أؤكد موعدي عند الوصول إلى الصالون؟', aAr: 'بمجرد تسجيل حجزك في الموقع تنبثق لك بطاقة تذكرة الحجز وبها رقم الموعد. فقط التقط لها لقطة شاشة (Screenshot) وأظهرها للحلاق عند وصولك.' },
      { qAr: 'هل يمكنني اختيار أكثر من خدمة في حجز واحد؟', aAr: 'نعم بالتأكيد! يمكنك جمع حلاقة الرأس، حلاقة اللحية، تنظيف البشرة، التعديل، أو بروتين الشعر في نفس الحجز وسيحسب الموقع السعر تلقائياً.' },
      { qAr: 'ماذا أفعل إذا أردت إلغاء الحجز أو تغيير وقتي؟', aAr: 'توجه إلى قسم "إلغاء الحجز" في الموقع، أدخل رقم هاتفك أو كود الحجز (SOLA-XXXX) واضغط إلغاء مجاناً، ثم يمكنك اختيار موعد جديد يناسبك.' },
      { qAr: 'هل الدفع يتم عبر الإنترنت أم في الصالون؟', aAr: 'الحجز عبر الموقع مجاني تماماً بدون بطاقة بنكية، والدفع يتم مباشرة في الصالون بعد انتهاء خدمتك ورضاك التام.' },
      { qAr: 'كيف أستلم منتوجات متجر الصالون؟', aAr: 'يمكنك طلب المنتوجات من المتجر واستلامها مباشرة عند زيارتك للصالون في طنجة أو التنسيق عبر واتساب للتوصيل.' }
    ];
  }

  function populateAppearanceStudio() {
    const s = (state.data && state.data.settings) || {};
    state.pendingHeroImage = '';

    const heroRaw = s.heroImage || 'hero-salon.jpg';
    const heroPreview = document.getElementById('admHeroPreviewImg');
    const heroUrlInp = document.getElementById('admHeroUrlInput');
    if (heroPreview) bindAdminCloudImg(heroPreview, heroRaw);
    if (heroUrlInp) heroUrlInp.value = heroRaw;

    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.value = v || '';
    };

    setVal('admHeroBadgeAr', s.heroBadgeAr || 'طنجة • الفخامة في أدق التفاصيل');
    setVal('admHeroTitleStartAr', s.heroTitleStartAr || 'أسلوبك يبدأ من');
    setVal('admHeroSubtitleAr', s.heroSubtitleAr || 'تجربة حلاقة وعناية رجالية استثنائية تجمع بين الحرفية العالية، الأجواء الراقية، والحجز الفوري بالوقت الحقيقي.');
    setVal('admStoreTitleAr', s.storeTitleAr || 'متجر منتوجات Sola Barbershop');
    setVal('admStoreSubtitleAr', s.storeSubtitleAr || 'منتوجات أصلية مختارة بعناية للحفاظ على أناقة شعرك، لحيتك، وبشرتك كل يوم في المنزل.');
    setVal('admMapCoords', s.mapCoords || '35.758891,-5.848048');
    setVal('admInstaHandle', s.instagramHandle || '@barbershopsola');

    state.vibeCardsDraft = Array.isArray(s.vibeCards) && s.vibeCards.length > 0
      ? s.vibeCards.map(c => ({ ...c }))
      : getDefaultVibeDraft();

    state.faqItemsDraft = Array.isArray(s.faqItems) && s.faqItems.length > 0
      ? s.faqItems.map(f => ({ ...f }))
      : getDefaultFaqDraft();

    renderAdminVibeCardsEditor();
    renderAdminFaqEditor();
  }

  function renderAdminVibeCardsEditor() {
    const grid = document.getElementById('adminVibeCardsEditor');
    if (!grid) return;
    grid.innerHTML = '';

    state.vibeCardsDraft.forEach((card, idx) => {
      const box = document.createElement('div');
      box.className = 'adm-vibe-edit-card';
      box.innerHTML = `
        <div class="adm-vibe-img-preview">
          <img alt="Vibe ${idx + 1}" />
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <label class="btn btn-gold btn-sm" style="cursor:pointer;flex:1;justify-content:center;">
            📷 تغيير الصورة
            <input type="file" accept="image/*" class="vibe-file-inp" hidden />
          </label>
          ${state.vibeCardsDraft.length > 1 ? `<button type="button" class="btn btn-danger btn-sm del-vibe-btn" title="حذف البطاقة">🗑</button>` : ''}
        </div>
        <input type="text" class="vibe-url-inp" dir="ltr" placeholder="رابط الصورة أو اسمها" value="${esc(card.image || '')}" />
        <input type="text" class="vibe-title-inp" placeholder="عنوان الصورة (مثال: تصميم ملكي فاخر)" value="${esc(card.titleAr || '')}" />
        <textarea rows="2" class="vibe-desc-inp" placeholder="وصف الصورة">${esc(card.descAr || '')}</textarea>
      `;

      const imgEl = box.querySelector('img');
      bindAdminCloudImg(imgEl, card.image || 'vibe-1.jpg');

      const urlInp = box.querySelector('.vibe-url-inp');
      box.querySelector('.vibe-file-inp').addEventListener('change', async e => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const dataUri = await compressImageFileToDataUri(file, 860, 0.72);
        state.vibeCardsDraft[idx].image = dataUri;
        imgEl.src = dataUri;
        urlInp.value = '[صورة مرفوعة من جهازك ✓]';
        toast('تم تجهيز الصورة — اضغط حفظ التعديلات لنشرها ✓');
      });

      urlInp.addEventListener('input', e => {
        const val = e.target.value.trim();
        if (val && !val.startsWith('[')) {
          state.vibeCardsDraft[idx].image = val;
          bindAdminCloudImg(imgEl, val);
        }
      });

      box.querySelector('.vibe-title-inp').addEventListener('input', e => {
        state.vibeCardsDraft[idx].titleAr = e.target.value;
      });
      box.querySelector('.vibe-desc-inp').addEventListener('input', e => {
        state.vibeCardsDraft[idx].descAr = e.target.value;
      });

      const delBtn = box.querySelector('.del-vibe-btn');
      if (delBtn) {
        delBtn.addEventListener('click', () => {
          state.vibeCardsDraft.splice(idx, 1);
          renderAdminVibeCardsEditor();
        });
      }

      grid.appendChild(box);
    });
  }

  function renderAdminFaqEditor() {
    const list = document.getElementById('adminFaqEditorList');
    if (!list) return;
    list.innerHTML = '';

    state.faqItemsDraft.forEach((item, idx) => {
      const card = document.createElement('div');
      card.className = 'adm-faq-edit-card';
      card.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong class="gold-txt">السؤال #${idx + 1}</strong>
          ${state.faqItemsDraft.length > 1 ? `<button type="button" class="btn btn-danger btn-sm del-faq-btn">🗑 حذف السؤال</button>` : ''}
        </div>
        <input type="text" class="faq-q-inp" placeholder="اكتب السؤال هنا..." value="${esc(item.qAr || '')}" />
        <textarea rows="2" class="faq-a-inp" placeholder="اكتب الجواب هنا...">${esc(item.aAr || '')}</textarea>
      `;

      card.querySelector('.faq-q-inp').addEventListener('input', e => {
        state.faqItemsDraft[idx].qAr = e.target.value;
      });
      card.querySelector('.faq-a-inp').addEventListener('input', e => {
        state.faqItemsDraft[idx].aAr = e.target.value;
      });

      const delBtn = card.querySelector('.del-faq-btn');
      if (delBtn) {
        delBtn.addEventListener('click', () => {
          state.faqItemsDraft.splice(idx, 1);
          renderAdminFaqEditor();
        });
      }

      list.appendChild(card);
    });
  }

  // 6. Settings & Working Hours Editor
  function populateSettingsForm() {
    const s = state.data.settings || {};
    document.getElementById('setSalonName').value = s.salonName || 'SOLA BARBERSHOP';
    document.getElementById('setBaseCounter').value = s.baseHistoricalClients ?? 0;
    document.getElementById('setPhoneDisplay').value = s.phoneDisplay || '+212 715-962484';
    document.getElementById('setWhatsappNumber').value = s.whatsappNumber || '212715962484';
    document.getElementById('setInstagramUrl').value = s.instagramUrl || 'https://www.instagram.com/barbershopsola';
    document.getElementById('setBookingEnabled').value = s.bookingEnabled === false ? 'false' : 'true';

    state.blockedDatesDraft = [...(s.blockedDates || [])];
    renderBlockedDatesChips();

    // Working hours
    const whContainer = document.getElementById('adminWorkingHoursEditor');
    whContainer.innerHTML = '';
    (s.workingHours || []).forEach((wh, idx) => {
      const row = document.createElement('div');
      row.className = 'wh-edit-row';
      row.innerHTML = `
        <strong>${esc(wh.dayAr)}</strong>
        <input type="text" class="wh-ar-inp" data-idx="${idx}" value="${esc(wh.hoursAr)}" />
        <label style="display:flex;align-items:center;gap:5px;font-size:0.82rem;">
          <input type="checkbox" class="wh-open-chk" data-idx="${idx}" ${wh.isOpen !== false ? 'checked' : ''} />
          مفتوح
        </label>
      `;
      whContainer.appendChild(row);
    });

    document.getElementById('credNewUsername').value = state.data.adminUsername || 'admin';

    // Populate Telegram Bot configuration fields
    const tgChk = document.getElementById('tgEnabledCheck');
    const tgTokenInp = document.getElementById('tgBotTokenInput');
    const tgChatInp = document.getElementById('tgChatIdInput');
    if (tgChk) tgChk.checked = s.telegramEnabled !== false;
    if (tgTokenInp) tgTokenInp.value = s.telegramBotToken || '';
    if (tgChatInp) tgChatInp.value = s.telegramChatId || '';

    // Populate Ads.txt & AdSense configuration fields
    const adsClientInp = document.getElementById('adsenseClientInput');
    const adsTxtInp = document.getElementById('adsTxtContentInput');
    if (adsClientInp) adsClientInp.value = s.adsenseClientId || '';
    if (adsTxtInp) adsTxtInp.value = s.adsTxtContent || 'google.com, pub-0000000000000000, DIRECT, f08c47fec0942fa0';
  }

  function renderBlockedDatesChips() {
    const wrap = document.getElementById('blockedDatesChips');
    if (!wrap) return;
    wrap.innerHTML = '';
    state.blockedDatesDraft.forEach(dt => {
      const chip = document.createElement('span');
      chip.className = 'bdate-chip';
      chip.innerHTML = `<span>🚫 ${dt}</span> <button type="button">✕</button>`;
      chip.querySelector('button').addEventListener('click', () => {
        state.blockedDatesDraft = state.blockedDatesDraft.filter(x => x !== dt);
        renderBlockedDatesChips();
      });
      wrap.appendChild(chip);
    });
  }

  // Setup Event Listeners
  function initEvents() {
    // Password visibility toggle
    document.getElementById('togglePwBtn').addEventListener('click', () => {
      const inp = document.getElementById('loginPassword');
      inp.type = inp.type === 'password' ? 'text' : 'password';
    });

    // Login Form Submit
    document.getElementById('adminLoginForm').addEventListener('submit', async e => {
      e.preventDefault();
      const errBox = document.getElementById('loginErrorMsg');
      errBox.hidden = true;
      const username = document.getElementById('loginUsername').value.trim();
      const password = document.getElementById('loginPassword').value;

      try {
        const res = await api('/api/admin/login', {
          method: 'POST',
          body: JSON.stringify({ username, password })
        });
        state.authenticated = true;
        if (res.csrfToken) state.csrfToken = res.csrfToken;
        if (res.token) state.fallbackToken = res.token;
        document.getElementById('loginPassword').value = '';
        await loadDashboard();
        toast('مرحباً بك في لوحة تحكم Sola Barbershop المؤمّنة!');
      } catch (err) {
        errBox.textContent =
          err.message === 'TOO_MANY_REQUESTS'
            ? '🛡️ تم إيقاف المحاولات مؤقتاً لمدة 15 دقيقة لحماية الحساب.'
            : 'اسم المستخدم أو كلمة المرور غير صحيحة!';
        errBox.hidden = false;
      }
    });

    // Logout
    document.getElementById('adminLogoutBtn').addEventListener('click', async () => {
      try {
        await api('/api/admin/logout', { method: 'POST' });
      } catch (_) {}
      forceLogout();
    });

    // Sidebar Tabs
    document.querySelectorAll('.nav-tab').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    document.querySelectorAll('[data-goto]').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.goto));
    });

    document.getElementById('mobSidebarBtn').addEventListener('click', () => {
      document.getElementById('adminSidebar').classList.toggle('open');
    });

    document.getElementById('refreshDashboardBtn').addEventListener('click', () => {
      loadDashboard().then(() => toast('تم تحديث جميع البيانات ✓'));
    });

    // Close modals
    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.addEventListener('click', () => {
        document.getElementById(btn.dataset.close).hidden = true;
      });
    });

    // Bookings Filters
    ['bookingSearchFilter', 'bookingDateFilter', 'bookingStatusFilter'].forEach(id => {
      document.getElementById(id).addEventListener('input', renderBookingsTable);
      document.getElementById(id).addEventListener('change', renderBookingsTable);
    });
    document.getElementById('clearBookingFiltersBtn').addEventListener('click', () => {
      document.getElementById('bookingSearchFilter').value = '';
      document.getElementById('bookingDateFilter').value = '';
      document.getElementById('bookingStatusFilter').value = 'all';
      renderBookingsTable();
    });

    // Open Modals Buttons
    document.getElementById('openNewBookingModalBtn').addEventListener('click', () => openBookingModal(null));
    document.getElementById('quickAddBookingBtn').addEventListener('click', () => openBookingModal(null));
    document.getElementById('openAddProductModalBtn').addEventListener('click', () => openProductModal(null));
    document.getElementById('quickAddProductBtn').addEventListener('click', () => openProductModal(null));
    document.getElementById('openAddServiceModalBtn').addEventListener('click', () => openServiceModal(null));

    // Image file reader for Product upload (auto-compressed HD JPEG for instant cloud sync!)
    document.getElementById('prodImageFileInput').addEventListener('change', e => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      toast('⏳ جاري تجهيز وضغط الصورة...');
      prodImagePreparingPromise = compressImageFileToDataUri(file, 720, 0.68)
        .then(compressedDataUri => {
          state.pendingImageBase64 = compressedDataUri;
          document.getElementById('prodPreviewImg').src = compressedDataUri;
          document.getElementById('prodImageUrlInput').value = '[صورة جديدة جاهزة للحفظ ✓]';
          toast('✓ تم تجهيز صورة المنتوج — اضغط «حفظ المنتوج» لتثبيتها');
          return compressedDataUri;
        })
        .finally(() => {
          prodImagePreparingPromise = null;
        });
    });

    document.getElementById('prodImageUrlInput').addEventListener('input', e => {
      const v = e.target.value.trim();
      if (v && !v.startsWith('[')) {
        state.pendingImageBase64 = '';
        bindAdminCloudImg(document.getElementById('prodPreviewImg'), v);
      }
    });

    // Submit Product Form (Create or Update)
    document.getElementById('productForm').addEventListener('submit', async e => {
      e.preventDefault();
      const submitBtn = e.target.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;

      try {
        // If user clicked Save immediately while image was still compressing, wait for compression to finish!
        if (prodImagePreparingPromise) {
          await prodImagePreparingPromise;
        }
        toast('⏳ جاري رفع وحفظ صورة وبيانات المنتوج...');

        const id = document.getElementById('prodIdInput').value;
        const existingProd = id ? (state.data.products || []).find(x => x.id === id) : null;
        const nameAr = document.getElementById('prodNameAr').value.trim();
        const nameFr = document.getElementById('prodNameFr').value.trim() || nameAr;
        const nameMa = document.getElementById('prodNameMa').value.trim() || nameFr;
        const descAr = document.getElementById('prodDescAr').value.trim();
        const descFr = document.getElementById('prodDescFr').value.trim() || descAr;
        const tagAr = document.getElementById('prodTagAr').value.trim() || 'جديد';

        const urlFieldVal = document.getElementById('prodImageUrlInput').value.trim();
        const finalImgField = state.pendingImageBase64
          ? state.pendingImageBase64
          : (!urlFieldVal || urlFieldVal.startsWith('[')
              ? (existingProd ? existingProd.image : './images/prod-pomade.jpg')
              : urlFieldVal);

        const payload = {
          nameAr,
          nameFr,
          nameMa,
          tagAr,
          tagFr: tagAr,
          tagMa: tagAr,
          descAr,
          descFr,
          descMa: descFr,
          price: Number(document.getElementById('prodPrice').value) || 100,
          stock: Number(document.getElementById('prodStock').value) || 0,
          active: document.getElementById('prodActiveCheck').checked,
          image: finalImgField,
          imageBase64: state.pendingImageBase64 || undefined
        };

        if (id) {
          await api(`/api/admin/products/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
          toast('✅ تم حفظ وتغيير صورة وبيانات المنتوج بنجاح!');
        } else {
          await api('/api/admin/products', { method: 'POST', body: JSON.stringify(payload) });
          toast('✅ تمت إضافة المنتوج الجديد وصورته لمتجر الموقع!');
        }

        state.pendingImageBase64 = '';
        document.getElementById('productModal').hidden = true;
        await loadDashboard();
      } catch (err) {
        toast('⚠️ حدث خطأ أثناء حفظ المنتوج، حاول مرة أخرى');
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    // Submit Service Form
    document.getElementById('serviceForm').addEventListener('submit', async e => {
      e.preventDefault();
      const id = document.getElementById('srvIdInput').value;
      const nameAr = document.getElementById('srvNameAr').value.trim();
      const nameFr = document.getElementById('srvNameFr').value.trim() || nameAr;
      const nameMa = document.getElementById('srvNameMa').value.trim() || nameFr;
      const descAr = document.getElementById('srvDescAr').value.trim();
      const srvDescFrEl = document.getElementById('srvDescFr');
      const descFr = (srvDescFrEl && srvDescFrEl.value.trim()) || descAr;

      const payload = {
        icon: document.getElementById('srvIcon').value.trim() || '💈',
        price: Number(document.getElementById('srvPrice').value) || 50,
        durationMin: Number(document.getElementById('srvDuration').value) || 30,
        nameAr,
        nameFr,
        nameMa,
        descAr,
        descFr,
        descMa: descFr,
        active: document.getElementById('srvActiveCheck').checked
      };

      if (id) {
        await api(`/api/admin/services/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
        toast('تم تحديث بيانات وسعر الخدمة ✓');
      } else {
        await api('/api/admin/services', { method: 'POST', body: JSON.stringify(payload) });
        toast('تمت إضافة الخدمة الجديدة للموقع ✓');
      }

      document.getElementById('serviceModal').hidden = true;
      loadDashboard();
    });

    // Submit Admin Manual/Edit Booking Form
    document.getElementById('adminBookingForm').addEventListener('submit', async e => {
      e.preventDefault();
      const id = document.getElementById('bkIdInput').value;
      const selectedServices = Array.from(
        document.querySelectorAll('#bkServicesCheckboxes input:checked')
      ).map(c => c.value);

      const payload = {
        name: document.getElementById('bkName').value.trim(),
        phone: document.getElementById('bkPhone').value.trim(),
        date: document.getElementById('bkDate').value,
        time: document.getElementById('bkTime').value,
        totalPrice: Number(document.getElementById('bkTotalPrice').value) || 0,
        status: document.getElementById('bkStatus').value,
        services: selectedServices.length ? selectedServices : ['haircut']
      };

      if (id) {
        await api(`/api/admin/bookings/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
        toast('تم تحديث الحجز بنجاح ✓');
      } else {
        await api('/api/admin/bookings', { method: 'POST', body: JSON.stringify(payload) });
        toast('تم تسجيل الحجز الجديد ✓');
      }

      document.getElementById('bookingModal').hidden = true;
      loadDashboard();
    });

    // Blocked Dates Add
    document.getElementById('addBlockedDateBtn').addEventListener('click', () => {
      const val = document.getElementById('blockDatePicker').value;
      if (val && !state.blockedDatesDraft.includes(val)) {
        state.blockedDatesDraft.push(val);
        renderBlockedDatesChips();
      }
    });

    // Appearance Studio Events: Hero image upload, Reset Hero, Add Vibe Card, Add FAQ, Save All Appearance
    const admHeroFileInp = document.getElementById('admHeroFileInput');
    if (admHeroFileInp) {
      admHeroFileInp.addEventListener('change', async e => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const dataUri = await compressImageFileToDataUri(file, 780, 0.68);
        state.pendingHeroImage = dataUri;
        document.getElementById('admHeroPreviewImg').src = dataUri;
        document.getElementById('admHeroUrlInput').value = '[صورة جديدة مرفوعة من جهازك ✓]';
        toast('تم تجهيز صورة الواجهة الجديدة — اضغط حفظ لنشرها ✓');
      });
    }

    const admHeroUrlInp = document.getElementById('admHeroUrlInput');
    if (admHeroUrlInp) {
      admHeroUrlInp.addEventListener('input', e => {
        const v = e.target.value.trim();
        if (v && !v.startsWith('[')) {
          state.pendingHeroImage = '';
          bindAdminCloudImg(document.getElementById('admHeroPreviewImg'), v);
        }
      });
    }

    const resetHeroBtn = document.getElementById('resetHeroImgBtn');
    if (resetHeroBtn) {
      resetHeroBtn.addEventListener('click', () => {
        state.pendingHeroImage = '';
        document.getElementById('admHeroUrlInput').value = 'hero-salon.jpg';
        bindAdminCloudImg(document.getElementById('admHeroPreviewImg'), 'hero-salon.jpg');
        toast('تمت استعادة صورة الواجهة الأصلية — اضغط حفظ لتأكيدها');
      });
    }

    const addVibeBtn = document.getElementById('addVibeCardBtn');
    if (addVibeBtn) {
      addVibeBtn.addEventListener('click', () => {
        state.vibeCardsDraft.push({
          image: 'vibe-1.jpg',
          titleAr: 'تفاصيل جديدة بالصالون',
          descAr: 'عناية فاخرة وتجربة حلاقة احترافية.'
        });
        renderAdminVibeCardsEditor();
      });
    }

    const addFaqBtn = document.getElementById('addFaqItemBtn');
    if (addFaqBtn) {
      addFaqBtn.addEventListener('click', () => {
        state.faqItemsDraft.push({
          qAr: 'سؤال جديد؟',
          aAr: 'اكتب الإجابة الواضحة هنا ليقرأها الزبناء.'
        });
        renderAdminFaqEditor();
      });
    }

    const appForm = document.getElementById('appearanceStudioForm');
    if (appForm) {
      appForm.addEventListener('submit', async e => {
        e.preventDefault();
        toast('⏳ جاري حفظ ورفع الصور والتعديلات إلى السحابة...');

        const rawHeroUrl = document.getElementById('admHeroUrlInput').value.trim();
        const heroImageToSave = state.pendingHeroImage
          ? state.pendingHeroImage
          : (!rawHeroUrl || rawHeroUrl.startsWith('[')
              ? (state.data.settings.heroImage || 'hero-salon.jpg')
              : rawHeroUrl);

        const cleanedVibe = state.vibeCardsDraft.map(c => ({
          image: c.image || 'vibe-1.jpg',
          titleAr: (c.titleAr || '').trim(),
          titleFr: (c.titleAr || '').trim(),
          titleMa: (c.titleAr || '').trim(),
          descAr: (c.descAr || '').trim(),
          descFr: (c.descAr || '').trim(),
          descMa: (c.descAr || '').trim()
        }));

        const cleanedFaq = state.faqItemsDraft
          .filter(f => (f.qAr || '').trim().length > 0)
          .map(f => ({
            qAr: f.qAr.trim(),
            qFr: f.qAr.trim(),
            qMa: f.qAr.trim(),
            aAr: (f.aAr || '').trim(),
            aFr: (f.aAr || '').trim(),
            aMa: (f.aAr || '').trim()
          }));

        const heroBadge = document.getElementById('admHeroBadgeAr').value.trim();
        const heroTitleStart = document.getElementById('admHeroTitleStartAr').value.trim();
        const heroSubtitle = document.getElementById('admHeroSubtitleAr').value.trim();
        const storeTitle = document.getElementById('admStoreTitleAr').value.trim();
        const storeSubtitle = document.getElementById('admStoreSubtitleAr').value.trim();
        const mapCoords = document.getElementById('admMapCoords').value.trim() || '35.758891,-5.848048';
        const instagramHandle = document.getElementById('admInstaHandle').value.trim() || '@barbershopsola';

        const payload = {
          heroImage: heroImageToSave,
          heroBadgeAr: heroBadge,
          heroTitleStartAr: heroTitleStart,
          heroSubtitleAr: heroSubtitle,
          storeTitleAr: storeTitle,
          storeSubtitleAr: storeSubtitle,
          mapCoords,
          instagramHandle,
          vibeCards: cleanedVibe,
          faqItems: cleanedFaq
        };

        await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify(payload) });
        toast('✅ تم نشر جميع الصور والنصوص والتفاصيل على الموقع مباشرة!');
        loadDashboard();
      });
    }

    // Save General Site Settings
    document.getElementById('generalSettingsForm').addEventListener('submit', async e => {
      e.preventDefault();
      const updatedWh = (state.data.settings.workingHours || []).map((wh, idx) => {
        const inp = document.querySelector(`.wh-ar-inp[data-idx="${idx}"]`);
        const chk = document.querySelector(`.wh-open-chk[data-idx="${idx}"]`);
        return {
          ...wh,
          hoursAr: inp ? inp.value.trim() : wh.hoursAr,
          isOpen: chk ? chk.checked : true
        };
      });

      const payload = {
        salonName: document.getElementById('setSalonName').value.trim(),
        baseHistoricalClients: Number(document.getElementById('setBaseCounter').value) || 0,
        phoneDisplay: document.getElementById('setPhoneDisplay').value.trim(),
        whatsappNumber: document.getElementById('setWhatsappNumber').value.trim(),
        instagramUrl: document.getElementById('setInstagramUrl').value.trim(),
        bookingEnabled: document.getElementById('setBookingEnabled').value === 'true',
        blockedDates: state.blockedDatesDraft,
        workingHours: updatedWh
      };

      await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify(payload) });
      toast('تم حفظ جميع إعدادات الموقع وتحديثها مباشرة ✓');
      loadDashboard();
    });

    // Telegram Bot Settings: Auto-detect Chat ID, Save, & Test Notification
    const detectTgBtn = document.getElementById('detectTgChatIdBtn');
    if (detectTgBtn) {
      detectTgBtn.addEventListener('click', async () => {
        const botToken = document.getElementById('tgBotTokenInput').value.trim();
        const statusEl = document.getElementById('tgDetectStatusMsg');
        if (!botToken) {
          toast('⚠️ الصق أولاً كود البوت (Bot Token) في الخانة أعلاه');
          document.getElementById('tgBotTokenInput').focus();
          return;
        }
        if (statusEl) {
          statusEl.style.color = '#7dd3fc';
          statusEl.textContent = '⏳ جاري البحث عن محادثتك مع البوت...';
        }
        try {
          const res = await api('/api/admin/telegram/detect-chat', {
            method: 'POST',
            body: JSON.stringify({ botToken })
          });
          document.getElementById('tgChatIdInput').value = res.chatId;
          if (statusEl) {
            statusEl.style.color = '#86efac';
            statusEl.textContent = `✅ تم العثور على حسابك (${res.chatTitle}) — اضغط «حفظ إعدادات تيليجرام» لتفعيله!`;
          }
          toast('✅ تم جلب Chat ID تلقائياً بنجاح!');
        } catch (err) {
          if (statusEl) {
            statusEl.style.color = '#fca5a5';
            statusEl.textContent =
              err.message === 'NO_MESSAGES_YET'
                ? '⚠️ افتح البوت ديالك في تيليجرام واضغط Start أو أرسل له كلمة «سلام»، ثم اضغط الزر مرة أخرى!'
                : '⚠️ تأكد من صحة كود البوت (Bot Token) الذي نسخته من @BotFather.';
          }
        }
      });
    }

    const tgForm = document.getElementById('telegramSettingsForm');
    if (tgForm) {
      tgForm.addEventListener('submit', async e => {
        e.preventDefault();
        const telegramEnabled = document.getElementById('tgEnabledCheck').checked;
        const telegramBotToken = document.getElementById('tgBotTokenInput').value.trim();
        const telegramChatId = document.getElementById('tgChatIdInput').value.trim();

        await api('/api/admin/settings', {
          method: 'PUT',
          body: JSON.stringify({ telegramEnabled, telegramBotToken, telegramChatId })
        });
        toast('✅ تم حفظ وربط بوت إشعارات تيليجرام بنجاح!');
        loadDashboard();
      });
    }

    const testTgBtn = document.getElementById('testTgAlertBtn');
    if (testTgBtn) {
      testTgBtn.addEventListener('click', async () => {
        const botToken = document.getElementById('tgBotTokenInput').value.trim();
        const chatId = document.getElementById('tgChatIdInput').value.trim();
        if (!botToken || !chatId) {
          toast('⚠️ أدخل كود البوت و Chat ID أولاً لتجربة الإشعار');
          return;
        }
        toast('⏳ جاري إرسال إشعار تجريبي إلى تيليجرام...');
        try {
          await api('/api/admin/telegram/test', {
            method: 'POST',
            body: JSON.stringify({ botToken, chatId })
          });
          toast('🎉 تم إرسال الإشعار التجريبي! تفقد تطبيق تيليجرام في هاتفك الآن');
        } catch (err) {
          toast('⚠️ تعذر الإرسال — تأكد من الضغط على Start داخل البوت وصحة الكود');
        }
      });
    }

    // Save Admin Credentials
    document.getElementById('adminCredentialsForm').addEventListener('submit', async e => {
      e.preventDefault();
      const currentPassword = document.getElementById('credCurrentPassword').value;
      const newUsername = document.getElementById('credNewUsername').value.trim();
      const newPassword = document.getElementById('credNewPassword').value;

      try {
        await api('/api/admin/credentials', {
          method: 'PUT',
          body: JSON.stringify({ currentPassword, newUsername, newPassword })
        });
        document.getElementById('credCurrentPassword').value = '';
        document.getElementById('credNewPassword').value = '';
        toast('تم تحديث بيانات دخول الأدمين بنجاح ✓');
        loadDashboard();
      } catch (err) {
        toast('⚠️ كلمة المرور الحالية غير صحيحة!');
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    initEvents();
    loadDashboard();

    // Helper to check if any edit modal is currently open so auto-refresh doesn't interrupt Admin while editing!
    function isAnyModalOpen() {
      return ['productModal', 'serviceModal', 'bookingModal'].some(id => {
        const el = document.getElementById(id);
        return el && !el.hidden;
      });
    }

    // Save Ads.txt & AdSense Settings
    const adsForm = document.getElementById('adsSettingsForm');
    if (adsForm) {
      adsForm.addEventListener('submit', async e => {
        e.preventDefault();
        const adsenseClientId = document.getElementById('adsenseClientInput').value.trim();
        let adsTxtContent = document.getElementById('adsTxtContentInput').value.trim();
        if (adsenseClientId && adsenseClientId.includes('pub-') && adsTxtContent.includes('pub-0000000000000000')) {
          const cleanPub = adsenseClientId.replace(/^ca-/, '');
          adsTxtContent = `google.com, ${cleanPub}, DIRECT, f08c47fec0942fa0`;
          document.getElementById('adsTxtContentInput').value = adsTxtContent;
        }
        await api('/api/admin/settings', {
          method: 'PUT',
          body: JSON.stringify({ adsenseClientId, adsTxtContent })
        });
        toast('✅ تم حفظ وتحديث ملف /ads.txt الرسمي بنجاح!');
        loadDashboard();
      });
    }

    // Auto-refresh Admin Dashboard live whenever a customer books or orders (skip while editing Appearance/Settings or open modal)
    window.addEventListener('sola:cloud-sync-updated', () => {
      if (state.authenticated && state.activeTab !== 'appearance' && state.activeTab !== 'settings' && !isAnyModalOpen()) {
        loadDashboard();
      }
    });

    setInterval(() => {
      if (!document.hidden && state.authenticated && state.activeTab !== 'appearance' && state.activeTab !== 'settings' && !isAnyModalOpen()) {
        loadDashboard();
      }
    }, 15000);
  });
})();
