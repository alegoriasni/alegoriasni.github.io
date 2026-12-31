(function () {
  'use strict';

  const CFG = window.ALEGORIAS_CONFIG;
  const SESSION_KEY = 'alegorias_admin_session_v1';
  const IS_AGENCY_MODE = new URLSearchParams(window.location.search).get('agencia') === '1';

  const ORDER_STATUSES = [
    'Nuevo',
    'Esperando comprobante',
    'Confirmado (Pagado / 50%)',
    'En preparación',
    'En ruta',
    'Entregado',
    'Cancelado',
  ];

  const state = {
    token: null,
    catalog: [],
    orders: [],
    events: [],
    productSets: [],
    conjuntos: [],
    insights: {},
    configStatus: {},
    activeTab: 'orders',
    catalogSearch: '',
    setFilter: 'all',
    selectedSkus: new Set(),
    crmView: 'new',
    datePreset: 'all',
    dateFrom: '',
    dateTo: '',
    completedFilter: 'all',
    orderSearch: '',
    editingExistingId: null,
    geminiDrafts: [],
    manualItems: [],
    editItems: [],
  };

  /* ===========================
   *  SESIÓN & API HELPERS
   * =========================== */

  function getSavedSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed.token || Date.now() > Number(parsed.expiresAt || 0)) {
        sessionStorage.removeItem(SESSION_KEY);
        return null;
      }
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function saveSession(token, expiresAt) {
    state.token = token;
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ token, expiresAt }));
  }

  function clearSession() {
    state.token = null;
    sessionStorage.removeItem(SESSION_KEY);
    document.getElementById('adminApp').classList.add('hidden');
    document.getElementById('lockScreen').classList.remove('hidden');
  }

  async function apiPost(action, extra) {
    const resp = await fetch(CFG.APPS_SCRIPT_URL, {
      method: 'POST',
      body: JSON.stringify({
        action,
        token: state.token,
        ...(extra || {}),
      }),
    });
    const data = await resp.json();
    if (data.unauthorized) {
      clearSession();
      throw new Error('Tu sesión expiró. Vuelve a ingresar tu PIN.');
    }
    if (!data.ok) {
      throw new Error(data.error || 'Error en la operación.');
    }
    return data;
  }

  function showGlobalAlert(msg, type) {
    const el = document.getElementById('globalAlert');
    el.textContent = msg;
    el.className = 'alert ' + (type === 'error' ? 'alert-error' : 'alert-success');
    el.classList.remove('hidden');
    setTimeout(() => el.classList.add('hidden'), 4500);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function money(n) {
    const v = Number(n || 0);
    return CFG.CURRENCY_SYMBOL + ' ' + v.toLocaleString('en-US', {
      minimumFractionDigits: v % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    });
  }

  /* ===========================
   *  LOGIN & CARGA INICIAL
   * =========================== */

  async function handleLogin(e) {
    e.preventDefault();
    const errEl = document.getElementById('loginError');
    errEl.classList.add('hidden');
    const pin = document.getElementById('pinInput').value.trim();
    if (!pin) return;

    const btn = document.getElementById('loginBtn');
    btn.disabled = true;
    btn.textContent = 'Verificando...';

    try {
      const resp = await fetch(CFG.APPS_SCRIPT_URL, {
        method: 'POST',
        body: JSON.stringify({ action: 'adminLogin', pin }),
      });
      const data = await resp.json();
      if (!data.ok) {
        throw new Error(data.error || 'PIN incorrecto.');
      }
      saveSession(data.token, data.expiresAt);
      document.getElementById('pinInput').value = '';
      await enterAdmin();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Ingresar al panel';
    }
  }

  async function enterAdmin() {
    document.getElementById('lockScreen').classList.add('hidden');
    document.getElementById('adminApp').classList.remove('hidden');
    await loadDashboard();
  }

  async function loadDashboard() {
    try {
      const data = await apiPost('getAdminDashboard');
      state.catalog = data.catalog || [];
      state.orders = data.orders || [];
      state.events = data.events || [];
      state.productSets = data.productSets || [];
      state.conjuntos = data.conjuntos || [];
      state.insights = data.insights || {};
      state.configStatus = data.configStatus || {};

      document.getElementById('pendingBadge').textContent = String(state.insights.pendingOrders || 0);
      renderSetFilterOptions();
      renderCatalogTab();
      renderConjuntosTab();
      renderOrdersTab();
      renderInsightsTab();
    } catch (err) {
      showGlobalAlert(err.message, 'error');
    }
  }

  /* ===========================
   *  TAB 1: CATÁLOGO + CANVAS
   * =========================== */

  function renderSetFilterOptions() {
    const sel = document.getElementById('adminSetFilter');
    const prev = state.setFilter;
    const opts = ['<option value="all">Todos los conjuntos</option>'];
    (state.productSets || []).forEach((s) => {
      opts.push(`<option value="${escapeHtml(s.name)}">${escapeHtml(s.name)} (${s.totalSkus})</option>`);
    });
    sel.innerHTML = opts.join('');
    sel.value = (state.productSets || []).some((s) => s.name === prev) ? prev : 'all';
    state.setFilter = sel.value;
  }

  function updateBulkBar() {
    const bar = document.getElementById('bulkBar');
    const count = state.selectedSkus.size;
    if (count > 0) {
      bar.classList.remove('hidden');
      document.getElementById('bulkCountLabel').textContent = count + (count === 1 ? ' arreglo seleccionado' : ' arreglos seleccionados');
    } else {
      bar.classList.add('hidden');
    }
  }

  function renderCatalogTab() {
    const grid = document.getElementById('adminCatalogGrid');
    const q = state.catalogSearch.trim().toLowerCase();
    const list = state.catalog.filter((item) => {
      const matchSearch = !q || (item.id + ' ' + item.title + ' ' + item.custom_label_0).toLowerCase().includes(q);
      const tags = (item.tags || []).map((t) => String(t).toLowerCase());
      const matchSet = state.setFilter === 'all' || tags.includes(state.setFilter);
      return matchSearch && matchSet;
    });

    if (!list.length) {
      grid.innerHTML = '<div class="panel-card">No hay arreglos que coincidan.</div>';
      return;
    }

    grid.innerHTML = list.map((item) => {
      const inStock = String(item.availability).toLowerCase() === 'in stock';
      const checked = state.selectedSkus.has(item.id);
      return `
        <article class="sku-card">
          <div class="sku-media">
            <img src="${escapeHtml(item.image_link)}" alt="${escapeHtml(item.title)}" loading="lazy">
            <label style="position:absolute;top:8px;left:8px;background:rgba(255,255,255,0.92);padding:4px 8px;border-radius:8px;display:inline-flex;align-items:center;gap:5px;font-size:0.74rem;font-weight:700;cursor:pointer;">
              <input type="checkbox" data-select-sku="${escapeHtml(item.id)}" ${checked ? 'checked' : ''}> Conjunto
            </label>
          </div>
          <div class="sku-body">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <strong style="font-size:0.78rem;color:var(--muted);">${escapeHtml(item.id)}</strong>
              <span class="status-pill ${inStock ? 'status-in' : 'status-out'}">
                ${inStock ? 'Disponible' : 'Agotado'}
              </span>
            </div>
            <div style="font-family:var(--font-serif);font-size:1.2rem;font-weight:700;">${escapeHtml(item.title)}</div>
            <div style="font-weight:800;color:var(--forest);">${money(item.priceNumeric)}</div>
            <div style="font-size:0.75rem;color:var(--muted);">${escapeHtml(item.custom_label_0)}</div>
            <div style="font-size:0.76rem;color:var(--muted);">Ventas: ${item.sales_count || 0} (${money(item.revenue_total || 0)})</div>
            <div class="sku-actions">
              <button type="button" class="btn-secondary" data-toggle-sku="${escapeHtml(item.id)}">
                ${inStock ? 'Marcar agotado' : 'Activar stock'}
              </button>
              <button type="button" class="btn-secondary" data-edit-sku="${escapeHtml(item.id)}">
                Editar
              </button>
            </div>
          </div>
        </article>
      `;
    }).join('');
  }

  function openProductModal(item) {
    const modal = document.getElementById('productEditModal');
    const errEl = document.getElementById('productFormError');
    errEl.classList.add('hidden');

    state.editingExistingId = item ? item.id : null;
    document.getElementById('productModalTitle').textContent = item ? ('Editar ' + item.title) : 'Nuevo Arreglo';
    document.getElementById('prodId').value = item ? item.id : '';
    document.getElementById('prodId').readOnly = Boolean(item);
    document.getElementById('prodTitle').value = item ? item.title : '';
    document.getElementById('prodDesc').value = item ? item.description : '';
    document.getElementById('prodPrice').value = item ? item.priceNumeric : '';
    document.getElementById('prodAvail').value = item && item.availability === 'out of stock' ? 'out of stock' : 'in stock';
    const rawLabel = item ? item.custom_label_0 : 'diciembre|activo|detalles';
    const tags = String(rawLabel).split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
    const knownOccasions = ['romance', 'cumpleanos', 'detalles', 'especiales'];
    const occ = tags.find((t) => knownOccasions.includes(t)) || 'detalles';
    const setTag = tags.find((t) => !knownOccasions.includes(t) && t !== 'activo' && t !== 'borrador_prueba') || 'diciembre';
    document.getElementById('prodSetInput').value = setTag;
    document.getElementById('prodOccasion').value = occ;
    document.getElementById('prodDraftChk').checked = tags.includes('borrador_prueba');
    document.getElementById('prodLabel').value = rawLabel;
    document.getElementById('prodPoket').value = item ? (item.poket_link || '') : '';
    document.getElementById('prodImageUrl').value = item ? item.image_link : '';
    document.getElementById('prodImgPreview').src = item ? item.image_link : '';
    document.getElementById('prodPhotoFile').value = '';
    document.getElementById('uploadStatusText').textContent = 'Sube una foto (se comprime a máx. 1000px JPEG 0.8) o pega la URL.';

    modal.classList.remove('hidden');
  }

  function compressImageOnCanvas(file, maxSide, quality) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Archivo de imagen inválido.'));
        img.onload = () => {
          const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
          const w = Math.round(img.width * scale);
          const h = Math.round(img.height * scale);
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          resolve({ dataUrl, width: w, height: h, approxKb: Math.round((dataUrl.length * 0.75) / 1024) });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function handlePhotoUpload(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const statusEl = document.getElementById('uploadStatusText');
    const saveBtn = document.getElementById('saveProductBtn');

    try {
      statusEl.textContent = 'Comprimiendo en <canvas> (máx 1000px, JPEG 0.8)...';
      saveBtn.disabled = true;

      const compressed = await compressImageOnCanvas(file, 1000, 0.8);
      document.getElementById('prodImgPreview').src = compressed.dataUrl;
      statusEl.textContent = `Subiendo a Drive (${compressed.width}×${compressed.height}, ~${compressed.approxKb} KB)...`;

      const safeName = (document.getElementById('prodTitle').value.trim() || 'arreglo')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-') + '-' + Date.now() + '.jpg';

      const res = await apiPost('uploadImage', {
        base64: compressed.dataUrl,
        filename: safeName,
        mimeType: 'image/jpeg',
      });

      document.getElementById('prodImageUrl').value = res.image_link;
      document.getElementById('prodImgPreview').src = res.image_link;
      statusEl.textContent = `Listo en Drive (~${compressed.approxKb} KB).`;
    } catch (err) {
      statusEl.textContent = 'Error: ' + err.message;
    } finally {
      saveBtn.disabled = false;
    }
  }

  async function handleSaveProduct(e) {
    e.preventDefault();
    const errEl = document.getElementById('productFormError');
    errEl.classList.add('hidden');
    const btn = document.getElementById('saveProductBtn');
    btn.disabled = true;
    btn.textContent = 'Guardando...';

    try {
      await apiPost('saveProduct', {
        product: {
          id: document.getElementById('prodId').value.trim(),
          title: document.getElementById('prodTitle').value.trim(),
          description: document.getElementById('prodDesc').value.trim(),
          price: Number(document.getElementById('prodPrice').value),
          availability: document.getElementById('prodAvail').value,
          custom_label_0: document.getElementById('prodLabel').value.trim(),
          poket_link: document.getElementById('prodPoket').value.trim(),
          image_link: document.getElementById('prodImageUrl').value.trim(),
        },
      });
      document.getElementById('productEditModal').classList.add('hidden');
      showGlobalAlert('Arreglo guardado en Google Sheets.', 'success');
      await loadDashboard();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Guardar arreglo';
    }
  }

  /* ===========================
   *  TAB 1B: CONJUNTOS & BANNERS
   * =========================== */

  function getMergedConjuntos() {
    const byKey = {};
    (state.conjuntos || []).forEach((c) => {
      byKey[c.set_key] = { ...c, totalSkus: 0, inStockSkus: 0, revenue: 0 };
    });
    (state.productSets || []).forEach((ps) => {
      if (ps.name === 'borrador_prueba') return;
      if (!byKey[ps.name]) {
        byKey[ps.name] = {
          set_key: ps.name,
          title: ps.name,
          subtitle: '',
          eyebrow: 'Campaña',
          theme: 'bosque_alegorias',
          cta_text: 'Ver colección →',
          visible_en_tienda: true,
          mostrar_banner: false,
          mostrar_tab: false,
          excluir_de_general: false,
          totalSkus: ps.totalSkus,
          inStockSkus: ps.inStockSkus,
          revenue: ps.revenue,
        };
      } else {
        byKey[ps.name].totalSkus = ps.totalSkus;
        byKey[ps.name].inStockSkus = ps.inStockSkus;
        byKey[ps.name].revenue = ps.revenue;
      }
    });
    return Object.keys(byKey).map((k) => byKey[k]);
  }

  function renderConjuntosTab() {
    const listEl = document.getElementById('conjuntosCardsList');
    const sets = getMergedConjuntos();
    if (!sets.length) {
      listEl.innerHTML = '<div class="panel-card">No hay conjuntos configurados todavía.</div>';
      return;
    }

    const storeBase = 'https://alegoriasni.github.io/';
    const feedBase = CFG.APPS_SCRIPT_URL + '?action=dpa_feed&set=';

    listEl.innerHTML = sets.map((c) => {
      const adsetUrl = storeBase + '?conjunto=' + encodeURIComponent(c.set_key);
      const feedUrl = feedBase + encodeURIComponent(c.set_key);
      return `
        <article class="order-card">
          <div class="order-top">
            <div>
              <strong style="font-size:1.05rem;">${escapeHtml(c.title)}</strong>
              <code style="margin-left:8px;background:var(--cream);padding:2px 7px;border-radius:6px;font-size:0.78rem;">${escapeHtml(c.set_key)}</code>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <span class="status-pill ${c.visible_en_tienda ? 'status-in' : 'status-out'}">${c.visible_en_tienda ? 'Visible en tienda' : 'Oculto (fuera de temporada)'}</span>
              <span class="status-pill ${c.mostrar_banner ? 'status-info' : 'status-warn'}">Banner: ${c.mostrar_banner ? 'Sí' : 'No'}</span>
              <span class="status-pill status-info">SKUs activos: ${c.inStockSkus} / ${c.totalSkus}</span>
            </div>
          </div>
          <div style="font-size:0.84rem;color:var(--muted);">
            <div><strong>Subtítulo banner:</strong> ${escapeHtml(c.subtitle || '(sin subtítulo)')} · <strong>Tema:</strong> ${escapeHtml(c.theme)} · <strong>Separado del general:</strong> ${c.excluir_de_general ? 'Sí' : 'No'}</div>
            <div style="margin-top:6px;"><strong>Link único AdSet Meta:</strong> <code style="word-break:break-all;">${escapeHtml(adsetUrl)}</code></div>
            <div style="margin-top:4px;"><strong>Feed DPA del conjunto:</strong> <code style="word-break:break-all;">${escapeHtml(feedUrl)}</code></div>
          </div>
          <div class="order-controls">
            <button type="button" class="btn-primary" style="padding:7px 12px;" data-edit-conjunto="${escapeHtml(c.set_key)}">Editar Banner</button>
            <button type="button" class="btn-secondary" data-toggle-conj-vis="${escapeHtml(c.set_key)}">${c.visible_en_tienda ? 'Ocultar en tienda' : 'Mostrar en tienda'}</button>
            <button type="button" class="btn-secondary" data-bulk-avail="${escapeHtml(c.set_key)}" data-avail="out of stock">Marcar todo Agotado</button>
            <button type="button" class="btn-secondary" data-bulk-avail="${escapeHtml(c.set_key)}" data-avail="in stock">Activar todo el stock</button>
            <button type="button" class="btn-secondary" data-copy-text="${escapeHtml(adsetUrl)}">Copiar Link AdSet</button>
            <button type="button" class="btn-secondary" data-copy-text="${escapeHtml(feedUrl)}">Copiar Feed DPA</button>
          </div>
        </article>
      `;
    }).join('');
  }

  function openConjuntoModal(c) {
    document.getElementById('conjuntoFormError').classList.add('hidden');
    document.getElementById('conjuntoModalTitle').textContent = c ? ('Editar ' + c.title) : 'Nuevo Conjunto & Banner';
    document.getElementById('conjKey').value = c ? c.set_key : '';
    document.getElementById('conjKey').readOnly = Boolean(c);
    document.getElementById('conjEyebrow').value = c ? (c.eyebrow || '') : 'Campaña Especial';
    document.getElementById('conjTitle').value = c ? (c.title || '') : '';
    document.getElementById('conjSubtitle').value = c ? (c.subtitle || '') : '';
    document.getElementById('conjTheme').value = c ? (c.theme || 'bosque_alegorias') : 'rojo_valentin';
    document.getElementById('conjCta').value = c ? (c.cta_text || 'Ver colección →') : 'Ver colección →';
    document.getElementById('conjVisible').checked = c ? Boolean(c.visible_en_tienda) : true;
    document.getElementById('conjBanner').checked = c ? Boolean(c.mostrar_banner) : true;
    document.getElementById('conjTab').checked = c ? Boolean(c.mostrar_tab) : true;
    document.getElementById('conjExclude').checked = c ? Boolean(c.excluir_de_general) : true;
    document.getElementById('conjuntoEditModal').classList.remove('hidden');
  }

  /* ===========================
   *  TAB 2: CRM FUNNEL & SEGUIMIENTO
   * =========================== */

  const FUNNEL_STAGES = [
    {
      key: 'pending',
      title: '1. Por Cobrar / Confirmar',
      statuses: ['Nuevo', 'Esperando comprobante'],
      nextStatus: 'Confirmado (Pagado / 50%)',
      nextLabel: '✓ Confirmar pago',
    },
    {
      key: 'confirmed',
      title: '2. Confirmado',
      statuses: ['Confirmado (Pagado / 50%)'],
      nextStatus: 'En preparación',
      nextLabel: '💐 Pasar a preparación',
    },
    {
      key: 'prep',
      title: '3. En Preparación',
      statuses: ['En preparación'],
      nextStatus: 'En ruta',
      nextLabel: '🛵 Enviar a ruta',
    },
    {
      key: 'route',
      title: '4. En Ruta',
      statuses: ['En ruta'],
      nextStatus: 'Entregado',
      nextLabel: '🎉 Marcar Entregado',
    },
  ];

  function statusBadgeClass(st) {
    if (st === 'Cancelado') return 'status-out';
    if (st === 'Entregado' || st === 'Confirmado (Pagado / 50%)') return 'status-in';
    if (st === 'En preparación' || st === 'En ruta') return 'status-info';
    return 'status-warn';
  }

  function paymentMethodLabel(m) {
    if (m === 'efectivo_50') return 'Efectivo 50%';
    if (m === 'poket') return 'Poket';
    return 'Transf. 100%';
  }

  function parseOrderDate(dateStr) {
    const d = new Date(dateStr);
    return isNaN(d.getTime()) ? null : d;
  }

  function toYmdLocal(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function formatRelativeAge(d) {
    if (!d) return '';
    const mins = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
    if (mins < 60) return `hace ${mins} min`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `hace ${hrs} h`;
    const days = Math.round(hrs / 24);
    return `hace ${days} d`;
  }

  function evaluateFollowUp(o) {
    if (o.status === 'Entregado' || o.status === 'Cancelado') {
      return { needed: false, urgent: false, reason: '' };
    }
    const d = parseOrderDate(o.date);
    const mins = d ? Math.max(0, (Date.now() - d.getTime()) / 60000) : 0;

    if ((o.status === 'Nuevo' || o.status === 'Esperando comprobante') && mins >= 25) {
      return {
        needed: true,
        urgent: mins >= 120,
        reason: o.payment_method === 'poket'
          ? 'Enviar link Poket / confirmar pago'
          : 'Dar seguimiento: confirmar comprobante o anticipo',
      };
    }
    if ((o.status === 'Confirmado (Pagado / 50%)' || o.status === 'En preparación') && mins >= 240) {
      return {
        needed: true,
        urgent: mins >= 480,
        reason: 'Revisar avance del taller / salida a entrega',
      };
    }
    if (o.status === 'En ruta' && mins >= 180) {
      return {
        needed: true,
        urgent: true,
        reason: 'Confirmar si ya fue recibido',
      };
    }
    if (o.payment_method === 'efectivo_50' && Number(o.remaining_balance || 0) > 0 && o.status === 'En ruta') {
      return {
        needed: true,
        urgent: false,
        reason: `Cobrar saldo contra entrega (${money(o.remaining_balance)})`,
      };
    }
    return { needed: false, urgent: false, reason: '' };
  }

  function matchesDateAndSearch(o) {
    const q = state.orderSearch.trim().toLowerCase();
    if (q) {
      const hay = [o.order_id, o.customer_name, o.phone, o.recipient_name, o.recipient_phone, o.zone, o.items_summary].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }

    const d = parseOrderDate(o.date);
    if (!d) return true;
    const orderYmd = toYmdLocal(d);
    const today = new Date();
    const todayYmd = toYmdLocal(today);

    if (state.datePreset === 'today') return orderYmd === todayYmd;
    if (state.datePreset === 'yesterday') {
      const yest = new Date(today);
      yest.setDate(today.getDate() - 1);
      return orderYmd === toYmdLocal(yest);
    }
    if (state.datePreset === '7d') {
      const minD = new Date(today);
      minD.setDate(today.getDate() - 6);
      return orderYmd >= toYmdLocal(minD);
    }
    if (state.datePreset === 'month') {
      return orderYmd.slice(0, 7) === todayYmd.slice(0, 7);
    }
    if (state.dateFrom && orderYmd < state.dateFrom) return false;
    if (state.dateTo && orderYmd > state.dateTo) return false;
    return true;
  }

  function buildAdminWhatsappMessage(o, currentStatus, followUp) {
    const shortId = String(o.order_id).slice(-4);
    if (followUp && followUp.needed && (currentStatus === 'Nuevo' || currentStatus === 'Esperando comprobante')) {
      if (o.payment_method === 'poket') {
        return `Hola ${o.customer_name}, te saluda *Alegorías Follajes & Flores*. Vimos tu pedido *#${shortId}* (${o.items_summary}) por ${money(o.total)}. ¿Deseas que te enviemos tu enlace de pago Poket para programarlo?`;
      }
      if (o.payment_method === 'efectivo_50') {
        return `Hola ${o.customer_name}, te saluda *Alegorías Follajes & Flores*. Tenemos listo tu pedido *#${shortId}* para *${o.recipient_name || o.customer_name}*. Para iniciar preparación solo confirmamos el anticipo del 50% (${money(o.advance_required)}). ¿Deseas nuestras cuentas o prefieres link Poket?`;
      }
      return `Hola ${o.customer_name}, te saluda *Alegorías Follajes & Flores*. Seguimos atentos a tu comprobante del pedido *#${shortId}* (${money(o.total)}) para enviarlo a *${o.zone}*. ¡Cualquier duda estamos a la orden!`;
    }
    const lines = [
      `Hola ${o.customer_name}, te saludamos de *Alegorías Follajes & Flores*.`,
      `Tu pedido *${o.order_id}* (${o.items_summary}) se encuentra en estado: *${currentStatus}*.`,
    ];
    if (o.recipient_name) {
      lines.push(`Destinatario: ${o.recipient_name} (${o.recipient_phone || o.phone}) · Zona: ${o.zone}`);
    }
    if (o.payment_method === 'efectivo_50') {
      lines.push(`Total: ${money(o.total)} | Anticipo 50%: ${money(o.advance_required)} | Saldo contra entrega: ${money(o.remaining_balance)}.`);
    } else {
      lines.push(`Total: ${money(o.total)}.`);
    }
    return lines.join('\n');
  }

  function normalizeWaPhone(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    return digits.length === 8 ? '505' + digits : digits;
  }

  function renderCrmOrderCard(o, stageCfg, isCompact) {
    const d = parseOrderDate(o.date);
    const ageText = formatRelativeAge(d);
    const follow = evaluateFollowUp(o);
    const waMsg = buildAdminWhatsappMessage(o, o.status, follow);
    const waHref = 'https://wa.me/' + normalizeWaPhone(o.phone) + '?text=' + encodeURIComponent(waMsg);
    const shortId = String(o.order_id).replace(/^ALG-\d+-/, '#');
    const cardClass = follow.needed
      ? (follow.urgent ? 'crm-card urgent-followup' : 'crm-card needs-followup')
      : 'crm-card';

    return `
      <article class="${cardClass}" data-order-id="${escapeHtml(o.order_id)}">
        <div class="crm-card-top">
          <div>
            <strong>${escapeHtml(shortId)}</strong>
            <span style="color:var(--muted);margin-left:4px;">${escapeHtml(ageText)}</span>
          </div>
          <span class="status-pill status-info">${escapeHtml(paymentMethodLabel(o.payment_method))}</span>
        </div>

        ${follow.needed ? `
          <div class="followup-tag ${follow.urgent ? 'urgent' : ''}">
            <span>${follow.urgent ? '🔴' : '🟡'} ${escapeHtml(follow.reason)}</span>
          </div>
        ` : ''}

        <div style="font-size:0.84rem;">
          <div><strong>De:</strong> ${escapeHtml(o.customer_name)} <span style="color:var(--muted);">(${escapeHtml(o.phone)})</span></div>
          <div><strong>Para:</strong> ${escapeHtml(o.recipient_name || o.customer_name)} · <span style="color:var(--forest);font-weight:700;">${escapeHtml(o.zone)}</span></div>
          ${!isCompact ? `<div style="font-size:0.78rem;color:var(--muted);margin-top:2px;">${escapeHtml(o.address)}</div>` : ''}
        </div>

        <div style="background:var(--cream);padding:7px 9px;border-radius:8px;font-size:0.8rem;">
          <div style="font-weight:700;">${escapeHtml(o.items_summary)}</div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:3px;">
            <strong>${money(o.total)}</strong>
            ${o.payment_method === 'efectivo_50' ? `
              <span style="color:var(--warn);font-weight:700;font-size:0.74rem;">Ant: ${money(o.advance_required)} · Saldo: ${money(o.remaining_balance)}</span>
            ` : ''}
          </div>
          ${o.notes ? `<div style="font-size:0.75rem;color:var(--muted);margin-top:3px;">📝 ${escapeHtml(o.notes)}</div>` : ''}
        </div>

        ${stageCfg ? `
          <button type="button" class="crm-advance-btn" data-quick-status="${escapeHtml(o.order_id)}" data-next-status="${escapeHtml(stageCfg.nextStatus)}">
            ${escapeHtml(stageCfg.nextLabel)}
          </button>
        ` : ''}

        <div class="crm-quick-row">
          <button type="button" class="btn-secondary" style="padding:5px 9px;font-size:0.76rem;" data-edit-order="${escapeHtml(o.order_id)}">✏️ Editar</button>
          <button type="button" class="btn-secondary" style="padding:5px 9px;font-size:0.76rem;" data-copy-wa="${escapeHtml(o.order_id)}">Copiar WA</button>
          <a href="${escapeHtml(waHref)}" target="_blank" rel="noopener" class="btn-secondary" style="padding:5px 9px;font-size:0.76rem;">Abrir WA</a>
          ${o.status === 'Entregado' ? `
            <a href="${escapeHtml(buildRemarketingWaHref(o, 'reactivate'))}" target="_blank" rel="noopener" class="btn-secondary" style="padding:5px 9px;font-size:0.76rem;border-color:#9BD8B6;background:#ECFDF3;color:var(--success);">💬 Remarketing</a>
          ` : ''}
          <select class="form-control" style="flex:1;min-width:120px;padding:4px 8px;font-size:0.76rem;" data-status-select="${escapeHtml(o.order_id)}">
            ${ORDER_STATUSES.map((st) => `<option value="${escapeHtml(st)}" ${st === o.status ? 'selected' : ''}>${escapeHtml(st)}</option>`).join('')}
          </select>
          <button type="button" class="btn-secondary" style="padding:5px 9px;font-size:0.76rem;" data-save-order="${escapeHtml(o.order_id)}">OK</button>
        </div>
      </article>
    `;
  }

  function buildRemarketingWaHref(o, kind) {
    const recipient = o.recipient_name || 'tu ser querido';
    const text = kind === 'thanks'
      ? `Hola ${o.customer_name}, te saluda *Alegorías Follajes & Flores*. Esperamos que a ${recipient} le haya encantado su arreglo 🌸. ¡Gracias por tu preferencia! Cuando necesites otro detalle especial en Managua, estamos a la orden.`
      : `Hola ${o.customer_name}, te saluda *Alegorías Follajes & Flores* 💐. Esta semana tenemos flores frescas y arreglos nuevos disponibles en Managua. Por ser cliente de Alegorías te damos atención prioritaria hoy.`;
    return 'https://wa.me/' + normalizeWaPhone(o.phone) + '?text=' + encodeURIComponent(text);
  }

  function exportMetaAudienceCsv(deliveredOrders) {
    const seen = new Set();
    const rows = ['fn,ln,phone,ct,country,value'];
    deliveredOrders.forEach((o) => {
      const phone = normalizeWaPhone(o.phone);
      if (!phone || seen.has(phone)) return;
      seen.add(phone);
      const parts = String(o.customer_name || '').trim().split(/\s+/).filter(Boolean);
      const fn = (parts[0] || '').replace(/,/g, '');
      const ln = (parts.length > 1 ? parts[parts.length - 1] : '').replace(/,/g, '');
      rows.push([fn, ln, phone, 'Managua', 'NI', Number(o.total || 0)].join(','));
    });
    const csv = rows.join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'alegorias-audiencia-entregados-meta.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showGlobalAlert(`Audiencia CSV exportada (${seen.size} clientes únicos para Meta Ads).`, 'success');
  }

  function renderOrdersTab() {
    const listEl = document.getElementById('ordersList');
    const stageFilterBar = document.getElementById('crmStageFilterBar');
    const calloutEl = document.getElementById('crmNewCallout');
    const filtered = state.orders.filter(matchesDateAndSearch);

    const allNewTotal = state.orders.filter((o) => o.status === 'Nuevo' || o.status === 'Esperando comprobante').length;
    const pureNewCount = state.orders.filter((o) => o.status === 'Nuevo').length;
    const headerPill = document.getElementById('headerNewOrdersPill');
    if (headerPill) {
      headerPill.textContent = allNewTotal > 0 ? `🔔 ${allNewTotal} por atender (${pureNewCount} nuevos)` : '✓ 0 pendientes';
      headerPill.classList.toggle('zero', allNewTotal === 0);
    }

    const newOrders = filtered.filter((o) => o.status === 'Nuevo' || o.status === 'Esperando comprobante');
    const activeOrders = filtered.filter((o) => o.status !== 'Entregado' && o.status !== 'Cancelado');
    const followUpOrders = activeOrders.filter((o) => evaluateFollowUp(o).needed);
    const completedOrders = filtered.filter((o) => o.status === 'Entregado' || o.status === 'Cancelado');

    document.getElementById('countNew').textContent = String(newOrders.length);
    document.getElementById('countFunnel').textContent = String(activeOrders.length);
    document.getElementById('countFollowup').textContent = String(followUpOrders.length);
    document.getElementById('countCompleted').textContent = String(completedOrders.length);

    document.querySelectorAll('#crmViewTabs .crm-view-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.crmView === state.crmView);
    });

    if (allNewTotal > 0 && state.crmView === 'new') {
      calloutEl.innerHTML = `
        <div class="crm-callout">
          <span>🔔 <strong>Tienes ${allNewTotal} pedido(s) nuevo(s) / por confirmar.</strong> Revisa comprobante, agrega envío/extras si aplica con <em>✏️ Editar</em> y confirma para avanzar en el funnel.</span>
          <button type="button" class="btn-secondary" data-jump-crm="funnel">Ver Funnel Completo →</button>
        </div>
      `;
    } else {
      calloutEl.innerHTML = '';
    }

    if (state.crmView === 'new') {
      stageFilterBar.classList.add('hidden');
      listEl.className = 'crm-cards-grid';
      if (!newOrders.length) {
        listEl.innerHTML = '<div class="panel-card" style="grid-column:1/-1;">🎉 No tienes pedidos nuevos sin atender en este rango de fecha.</div>';
        return;
      }
      const stCfg = FUNNEL_STAGES[0];
      listEl.innerHTML = newOrders.map((o) => renderCrmOrderCard(o, stCfg, false)).join('');
      return;
    }

    if (state.crmView === 'funnel') {
      stageFilterBar.classList.add('hidden');
      listEl.className = 'funnel-board';
      listEl.innerHTML = FUNNEL_STAGES.map((stage) => {
        const stageOrders = activeOrders.filter((o) => stage.statuses.includes(o.status));
        const stageTotal = stageOrders.reduce((s, o) => s + Number(o.total || 0), 0);
        return `
          <div class="funnel-col">
            <div class="funnel-col-head">
              <span class="funnel-col-title">${escapeHtml(stage.title)}</span>
              <span class="funnel-col-meta">${stageOrders.length} · ${money(stageTotal)}</span>
            </div>
            <div class="funnel-cards">
              ${stageOrders.length
                ? stageOrders.map((o) => renderCrmOrderCard(o, stage, true)).join('')
                : '<div style="text-align:center;padding:24px 8px;color:var(--muted);font-size:0.8rem;">Sin pedidos en esta etapa</div>'}
            </div>
          </div>
        `;
      }).join('');
      return;
    }

    if (state.crmView === 'followup') {
      stageFilterBar.classList.add('hidden');
      listEl.className = 'crm-cards-grid';
      if (!followUpOrders.length) {
        listEl.innerHTML = '<div class="panel-card" style="grid-column:1/-1;">🎉 ¡Todo al día! No hay pedidos atrasados pendientes de seguimiento en este rango de fecha.</div>';
        return;
      }
      listEl.innerHTML = followUpOrders.map((o) => {
        const stCfg = FUNNEL_STAGES.find((s) => s.statuses.includes(o.status));
        return renderCrmOrderCard(o, stCfg, false);
      }).join('');
      return;
    }

    // Vista Entregados & Remarketing
    const deliveredOnly = completedOrders.filter((o) => o.status === 'Entregado');
    const deliveredRev = deliveredOnly.reduce((s, o) => s + Number(o.total || 0), 0);
    calloutEl.innerHTML = IS_AGENCY_MODE
      ? `
        <div class="remarketing-bar">
          <div>
            <strong style="color:var(--forest-dark);">📣 Remarketing de Clientes Entregados (${deliveredOnly.length} pedidos · ${money(deliveredRev)})</strong>
            <div style="font-size:0.78rem;color:var(--muted);">Envía seguimiento post-entrega por WhatsApp o exporta la lista para crear un Público Personalizado / Similar en Meta Ads.</div>
          </div>
          <button type="button" id="exportAudienceBtn" class="btn-primary" style="padding:8px 14px;">Exportar Audiencia Meta CSV</button>
        </div>
      `
      : `
        <div class="remarketing-bar">
          <div>
            <strong style="color:var(--forest-dark);">💐 Clientes Entregados (${deliveredOnly.length} pedidos · ${money(deliveredRev)})</strong>
            <div style="font-size:0.78rem;color:var(--muted);">Historial de arreglos ya entregados. Usa el botón de WhatsApp en cada tarjeta para saludar o reactivar clientes en fechas especiales.</div>
          </div>
        </div>
      `;
    const expBtn = document.getElementById('exportAudienceBtn');
    if (expBtn) expBtn.addEventListener('click', () => exportMetaAudienceCsv(deliveredOnly));

    stageFilterBar.classList.remove('hidden');
    stageFilterBar.innerHTML = [
      `<button type="button" class="chip ${state.completedFilter === 'all' ? 'active' : ''}" data-comp-filter="all">Todos (${completedOrders.length})</button>`,
      `<button type="button" class="chip ${state.completedFilter === 'Entregado' ? 'active' : ''}" data-comp-filter="Entregado">Entregados (${deliveredOnly.length})</button>`,
      `<button type="button" class="chip ${state.completedFilter === 'Cancelado' ? 'active' : ''}" data-comp-filter="Cancelado">Cancelados</button>`,
    ].join('');

    const shownCompleted = state.completedFilter === 'all'
      ? completedOrders
      : completedOrders.filter((o) => o.status === state.completedFilter);

    listEl.className = 'crm-cards-grid';
    if (!shownCompleted.length) {
      listEl.innerHTML = '<div class="panel-card" style="grid-column:1/-1;">No hay pedidos completados o cancelados en este rango de fechas.</div>';
      return;
    }
    listEl.innerHTML = shownCompleted.map((o) => renderCrmOrderCard(o, null, false)).join('');
  }

  /* ===========================
   *  TAB 3: VENTAS & META
   * =========================== */

  function renderInsightsTab() {
    const ins = state.insights;
    const confirmedCount = Number(ins.confirmedEventsCount || 0);
    const rev = Number(ins.confirmedRevenue || 0);
    const avgTicket = confirmedCount > 0 ? rev / confirmedCount : 0;

    document.getElementById('kpiGrid').innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">Ingresos confirmados</div>
        <div class="kpi-val">${money(rev)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Conversiones Purchase (deduplicadas)</div>
        <div class="kpi-val">${confirmedCount}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Pedidos totales / pendientes</div>
        <div class="kpi-val">${ins.totalOrders || 0} <span style="font-size:0.95rem;color:var(--warn);">(${ins.pendingOrders || 0} pend.)</span></div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Ticket promedio confirmado</div>
        <div class="kpi-val">${money(avgTicket)}</div>
      </div>
    `;

    const dpaUrl = CFG.APPS_SCRIPT_URL + '?action=dpa_feed';
    const cfgSt = state.configStatus;
    document.getElementById('metaConfigBox').innerHTML = `
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
        <strong>URL Feed Meta DPA:</strong>
        <code style="background:var(--cream);padding:4px 8px;border-radius:6px;word-break:break-all;">${escapeHtml(dpaUrl)}</code>
        <button type="button" class="btn-secondary" id="copyDpaUrlBtn">Copiar URL Feed</button>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <span class="status-pill ${cfgSt.hasPixelId ? 'status-in' : 'status-warn'}">Meta Pixel ID: ${cfgSt.hasPixelId ? 'Configurado' : 'Pendiente en Script Properties'}</span>
        <span class="status-pill ${cfgSt.hasMetaToken ? 'status-in' : 'status-warn'}">Meta CAPI Token: ${cfgSt.hasMetaToken ? 'Activo (Server-side)' : 'Pendiente en Script Properties'}</span>
        <span class="status-pill ${cfgSt.hasPoketBaseUrl ? 'status-in' : 'status-info'}">Poket: ${cfgSt.hasPoketBaseUrl ? 'Link base activo' : 'Modo solicitud por WhatsApp'}</span>
        <span class="status-pill ${cfgSt.hasGeminiKey ? 'status-in' : 'status-warn'}">Gemini API Key: ${cfgSt.hasGeminiKey ? 'Activa (Server-side)' : 'Pendiente en Script Properties'}</span>
      </div>
    `;

    document.getElementById('copyDpaUrlBtn').addEventListener('click', () => {
      navigator.clipboard.writeText(dpaUrl).then(() => showGlobalAlert('URL del feed DPA copiada.', 'success'));
    });

    const setsList = state.productSets || [];
    document.getElementById('productSetsBody').innerHTML = setsList.length
      ? setsList.map((s) => {
          const setFeedUrl = dpaUrl + '&set=' + encodeURIComponent(s.name);
          const landingUrl = 'https://alegoriasni.github.io/?conjunto=' + encodeURIComponent(s.name);
          return `
            <tr>
              <td><strong>${escapeHtml(s.name)}</strong></td>
              <td>${s.inStockSkus} / ${s.totalSkus}</td>
              <td><code>custom_label_0 contains "${escapeHtml(s.name)}"</code></td>
              <td>${money(s.revenue)}</td>
              <td style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn-secondary" data-copy-text="${escapeHtml(setFeedUrl)}">Copiar Feed</button>
                <button type="button" class="btn-secondary" data-copy-text="${escapeHtml(landingUrl)}">Copiar Landing</button>
              </td>
            </tr>
          `;
        }).join('')
      : '<tr><td colspan="5">Sin conjuntos definidos.</td></tr>';

    const topSkus = ins.topSkus || [];
    document.getElementById('topSkusBody').innerHTML = topSkus.length
      ? topSkus.map((s) => `
          <tr>
            <td><strong>${escapeHtml(s.id)}</strong></td>
            <td>${escapeHtml(s.title)}</td>
            <td><span class="status-pill ${s.availability === 'in stock' ? 'status-in' : 'status-out'}">${escapeHtml(s.availability)}</span></td>
            <td>${s.sales_count || 0}</td>
            <td><strong>${money(s.revenue_total || 0)}</strong></td>
          </tr>
        `).join('')
      : '<tr><td colspan="5">Sin ventas confirmadas aún.</td></tr>';

    const utmList = ins.utmAttribution || [];
    document.getElementById('utmBody').innerHTML = utmList.length
      ? utmList.map((u) => `
          <tr>
            <td>${escapeHtml(u.source)}</td>
            <td>${escapeHtml(u.campaign)}</td>
            <td>${u.orders}</td>
            <td><strong>${money(u.revenue)}</strong></td>
          </tr>
        `).join('')
      : '<tr><td colspan="4">Sin pedidos confirmados con atribución aún.</td></tr>';

    document.getElementById('eventsBody').innerHTML = state.events.length
      ? state.events.slice(0, 30).map((ev) => `
          <tr>
            <td style="font-family:monospace;font-size:0.75rem;">${escapeHtml(ev.event_id)}</td>
            <td>${escapeHtml(ev.order_id)}</td>
            <td>${money(ev.value)}</td>
            <td>${escapeHtml(ev.content_ids)}</td>
            <td>${escapeHtml(ev.utm_source || 'directo')} ${ev.fbclid ? '· fbclid' : ''}</td>
            <td><span class="status-pill status-in">${escapeHtml(ev.status_sync)}</span></td>
          </tr>
        `).join('')
      : '<tr><td colspan="6">Bitácora vacía. Al confirmar un pedido aquí se registra la conversión Purchase deduplicada.</td></tr>';
  }

  async function handleExportCsv() {
    try {
      const data = await apiPost('exportConversionsCsv');
      const blob = new Blob([data.csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = data.filename || 'alegorias-conversiones.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showGlobalAlert(`CSV descargado (${data.count} conversiones deduplicadas).`, 'success');
    } catch (err) {
      showGlobalAlert(err.message, 'error');
    }
  }

  /* ===========================
   *  PEDIDO MANUAL CRM
   * =========================== */

  function openManualOrderModal() {
    document.getElementById('manOrderError').classList.add('hidden');
    document.getElementById('manualOrderForm').reset();
    document.getElementById('manDeliveryFee').value = '0';
    state.manualItems = [];

    const sel = document.getElementById('manSkuSelect');
    sel.innerHTML = state.catalog.map((p) =>
      `<option value="${escapeHtml(p.id)}">${escapeHtml(p.title)} (${money(p.priceNumeric)})</option>`
    ).join('');

    renderManualItems();
    document.getElementById('manualOrderModal').classList.remove('hidden');
  }

  function renderManualItems() {
    const listEl = document.getElementById('manItemsList');
    const prevEl = document.getElementById('manFinancialPreview');
    const deliv = Math.max(0, Number(document.getElementById('manDeliveryFee').value || 0));
    const disc = Math.max(0, Number((document.getElementById('manDiscount') || {}).value || 0));
    const method = document.getElementById('manPayMethod').value;

    if (!state.manualItems.length) {
      listEl.innerHTML = '<span style="color:var(--muted);">Aún no agregas arreglos al pedido.</span>';
    } else {
      listEl.innerHTML = state.manualItems.map((it, idx) => `
        <div style="display:flex;justify-content:space-between;align-items:center;background:#fff;padding:6px 8px;border-radius:8px;border:1px solid var(--border);">
          <span><strong>${it.qty}x</strong> ${escapeHtml(it.label)} (${money(it.unit_price * it.qty)})</span>
          <button type="button" class="btn-secondary" style="padding:3px 8px;" data-remove-man-item="${idx}">Quitar</button>
        </div>
      `).join('');
    }

    const subtotal = state.manualItems.reduce((s, it) => s + it.unit_price * it.qty, 0);
    const total = Math.max(0, subtotal - disc + deliv);
    if (method === 'efectivo_50') {
      const adv = Math.round(total * 0.5 * 100) / 100;
      prevEl.textContent = `Total: ${money(total)} | Ant: ${money(adv)} | Saldo: ${money(total - adv)}`;
    } else {
      prevEl.textContent = `Total: ${money(total)} (Pago 100%)`;
    }
  }

  async function handleSaveManualOrder(e) {
    e.preventDefault();
    const errEl = document.getElementById('manOrderError');
    errEl.classList.add('hidden');
    if (!state.manualItems.length) {
      errEl.textContent = 'Agrega al menos un arreglo del catálogo o personalizado.';
      errEl.classList.remove('hidden');
      return;
    }

    const btn = document.getElementById('saveManualOrderBtn');
    btn.disabled = true;
    btn.textContent = 'Guardando pedido...';
    const skipCapi = Boolean(document.getElementById('practiceModeChk') && document.getElementById('practiceModeChk').checked);

    try {
      const res = await apiPost('createManualOrder', {
        channel: document.getElementById('manChannel').value,
        status: document.getElementById('manStatus').value,
        customer_name: document.getElementById('manBuyerName').value.trim(),
        phone: document.getElementById('manBuyerPhone').value.trim(),
        recipient_name: document.getElementById('manRecipName').value.trim(),
        recipient_phone: document.getElementById('manRecipPhone').value.trim(),
        zone: document.getElementById('manZone').value.trim(),
        delivery_fee: Number(document.getElementById('manDeliveryFee').value || 0),
        discount: Number((document.getElementById('manDiscount') || {}).value || 0),
        address: document.getElementById('manAddress').value.trim(),
        payment_method: document.getElementById('manPayMethod').value,
        notes: document.getElementById('manNotes').value.trim(),
        items: state.manualItems,
        skip_capi: skipCapi,
      });
      document.getElementById('manualOrderModal').classList.add('hidden');
      showGlobalAlert(`Pedido manual ${res.order.order_id} creado en CRM.`, 'success');
      await loadDashboard();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Guardar pedido en CRM';
    }
  }

  /* ===========================
   *  EDITAR PEDIDO (EXTRAS / ENVÍO / DESCUENTO)
   * =========================== */

  function openEditOrderModal(orderId) {
    const o = state.orders.find((x) => x.order_id === orderId);
    if (!o) return;
    document.getElementById('editOrderError').classList.add('hidden');
    document.getElementById('editOrderTitle').textContent = 'Editar Pedido ' + o.order_id;
    document.getElementById('editOrderId').value = o.order_id;
    document.getElementById('editBuyerName').value = o.customer_name || '';
    document.getElementById('editBuyerPhone').value = o.phone || '';
    document.getElementById('editRecipName').value = o.recipient_name || o.customer_name || '';
    document.getElementById('editRecipPhone').value = o.recipient_phone || o.phone || '';
    document.getElementById('editZone').value = o.zone || '';
    document.getElementById('editAddress').value = o.address || '';
    document.getElementById('editDeliveryFee').value = Number(o.delivery_fee || 0);
    document.getElementById('editDiscount').value = Number(o.discount || 0);
    document.getElementById('editPayMethod').value = o.payment_method || 'transferencia';
    document.getElementById('editNotes').value = o.notes || '';

    const stSel = document.getElementById('editStatus');
    stSel.innerHTML = ORDER_STATUSES.map((s) => `<option value="${escapeHtml(s)}" ${s === o.status ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('');

    const skuSel = document.getElementById('editAddSkuSelect');
    skuSel.innerHTML = state.catalog.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.title)} (${money(p.priceNumeric)})</option>`).join('');

    let parsed = [];
    try { parsed = JSON.parse(o.items_json || '[]'); } catch (_) { parsed = []; }
    state.editItems = parsed.map((it) => ({
      id: it.id || 'CUSTOM',
      title: it.title || it.id || 'Arreglo',
      qty: Math.max(1, Number(it.qty || 1)),
      unit_price: Number(it.unit_price || 0),
      is_extra: Boolean(it.is_extra || it.id === 'EXTRA'),
    }));

    renderEditOrderItems();
    document.getElementById('orderEditModal').classList.remove('hidden');
  }

  function renderEditOrderItems() {
    const listEl = document.getElementById('editItemsList');
    const prevEl = document.getElementById('editFinancialPreview');

    if (!state.editItems.length) {
      listEl.innerHTML = '<div style="color:var(--danger);font-size:0.82rem;">Agrega al menos un arreglo o extra.</div>';
    } else {
      listEl.innerHTML = state.editItems.map((it, idx) => `
        <div style="display:grid;grid-template-columns:1fr 68px 92px auto;gap:6px;align-items:center;background:#fff;padding:6px 8px;border-radius:8px;border:1px solid var(--border);font-size:0.82rem;">
          <input type="text" class="form-control" style="padding:5px 8px;font-size:0.8rem;" data-edit-item-title="${idx}" value="${escapeHtml(it.title)}">
          <input type="number" class="form-control" style="padding:5px 6px;font-size:0.8rem;" data-edit-item-qty="${idx}" value="${it.qty}" min="1">
          <input type="number" class="form-control" style="padding:5px 6px;font-size:0.8rem;" data-edit-item-price="${idx}" value="${it.unit_price}" min="0">
          <button type="button" class="btn-secondary" style="padding:4px 8px;" data-remove-edit-item="${idx}">×</button>
        </div>
      `).join('');
    }

    const subtotal = state.editItems.reduce((s, it) => s + Number(it.unit_price || 0) * Number(it.qty || 1), 0);
    const deliv = Math.max(0, Number(document.getElementById('editDeliveryFee').value || 0));
    const disc = Math.max(0, Number(document.getElementById('editDiscount').value || 0));
    const total = Math.max(0, subtotal - disc + deliv);
    const method = document.getElementById('editPayMethod').value;
    let extraTxt = '';
    if (method === 'efectivo_50') {
      const adv = Math.round(total * 0.5 * 100) / 100;
      extraTxt = ` | Anticipo 50%: ${money(adv)} | Saldo: ${money(total - adv)}`;
    }
    prevEl.textContent = `Subtotal: ${money(subtotal)} − Desc: ${money(disc)} + Envío: ${money(deliv)} = Total: ${money(total)}${extraTxt}`;
  }

  async function handleSaveEditOrder(e) {
    e.preventDefault();
    const errEl = document.getElementById('editOrderError');
    errEl.classList.add('hidden');
    if (!state.editItems.length) {
      errEl.textContent = 'El pedido debe tener al menos un arreglo o extra.';
      errEl.classList.remove('hidden');
      return;
    }

    const btn = document.getElementById('saveEditOrderBtn');
    btn.disabled = true;
    btn.textContent = 'Guardando cambios...';
    const skipCapi = Boolean(document.getElementById('practiceModeChk') && document.getElementById('practiceModeChk').checked);

    try {
      const res = await apiPost('updateOrder', {
        skip_capi: skipCapi,
        order: {
          order_id: document.getElementById('editOrderId').value,
          customer_name: document.getElementById('editBuyerName').value.trim(),
          phone: document.getElementById('editBuyerPhone').value.trim(),
          recipient_name: document.getElementById('editRecipName').value.trim(),
          recipient_phone: document.getElementById('editRecipPhone').value.trim(),
          zone: document.getElementById('editZone').value.trim(),
          address: document.getElementById('editAddress').value.trim(),
          delivery_fee: Number(document.getElementById('editDeliveryFee').value || 0),
          discount: Number(document.getElementById('editDiscount').value || 0),
          payment_method: document.getElementById('editPayMethod').value,
          status: document.getElementById('editStatus').value,
          notes: document.getElementById('editNotes').value.trim(),
          items: state.editItems,
        },
      });
      document.getElementById('orderEditModal').classList.add('hidden');
      showGlobalAlert(`Pedido ${res.order.order_id} actualizado (Total: ${money(res.order.total)}).`, 'success');
      await loadDashboard();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Guardar cambios del pedido';
    }
  }

  /* ===========================
   *  INGESTA MASIVA GEMINI IA
   * =========================== */

  function renderGeminiBatchList() {
    const listEl = document.getElementById('geminiBatchList');
    const saveAllBtn = document.getElementById('geminiSaveAllBtn');
    if (!state.geminiDrafts.length) {
      listEl.innerHTML = '';
      saveAllBtn.classList.add('hidden');
      return;
    }
    saveAllBtn.classList.remove('hidden');
    listEl.innerHTML = state.geminiDrafts.map((d, idx) => `
      <div class="order-card" data-g-idx="${idx}" style="grid-template-columns:96px 1fr;display:grid;gap:12px;align-items:start;">
        <img src="${d.dataUrl}" alt="" style="width:96px;height:96px;object-fit:cover;border-radius:10px;border:1px solid var(--border);">
        <div style="display:grid;gap:6px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <span class="status-pill ${d.extractedFromText ? 'status-in' : 'status-info'}">
              ${d.extractedFromText ? 'Extraído de arte' : 'Sugerido por Gemini'} (${escapeHtml(d.model || 'gemini')})
            </span>
            <button type="button" class="btn-secondary" data-remove-g="${idx}">Quitar</button>
          </div>
          <div style="display:grid;grid-template-columns:1fr 120px 140px;gap:8px;">
            <input type="text" class="form-control" data-g-field="title" data-g-idx="${idx}" value="${escapeHtml(d.title)}" placeholder="Título">
            <input type="number" class="form-control" data-g-field="priceNumeric" data-g-idx="${idx}" value="${d.priceNumeric}" placeholder="C$">
            <select class="form-control" data-g-field="occasion" data-g-idx="${idx}">
              ${['romance', 'cumpleanos', 'detalles', 'especiales'].map((o) => `<option value="${o}" ${d.occasion === o ? 'selected' : ''}>${o}</option>`).join('')}
            </select>
          </div>
          <textarea rows="2" class="form-control" data-g-field="description" data-g-idx="${idx}" placeholder="Descripción">${escapeHtml(d.description)}</textarea>
        </div>
      </div>
    `).join('');
  }

  async function handleGeminiFilesSelected(e) {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const progEl = document.getElementById('geminiProgress');
    const errEl = document.getElementById('geminiError');
    errEl.classList.add('hidden');
    progEl.classList.remove('hidden');

    const targetSet = document.getElementById('geminiTargetSet').value.trim() || 'general';
    state.geminiDrafts = [];
    renderGeminiBatchList();

    for (let i = 0; i < files.length; i++) {
      progEl.textContent = `Analizando foto ${i + 1} de ${files.length} con Gemini (${files[i].name})...`;
      try {
        const compressed = await compressImageOnCanvas(files[i], 1000, 0.8);
        const res = await apiPost('analyzeImageWithGemini', {
          base64: compressed.dataUrl,
          mimeType: 'image/jpeg',
          targetSet,
        });
        const sug = res.suggestion || {};
        state.geminiDrafts.push({
          fileName: files[i].name,
          dataUrl: compressed.dataUrl,
          title: sug.title || 'Arreglo Floral',
          description: sug.description || '',
          priceNumeric: sug.priceNumeric || 1000,
          occasion: sug.occasion || 'especiales',
          extractedFromText: Boolean(sug.extractedFromText),
          model: res.model || 'gemini',
        });
        renderGeminiBatchList();
      } catch (err) {
        errEl.textContent = `Error en ${files[i].name}: ${err.message}`;
        errEl.classList.remove('hidden');
      }
    }
    progEl.textContent = `Análisis completado (${state.geminiDrafts.length} arreglos listos para revisar y guardar).`;
  }

  async function handleGeminiSaveAll() {
    if (!state.geminiDrafts.length) return;
    const btn = document.getElementById('geminiSaveAllBtn');
    const progEl = document.getElementById('geminiProgress');
    const errEl = document.getElementById('geminiError');
    errEl.classList.add('hidden');
    btn.disabled = true;

    const targetSet = (document.getElementById('geminiTargetSet').value.trim().toLowerCase().replace(/\s+/g, '_')) || 'general';
    const isDraft = document.getElementById('geminiDraftChk').checked;
    const statusTag = isDraft ? 'borrador_prueba' : 'activo';

    try {
      for (let i = 0; i < state.geminiDrafts.length; i++) {
        const d = state.geminiDrafts[i];
        btn.textContent = `Subiendo y guardando ${i + 1} de ${state.geminiDrafts.length}...`;
        progEl.textContent = `Subiendo foto de "${d.title}" a Drive...`;
        const slug = (d.title || 'arreglo').toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const up = await apiPost('uploadImage', {
          base64: d.dataUrl,
          filename: `${slug}-${Date.now()}.jpg`,
          mimeType: 'image/jpeg',
          subfolder: targetSet,
        });
        await apiPost('saveProduct', {
          product: {
            title: d.title,
            description: d.description,
            price: Number(d.priceNumeric),
            availability: 'in stock',
            custom_label_0: `${targetSet}|${statusTag}|${d.occasion}`,
            image_link: up.image_link,
          },
        });
      }
      document.getElementById('geminiBatchModal').classList.add('hidden');
      state.geminiDrafts = [];
      showGlobalAlert('Lote generado por Gemini guardado en Drive y Catalogo.', 'success');
      await loadDashboard();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Subir fotos a Drive y Guardar lote en Catálogo';
    }
  }

  /* ===========================
   *  EVENTOS UI & ARRANQUE
   * =========================== */

  function bindEvents() {
    document.getElementById('loginForm').addEventListener('submit', handleLogin);
    document.getElementById('logoutBtn').addEventListener('click', clearSession);
    document.getElementById('refreshAllBtn').addEventListener('click', loadDashboard);

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.activeTab = btn.dataset.tab;
        ['catalog', 'conjuntos', 'orders', 'insights'].forEach((t) => {
          document.getElementById('tab-' + t).classList.toggle('hidden', t !== state.activeTab);
        });
      });
    });

    document.getElementById('newConjuntoBtn').addEventListener('click', () => openConjuntoModal(null));
    document.getElementById('closeConjuntoModal').addEventListener('click', () => {
      document.getElementById('conjuntoEditModal').classList.add('hidden');
    });
    document.getElementById('conjuntoForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('conjuntoFormError');
      errEl.classList.add('hidden');
      const btn = document.getElementById('saveConjuntoBtn');
      btn.disabled = true;
      btn.textContent = 'Guardando...';
      try {
        await apiPost('saveConjunto', {
          conjunto: {
            set_key: document.getElementById('conjKey').value.trim(),
            eyebrow: document.getElementById('conjEyebrow').value.trim(),
            title: document.getElementById('conjTitle').value.trim(),
            subtitle: document.getElementById('conjSubtitle').value.trim(),
            theme: document.getElementById('conjTheme').value,
            cta_text: document.getElementById('conjCta').value.trim(),
            visible_en_tienda: document.getElementById('conjVisible').checked,
            mostrar_banner: document.getElementById('conjBanner').checked,
            mostrar_tab: document.getElementById('conjTab').checked,
            excluir_de_general: document.getElementById('conjExclude').checked,
          },
        });
        document.getElementById('conjuntoEditModal').classList.add('hidden');
        showGlobalAlert('Conjunto y banner guardados en Google Sheets.', 'success');
        await loadDashboard();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Guardar Conjunto & Banner';
      }
    });

    document.getElementById('conjuntosCardsList').addEventListener('click', async (e) => {
      const editBtn = e.target.closest('[data-edit-conjunto]');
      if (editBtn) {
        const key = editBtn.dataset.editConjunto;
        const found = getMergedConjuntos().find((c) => c.set_key === key);
        if (found) openConjuntoModal(found);
        return;
      }
      const visBtn = e.target.closest('[data-toggle-conj-vis]');
      if (visBtn) {
        const key = visBtn.dataset.toggleConjVis;
        const found = getMergedConjuntos().find((c) => c.set_key === key);
        if (!found) return;
        visBtn.disabled = true;
        try {
          await apiPost('saveConjunto', {
            conjunto: { ...found, visible_en_tienda: !found.visible_en_tienda },
          });
          showGlobalAlert(`Visibilidad de "${key}" actualizada.`, 'success');
          await loadDashboard();
        } catch (err) {
          showGlobalAlert(err.message, 'error');
        }
        return;
      }
      const availBtn = e.target.closest('[data-bulk-avail]');
      if (availBtn) {
        const key = availBtn.dataset.bulkAvail;
        const avail = availBtn.dataset.avail;
        availBtn.disabled = true;
        try {
          const res = await apiPost('bulkSetAvailability', { set_key: key, availability: avail });
          showGlobalAlert(`${res.updated} SKUs de "${key}" marcados como "${avail}".`, 'success');
          await loadDashboard();
        } catch (err) {
          showGlobalAlert(err.message, 'error');
        }
      }
    });

    document.getElementById('adminCatalogSearch').addEventListener('input', (e) => {
      state.catalogSearch = e.target.value;
      renderCatalogTab();
    });

    document.getElementById('adminSetFilter').addEventListener('change', (e) => {
      state.setFilter = e.target.value;
      renderCatalogTab();
    });

    function syncProductLabelField() {
      const setVal = (document.getElementById('prodSetInput').value.trim().toLowerCase().replace(/\s+/g, '_')) || 'siempre_activo';
      const occVal = document.getElementById('prodOccasion').value;
      const statusVal = document.getElementById('prodDraftChk').checked ? 'borrador_prueba' : 'activo';
      document.getElementById('prodLabel').value = [setVal, statusVal, occVal].join('|');
    }

    ['prodSetInput', 'prodOccasion', 'prodDraftChk'].forEach((id) => {
      document.getElementById(id).addEventListener('change', syncProductLabelField);
      document.getElementById(id).addEventListener('input', syncProductLabelField);
    });

    document.getElementById('bulkAssignBtn').addEventListener('click', async () => {
      const setVal = document.getElementById('bulkSetInput').value.trim();
      if (!setVal) { showGlobalAlert('Escribe o elige un nombre de conjunto.', 'error'); return; }
      try {
        await apiPost('bulkUpdateSet', { ids: Array.from(state.selectedSkus), addTag: setVal });
        state.selectedSkus.clear();
        updateBulkBar();
        showGlobalAlert(`Conjunto "${setVal}" asignado en lote.`, 'success');
        await loadDashboard();
      } catch (err) {
        showGlobalAlert(err.message, 'error');
      }
    });

    document.getElementById('bulkActivateBtn').addEventListener('click', async () => {
      try {
        await apiPost('bulkUpdateSet', { ids: Array.from(state.selectedSkus), setActive: true });
        state.selectedSkus.clear();
        updateBulkBar();
        showGlobalAlert('Arreglos publicados (borrador_prueba removido).', 'success');
        await loadDashboard();
      } catch (err) {
        showGlobalAlert(err.message, 'error');
      }
    });

    document.getElementById('bulkClearBtn').addEventListener('click', () => {
      state.selectedSkus.clear();
      updateBulkBar();
      renderCatalogTab();
    });

    document.addEventListener('click', (e) => {
      const copyBtn = e.target.closest('[data-copy-text]');
      if (!copyBtn) return;
      navigator.clipboard.writeText(copyBtn.dataset.copyText).then(() => {
        showGlobalAlert('Enlace copiado al portapapeles.', 'success');
      });
    });

    document.getElementById('newProductBtn').addEventListener('click', () => openProductModal(null));
    document.getElementById('openGeminiBatchBtn').addEventListener('click', () => {
      state.geminiDrafts = [];
      document.getElementById('geminiFilesInput').value = '';
      document.getElementById('geminiProgress').classList.add('hidden');
      document.getElementById('geminiError').classList.add('hidden');
      renderGeminiBatchList();
      document.getElementById('geminiBatchModal').classList.remove('hidden');
    });
    document.getElementById('closeGeminiModal').addEventListener('click', () => {
      document.getElementById('geminiBatchModal').classList.add('hidden');
    });
    document.getElementById('geminiFilesInput').addEventListener('change', handleGeminiFilesSelected);
    document.getElementById('geminiSaveAllBtn').addEventListener('click', handleGeminiSaveAll);
    document.getElementById('geminiBatchList').addEventListener('input', (e) => {
      const idx = e.target.dataset.gIdx;
      const field = e.target.dataset.gField;
      if (idx !== undefined && field && state.geminiDrafts[idx]) {
        state.geminiDrafts[idx][field] = e.target.value;
      }
    });
    document.getElementById('geminiBatchList').addEventListener('click', (e) => {
      const rem = e.target.closest('[data-remove-g]');
      if (rem) {
        state.geminiDrafts.splice(Number(rem.dataset.removeG), 1);
        renderGeminiBatchList();
      }
    });
    document.getElementById('closeProductModal').addEventListener('click', () => {
      document.getElementById('productEditModal').classList.add('hidden');
    });
    document.getElementById('prodPhotoFile').addEventListener('change', handlePhotoUpload);
    document.getElementById('productForm').addEventListener('submit', handleSaveProduct);

    document.getElementById('adminCatalogGrid').addEventListener('change', (e) => {
      const chk = e.target.closest('[data-select-sku]');
      if (!chk) return;
      const id = chk.dataset.selectSku;
      if (chk.checked) state.selectedSkus.add(id);
      else state.selectedSkus.delete(id);
      updateBulkBar();
    });

    document.getElementById('adminCatalogGrid').addEventListener('click', async (e) => {
      const toggleBtn = e.target.closest('[data-toggle-sku]');
      if (toggleBtn) {
        const id = toggleBtn.dataset.toggleSku;
        toggleBtn.disabled = true;
        try {
          await apiPost('toggleAvailability', { id });
          showGlobalAlert(`Disponibilidad actualizada para ${id}.`, 'success');
          await loadDashboard();
        } catch (err) {
          showGlobalAlert(err.message, 'error');
        }
        return;
      }
      const editBtn = e.target.closest('[data-edit-sku]');
      if (editBtn) {
        const item = state.catalog.find((p) => p.id === editBtn.dataset.editSku);
        if (item) openProductModal(item);
      }
    });

    document.getElementById('crmViewTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-crm-view]');
      if (!btn) return;
      state.crmView = btn.dataset.crmView;
      renderOrdersTab();
    });

    document.getElementById('crmDateChips').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-date-preset]');
      if (!chip) return;
      document.querySelectorAll('#crmDateChips .chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      state.datePreset = chip.dataset.datePreset;
      if (state.datePreset !== 'custom') {
        document.getElementById('crmDateFrom').value = '';
        document.getElementById('crmDateTo').value = '';
        state.dateFrom = '';
        state.dateTo = '';
      }
      renderOrdersTab();
    });

    ['crmDateFrom', 'crmDateTo'].forEach((id) => {
      document.getElementById(id).addEventListener('change', () => {
        state.dateFrom = document.getElementById('crmDateFrom').value;
        state.dateTo = document.getElementById('crmDateTo').value;
        if (state.dateFrom || state.dateTo) {
          state.datePreset = 'custom';
          document.querySelectorAll('#crmDateChips .chip').forEach((c) => c.classList.remove('active'));
        }
        renderOrdersTab();
      });
    });

    document.getElementById('crmStageFilterBar').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-comp-filter]');
      if (!chip) return;
      state.completedFilter = chip.dataset.compFilter;
      renderOrdersTab();
    });

    document.getElementById('orderSearch').addEventListener('input', (e) => {
      state.orderSearch = e.target.value;
      renderOrdersTab();
    });

    async function applyOrderStatusChange(orderId, nextStatus, triggerBtn) {
      const origText = triggerBtn.textContent;
      triggerBtn.disabled = true;
      triggerBtn.textContent = '...';
      const skipCapi = Boolean(document.getElementById('practiceModeChk') && document.getElementById('practiceModeChk').checked);
      try {
        const res = await apiPost('updateOrderStatus', { order_id: orderId, status: nextStatus, skip_capi: skipCapi });
        const convNote = res.conversion && res.conversion.recorded
          ? ` Conversión registrada (${res.conversion.status_sync}).`
          : '';
        showGlobalAlert(`Pedido ${orderId} movido a "${nextStatus}".${convNote}`, 'success');
        await loadDashboard();
      } catch (err) {
        showGlobalAlert(err.message, 'error');
        triggerBtn.disabled = false;
        triggerBtn.textContent = origText;
      }
    }

    document.getElementById('ordersList').addEventListener('click', async (e) => {
      const editBtn = e.target.closest('[data-edit-order]');
      if (editBtn) {
        openEditOrderModal(editBtn.dataset.editOrder);
        return;
      }

      const quickBtn = e.target.closest('[data-quick-status]');
      if (quickBtn) {
        await applyOrderStatusChange(quickBtn.dataset.quickStatus, quickBtn.dataset.nextStatus, quickBtn);
        return;
      }

      const saveBtn = e.target.closest('[data-save-order]');
      if (saveBtn) {
        const orderId = saveBtn.dataset.saveOrder;
        const sel = document.querySelector(`[data-status-select="${CSS.escape(orderId)}"]`);
        const nextStatus = sel ? sel.value : '';
        await applyOrderStatusChange(orderId, nextStatus, saveBtn);
        return;
      }

      const copyBtn = e.target.closest('[data-copy-wa]');
      if (copyBtn) {
        const orderId = copyBtn.dataset.copyWa;
        const order = state.orders.find((o) => o.order_id === orderId);
        const sel = document.querySelector(`[data-status-select="${CSS.escape(orderId)}"]`);
        const currentStatus = sel ? sel.value : (order ? order.status : '');
        if (!order) return;
        const msg = buildAdminWhatsappMessage(order, currentStatus, evaluateFollowUp(order));
        navigator.clipboard.writeText(msg).then(() => {
          showGlobalAlert(`Mensaje de WhatsApp copiado para ${orderId}.`, 'success');
        });
      }
    });

    document.getElementById('newManualOrderBtn').addEventListener('click', openManualOrderModal);
    document.getElementById('closeManualOrderModal').addEventListener('click', () => {
      document.getElementById('manualOrderModal').classList.add('hidden');
    });
    document.getElementById('manSameChk').addEventListener('change', (e) => {
      if (e.target.checked) {
        document.getElementById('manRecipName').value = document.getElementById('manBuyerName').value.trim();
        document.getElementById('manRecipPhone').value = document.getElementById('manBuyerPhone').value.trim();
      }
    });
    document.getElementById('manAddSkuBtn').addEventListener('click', () => {
      const id = document.getElementById('manSkuSelect').value;
      const qty = Math.max(1, Number(document.getElementById('manSkuQty').value || 1));
      const p = state.catalog.find((x) => x.id === id);
      if (!p) return;
      state.manualItems.push({ id: p.id, label: p.title, qty, unit_price: p.priceNumeric });
      renderManualItems();
    });
    document.getElementById('manAddCustomBtn').addEventListener('click', () => {
      const title = document.getElementById('manCustomTitle').value.trim();
      const price = Number(document.getElementById('manCustomPrice').value || 0);
      if (!title || price <= 0) return;
      state.manualItems.push({ id: 'CUSTOM', custom_title: title, label: title, qty: 1, unit_price: price });
      document.getElementById('manCustomTitle').value = '';
      document.getElementById('manCustomPrice').value = '';
      renderManualItems();
    });
    document.getElementById('manItemsList').addEventListener('click', (e) => {
      const rem = e.target.closest('[data-remove-man-item]');
      if (rem) {
        state.manualItems.splice(Number(rem.dataset.removeManItem), 1);
        renderManualItems();
      }
    });
    document.getElementById('manDeliveryFee').addEventListener('input', renderManualItems);
    document.getElementById('manDiscount').addEventListener('input', renderManualItems);
    document.getElementById('manPayMethod').addEventListener('change', renderManualItems);
    document.getElementById('manualOrderForm').addEventListener('submit', handleSaveManualOrder);

    document.getElementById('headerNewOrdersPill').addEventListener('click', () => {
      document.querySelector('.tab-btn[data-tab="orders"]').click();
      state.crmView = 'new';
      renderOrdersTab();
    });

    document.getElementById('crmNewCallout').addEventListener('click', (e) => {
      const jump = e.target.closest('[data-jump-crm]');
      if (jump) {
        state.crmView = jump.dataset.jumpCrm;
        renderOrdersTab();
      }
    });

    document.getElementById('closeOrderEditModal').addEventListener('click', () => {
      document.getElementById('orderEditModal').classList.add('hidden');
    });
    document.getElementById('editAddSkuBtn').addEventListener('click', () => {
      const id = document.getElementById('editAddSkuSelect').value;
      const qty = Math.max(1, Number(document.getElementById('editAddSkuQty').value || 1));
      const p = state.catalog.find((x) => x.id === id);
      if (!p) return;
      state.editItems.push({ id: p.id, title: p.title, qty, unit_price: p.priceNumeric, is_extra: false });
      renderEditOrderItems();
    });
    document.getElementById('editAddExtraBtn').addEventListener('click', () => {
      const title = document.getElementById('editExtraTitle').value.trim();
      const qty = Math.max(1, Number(document.getElementById('editExtraQty').value || 1));
      const price = Math.max(0, Number(document.getElementById('editExtraPrice').value || 0));
      if (!title) return;
      state.editItems.push({ id: 'EXTRA', title, qty, unit_price: price, is_extra: true });
      document.getElementById('editExtraTitle').value = '';
      document.getElementById('editExtraQty').value = '1';
      document.getElementById('editExtraPrice').value = '';
      renderEditOrderItems();
    });
    document.getElementById('editItemsList').addEventListener('input', (e) => {
      const tIdx = e.target.dataset.editItemTitle;
      const qIdx = e.target.dataset.editItemQty;
      const pIdx = e.target.dataset.editItemPrice;
      if (tIdx !== undefined && state.editItems[tIdx]) state.editItems[tIdx].title = e.target.value;
      if (qIdx !== undefined && state.editItems[qIdx]) {
        state.editItems[qIdx].qty = Math.max(1, Number(e.target.value || 1));
        renderEditOrderItems();
      }
      if (pIdx !== undefined && state.editItems[pIdx]) {
        state.editItems[pIdx].unit_price = Math.max(0, Number(e.target.value || 0));
        renderEditOrderItems();
      }
    });
    document.getElementById('editItemsList').addEventListener('click', (e) => {
      const rem = e.target.closest('[data-remove-edit-item]');
      if (rem) {
        state.editItems.splice(Number(rem.dataset.removeEditItem), 1);
        renderEditOrderItems();
      }
    });
    ['editDeliveryFee', 'editDiscount', 'editPayMethod'].forEach((id) => {
      document.getElementById(id).addEventListener('input', renderEditOrderItems);
      document.getElementById(id).addEventListener('change', renderEditOrderItems);
    });
    document.getElementById('orderEditForm').addEventListener('submit', handleSaveEditOrder);

    document.getElementById('exportCsvBtn').addEventListener('click', handleExportCsv);
    document.getElementById('testCapiBtn').addEventListener('click', async () => {
      const btn = document.getElementById('testCapiBtn');
      const testCode = document.getElementById('metaTestCodeInput').value.trim();
      btn.disabled = true;
      btn.textContent = 'Probando CAPI...';
      try {
        const res = await apiPost('testMetaCapi', { test_event_code: testCode });
        showGlobalAlert(`Meta CAPI conectado OK (Pixel ${res.pixelId}).`, 'success');
      } catch (err) {
        showGlobalAlert('Error Meta CAPI: ' + err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Probar Meta CAPI';
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (IS_AGENCY_MODE) {
      document.querySelectorAll('.tab-btn[data-tab="conjuntos"], .tab-btn[data-tab="insights"]').forEach((btn) => {
        btn.classList.remove('hidden');
      });
    }
    bindEvents();
    const session = getSavedSession();
    if (session) {
      state.token = session.token;
      enterAdmin();
    }
  });
})();
