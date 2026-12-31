(function () {
  'use strict';

  const CFG = window.ALEGORIAS_CONFIG;
  const CART_KEY = 'alegorias_cart_v1';
  const UTM_KEY = 'alegorias_attribution_v1';
  const CACHE_KEY = 'alegorias_catalog_cache_v1';

  const SEASONAL_SETS = ['purisima', 'navidad'];

  const state = {
    catalog: [],
    sets: [],
    cart: loadJson(CART_KEY, []),
    filter: 'all',
    conjuntoFilter: new URLSearchParams(window.location.search).get('conjunto') || new URLSearchParams(window.location.search).get('set') || '',
    sort: 'featured',
    search: '',
    activeProduct: null,
    pixelId: CFG.META_PIXEL_ID || '',
    poketBaseUrl: CFG.POKET_BASE_URL || '',
    pixelReady: false,
  };

  /* ===========================
   *  UTILIDADES & PERSISTENCIA
   * =========================== */

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function saveJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {}
  }

  function formatMoney(num) {
    const val = Number(num || 0);
    return CFG.CURRENCY_SYMBOL + ' ' + val.toLocaleString('en-US', {
      minimumFractionDigits: val % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    });
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getOccasionTag(item) {
    const tags = Array.isArray(item.tags) ? item.tags : [];
    const known = ['romance', 'cumpleanos', 'detalles', 'especiales'];
    const found = tags.find((t) => known.includes(t.toLowerCase()));
    return found || (tags[tags.length - 1] || 'floral');
  }

  function occasionLabel(tag) {
    const map = {
      romance: 'Romance',
      cumpleanos: 'Cumpleaños',
      detalles: 'Detalles',
      especiales: 'Especiales',
    };
    return map[String(tag).toLowerCase()] || tag;
  }

  /* ===========================
   *  ATRIBUCIÓN UTM & FBCLID
   * =========================== */

  function captureAttribution() {
    const params = new URLSearchParams(window.location.search);
    const keys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid'];
    const current = loadJson(UTM_KEY, {});
    let updated = false;

    keys.forEach((k) => {
      const val = params.get(k);
      if (val) {
        current[k] = val;
        updated = true;
      }
    });

    if (updated) {
      current.captured_at = new Date().toISOString();
      saveJson(UTM_KEY, current);
    }
    return current;
  }

  function getCookieValue(name) {
    try {
      const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
      return m ? decodeURIComponent(m[1]) : '';
    } catch (_) {
      return '';
    }
  }

  function getAttribution() {
    return loadJson(UTM_KEY, {});
  }

  /* ===========================
   *  META PIXEL (CON EVENT_ID)
   * =========================== */

  function initMetaPixel(pixelId) {
    const cleanId = String(pixelId || '').trim();
    if (!cleanId || state.pixelReady) return;
    state.pixelId = cleanId;

    if (window.fbq && window.__alegoriasHeadPixelId === cleanId) {
      state.pixelReady = true;
      return;
    }

    if (!window.fbq) {
      !(function (f, b, e, v, n, t, s) {
        if (f.fbq) return;
        n = f.fbq = function () {
          n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
        };
        if (!f._fbq) f._fbq = n;
        n.push = n;
        n.loaded = true;
        n.version = '2.0';
        n.queue = [];
        t = b.createElement(e);
        t.async = true;
        t.src = v;
        s = b.getElementsByTagName(e)[0];
        s.parentNode.insertBefore(t, s);
      })(window, document, 'script', 'https://connect.facebook.net/en_US/fbevents.js');
    }

    window.fbq('init', cleanId);
    window.fbq('track', 'PageView');
    state.pixelReady = true;
  }

  function trackPixel(eventName, params, eventId) {
    window.__alegoriasPixelLog = window.__alegoriasPixelLog || [];
    window.__alegoriasPixelLog.push({
      eventName,
      params,
      eventId: eventId || null,
      ts: new Date().toISOString(),
    });
    if (typeof window.fbq === 'function' && state.pixelReady) {
      if (eventId) {
        window.fbq('track', eventName, params, { eventID: eventId });
      } else {
        window.fbq('track', eventName, params);
      }
    }
  }

  /* ===========================
   *  CARGA DE CATÁLOGO
   * =========================== */

  async function loadCatalog() {
    const cached = loadJson(CACHE_KEY, null);
    if (cached && Array.isArray(cached.items) && cached.items.length) {
      state.catalog = cached.items;
      state.sets = cached.sets || [];
      renderCatalog();
      handleDeepLink();
    }

    try {
      const resp = await fetch(CFG.APPS_SCRIPT_URL + '?action=catalog');
      const data = await resp.json();
      if (!data.ok || !Array.isArray(data.items)) {
        throw new Error(data.error || 'No se pudo cargar el catálogo');
      }

      state.catalog = data.items;
      state.sets = Array.isArray(data.sets) ? data.sets : [];
      if (data.config) {
        if (data.config.pixelId) initMetaPixel(data.config.pixelId);
        if (data.config.poketBaseUrl) state.poketBaseUrl = data.config.poketBaseUrl;
      }

      saveJson(CACHE_KEY, { items: data.items, sets: state.sets, savedAt: Date.now() });
      renderCatalog();
      handleDeepLink();
    } catch (err) {
      if (!state.catalog.length) {
        document.getElementById('catalogGrid').innerHTML =
          '<div class="empty-state">No pudimos cargar los arreglos en este momento. <a href="https://wa.me/' +
          escapeHtml(CFG.WHATSAPP_NUMBER) + '" target="_blank" rel="noopener" class="wa-track-link" style="color:var(--forest);font-weight:700;">Escríbenos por WhatsApp aquí</a>.</div>';
        document.getElementById('catalogCount').textContent = '0 arreglos';
      }
    }
  }

  function itemHasTag(item, tagKey) {
    return (item.tags || []).map((t) => String(t).toLowerCase()).includes(String(tagKey).toLowerCase());
  }

  function getVisibleSetsWithItems() {
    if (!state.sets.length) {
      return state.catalog.some((i) => itemHasTag(i, 'purisima'))
        ? [{
            set_key: 'purisima',
            title: 'Colección La Purísima',
            subtitle: 'Arreglos de 1 metro, ánforas, botones de rosa y cirios para tu altar.',
            eyebrow: 'Temporada Especial',
            theme: 'azul_purisima',
            cta_text: 'Ver Especial Purísima →',
            visible_en_tienda: true,
            mostrar_banner: true,
            mostrar_tab: true,
            excluir_de_general: true,
          }]
        : [];
    }
    return state.sets.filter((s) =>
      s.visible_en_tienda && state.catalog.some((i) => itemHasTag(i, s.set_key))
    );
  }

  function getExcludedGeneralKeys() {
    const excluded = new Set(SEASONAL_SETS);
    state.sets.forEach((s) => {
      if (s.excluir_de_general || !s.visible_en_tienda) {
        excluded.add(s.set_key);
      }
    });
    return Array.from(excluded);
  }

  function isHiddenBySeason(item) {
    const hiddenSets = state.sets.filter((s) => !s.visible_en_tienda).map((s) => s.set_key);
    if (!hiddenSets.length) return false;
    const itemTags = (item.tags || []).map((t) => String(t).toLowerCase());
    // Si un item pertenece a un conjunto explícitamente oculto (ej. purisima en enero)
    return hiddenSets.some((k) => itemTags.includes(k));
  }

  function renderSeasonUI() {
    const tabsEl = document.getElementById('collectionTabs');
    const bannerHost = document.getElementById('seasonBannerHost');
    const titleEl = document.getElementById('catalogSectionTitle');
    const occRow = document.getElementById('occasionFilters');
    const visibleSets = getVisibleSetsWithItems();
    const tabSets = visibleSets.filter((s) => s.mostrar_tab);
    const bannerSets = visibleSets.filter((s) => s.mostrar_banner);
    const activeConj = state.conjuntoFilter.trim().toLowerCase();

    if (tabsEl) {
      tabsEl.classList.toggle('hidden', tabSets.length === 0);
      if (tabSets.length > 0) {
        tabsEl.innerHTML = [
          `<button type="button" class="collection-tab ${!activeConj ? 'active' : ''}" data-collection="regular">Catálogo General</button>`,
          ...tabSets.map((s) => `
            <button type="button" class="collection-tab season-tab ${activeConj === s.set_key ? 'active' : ''}" data-collection="${escapeHtml(s.set_key)}">
              ${escapeHtml(s.title)}
            </button>
          `),
        ].join('');
      }
    }

    if (occRow) {
      occRow.classList.toggle('hidden', Boolean(activeConj));
    }

    if (activeConj) {
      const matchedSet = state.sets.find((s) => s.set_key === activeConj) || visibleSets.find((s) => s.set_key === activeConj);
      if (matchedSet && !matchedSet.visible_en_tienda) {
        titleEl.textContent = 'Catálogo General';
        bannerHost.innerHTML = `
          <div class="season-banner active-season">
            <div>
              <span class="season-pill">Temporada Finalizada</span>
              <div style="font-family:var(--font-serif);font-size:1.25rem;font-weight:700;">Esta colección temporal ya concluyó</div>
              <div style="font-size:0.84rem;opacity:0.85;">Explora nuestros arreglos disponibles todo el año.</div>
            </div>
            <button type="button" class="btn-season back" data-switch-collection="regular">Ver Catálogo General</button>
          </div>
        `;
      } else {
        const heading = matchedSet ? matchedSet.title : ('Colección: ' + activeConj.replace(/_/g, ' '));
        const sub = matchedSet && matchedSet.subtitle ? matchedSet.subtitle : 'Selección especial filtrada para esta campaña.';
        const eyebrow = matchedSet && matchedSet.eyebrow ? matchedSet.eyebrow : 'Campaña Especial';
        titleEl.textContent = heading;
        bannerHost.innerHTML = `
          <div class="season-banner active-season">
            <div>
              <span class="season-pill">${escapeHtml(eyebrow)}</span>
              <div style="font-family:var(--font-serif);font-size:1.35rem;font-weight:700;">${escapeHtml(heading)}</div>
              <div style="font-size:0.84rem;opacity:0.85;">${escapeHtml(sub)}</div>
            </div>
            <button type="button" class="btn-season back" data-switch-collection="regular">← Volver al Catálogo General</button>
          </div>
        `;
      }
    } else {
      titleEl.textContent = 'Catálogo de Arreglos';
      bannerHost.innerHTML = bannerSets.map((s) => `
        <div class="season-banner theme-${escapeHtml(s.theme || 'azul_purisima')}">
          <div>
            <span class="season-pill">${escapeHtml(s.eyebrow || 'Temporada Especial')}</span>
            <div style="font-family:var(--font-serif);font-size:1.35rem;font-weight:700;">${escapeHtml(s.title)}</div>
            <div style="font-size:0.84rem;opacity:0.9;">${escapeHtml(s.subtitle)}</div>
          </div>
          <button type="button" class="btn-season" data-switch-collection="${escapeHtml(s.set_key)}">${escapeHtml(s.cta_text || 'Ver colección →')}</button>
        </div>
      `).join('');
    }
  }

  function getFilteredCatalog() {
    let list = state.catalog.slice();
    const activeConj = state.conjuntoFilter.trim().toLowerCase();
    const matchedSet = state.sets.find((s) => s.set_key === activeConj);

    if (activeConj && (!matchedSet || matchedSet.visible_en_tienda)) {
      list = list.filter((item) => itemHasTag(item, activeConj));
    } else {
      const excludedKeys = getExcludedGeneralKeys();
      list = list.filter((item) => {
        if (isHiddenBySeason(item)) return false;
        return !excludedKeys.some((k) => itemHasTag(item, k));
      });
    }

    if (state.filter !== 'all' && !activeConj) {
      list = list.filter((item) => getOccasionTag(item).toLowerCase() === state.filter);
    }

    if (state.search.trim()) {
      const q = state.search.trim().toLowerCase();
      list = list.filter((item) =>
        (item.title + ' ' + item.description + ' ' + item.custom_label_0).toLowerCase().includes(q)
      );
    }

    if (state.sort === 'price_asc') {
      list.sort((a, b) => a.priceNumeric - b.priceNumeric);
    } else if (state.sort === 'price_desc') {
      list.sort((a, b) => b.priceNumeric - a.priceNumeric);
    }

    return list;
  }

  function renderCatalog() {
    renderSeasonUI();
    const grid = document.getElementById('catalogGrid');
    const countEl = document.getElementById('catalogCount');
    const items = getFilteredCatalog();

    countEl.textContent = items.length + (items.length === 1 ? ' arreglo' : ' arreglos');

    if (!items.length) {
      grid.innerHTML = '<div class="empty-state">No encontramos arreglos con ese filtro. Prueba otra búsqueda.</div>';
      return;
    }

    grid.innerHTML = items.map((item) => {
      const out = String(item.availability).toLowerCase() !== 'in stock';
      const occasion = occasionLabel(getOccasionTag(item));
      return `
        <article class="product-card" data-id="${escapeHtml(item.id)}">
          <div class="product-media" data-open-detail="${escapeHtml(item.id)}">
            <img src="${escapeHtml(item.image_link)}" alt="${escapeHtml(item.title)}" loading="lazy">
            <span class="badge-occasion">${escapeHtml(occasion)}</span>
            ${out ? '<div class="badge-out">Agotado</div>' : ''}
          </div>
          <div class="product-body">
            <h3 class="product-title" data-open-detail="${escapeHtml(item.id)}">${escapeHtml(item.title)}</h3>
            <p class="product-desc">${escapeHtml(item.description)}</p>
            <div class="product-footer">
              <span class="product-price">${formatMoney(item.priceNumeric)}</span>
              <button type="button" class="btn-add" data-add-id="${escapeHtml(item.id)}" ${out ? 'disabled' : ''}>
                ${out ? 'Agotado' : '+ Agregar'}
              </button>
            </div>
          </div>
        </article>
      `;
    }).join('');
  }

  /* ===========================
   *  DETALLE DE PRODUCTO (DPA)
   * =========================== */

  function openProductDetail(id) {
    const item = state.catalog.find((p) => p.id === id);
    if (!item) return;
    state.activeProduct = item;

    const out = String(item.availability).toLowerCase() !== 'in stock';
    document.getElementById('detailTitle').textContent = item.title;
    document.getElementById('detailImg').src = item.image_link;
    document.getElementById('detailImg').alt = item.title;
    document.getElementById('detailTag').textContent = occasionLabel(getOccasionTag(item));
    document.getElementById('detailStatus').textContent = out ? 'Agotado temporalmente' : 'Disponible para hoy';
    document.getElementById('detailStatus').style.color = out ? 'var(--danger)' : 'var(--success)';
    document.getElementById('detailPrice').textContent = formatMoney(item.priceNumeric);
    document.getElementById('detailDesc').textContent = item.description;

    const addBtn = document.getElementById('detailAddBtn');
    addBtn.disabled = out;
    addBtn.textContent = out ? 'Agotado' : 'Agregar al carrito · ' + formatMoney(item.priceNumeric);

    document.getElementById('productModal').classList.remove('hidden');

    trackPixel('ViewContent', {
      content_ids: [item.id],
      content_name: item.title,
      content_type: 'product',
      value: item.priceNumeric,
      currency: CFG.CURRENCY,
    });
  }

  function handleDeepLink() {
    const hash = window.location.hash || '';
    const m = hash.match(/producto=([^&]+)/i);
    if (m && m[1]) {
      const id = decodeURIComponent(m[1]);
      if (!state.activeProduct || state.activeProduct.id !== id) {
        openProductDetail(id);
      }
    }
  }

  /* ===========================
   *  CARRITO & CHECKOUT
   * =========================== */

  function addToCart(id) {
    const item = state.catalog.find((p) => p.id === id);
    if (!item || String(item.availability).toLowerCase() !== 'in stock') return;

    const existing = state.cart.find((c) => c.id === id);
    if (existing) {
      existing.qty += 1;
    } else {
      state.cart.push({ id: item.id, qty: 1 });
    }
    saveJson(CART_KEY, state.cart);
    updateCartUI();

    trackPixel('AddToCart', {
      content_ids: [item.id],
      content_name: item.title,
      content_type: 'product',
      value: item.priceNumeric,
      currency: CFG.CURRENCY,
    });
  }

  function changeQty(id, delta) {
    const idx = state.cart.findIndex((c) => c.id === id);
    if (idx === -1) return;
    state.cart[idx].qty += delta;
    if (state.cart[idx].qty <= 0) {
      state.cart.splice(idx, 1);
    }
    saveJson(CART_KEY, state.cart);
    updateCartUI();
    renderCartModal();
  }

  function clearCart() {
    state.cart = [];
    saveJson(CART_KEY, []);
    updateCartUI();
    renderCartModal();
  }

  function getResolvedCart() {
    return state.cart
      .map((entry) => {
        const p = state.catalog.find((item) => item.id === entry.id);
        if (!p) return null;
        return {
          ...p,
          qty: entry.qty,
          lineTotal: p.priceNumeric * entry.qty,
        };
      })
      .filter(Boolean);
  }

  function getCartTotals() {
    const items = getResolvedCart();
    const subtotal = items.reduce((sum, i) => sum + i.lineTotal, 0);
    const totalCount = items.reduce((sum, i) => sum + i.qty, 0);
    return { items, subtotal, total: subtotal, totalCount };
  }

  function updateCartUI() {
    const { totalCount, total } = getCartTotals();
    document.getElementById('headerCartCount').textContent = String(totalCount);

    const bar = document.getElementById('stickyCartBar');
    const waFab = document.getElementById('waFab');
    if (totalCount > 0) {
      bar.classList.remove('hidden');
      if (waFab) waFab.classList.add('raised');
      document.getElementById('stickyCartLabel').textContent =
        totalCount + (totalCount === 1 ? ' arreglo seleccionado' : ' arreglos seleccionados');
      document.getElementById('stickyCartTotal').textContent = formatMoney(total);
    } else {
      bar.classList.add('hidden');
      if (waFab) waFab.classList.remove('raised');
    }
  }

  function getSelectedPaymentMethod() {
    const checked = document.querySelector('input[name="payment_method"]:checked');
    return checked ? checked.value : 'transferencia';
  }

  function renderBankAccountsHtml() {
    return `
      <div style="font-weight:700;margin-bottom:4px;">Titular: ${escapeHtml(CFG.BANK_HOLDER)}</div>
      <div class="bank-list">
        ${CFG.BANK_ACCOUNTS.map((acc) => `
          <div class="bank-row">
            <div><strong>${escapeHtml(acc.bank)}:</strong> <span>${escapeHtml(acc.value)}</span></div>
            <button type="button" class="btn-copy-mini" data-copy="${escapeHtml(acc.value)}">Copiar</button>
          </div>
        `).join('')}
      </div>
    `;
  }

  function updatePaymentPreview() {
    const method = getSelectedPaymentMethod();
    const { items, subtotal, total } = getCartTotals();
    const infoEl = document.getElementById('paymentDynamicInfo');
    const summaryEl = document.getElementById('checkoutSummary');

    document.querySelectorAll('.payment-option').forEach((opt) => {
      const input = opt.querySelector('input');
      opt.classList.toggle('selected', Boolean(input && input.checked));
    });

    let advance = total;
    let balance = 0;

    if (method === 'transferencia') {
      infoEl.innerHTML = `
        <strong>Pago por Transferencia (100%): ${formatMoney(total)}</strong>
        <div style="font-size:0.8rem;color:var(--muted);margin-top:2px;">Realiza la transferencia y envía tu comprobante por WhatsApp al confirmar.</div>
        ${renderBankAccountsHtml()}
      `;
    } else if (method === 'efectivo_50') {
      advance = Math.round(total * 0.5 * 100) / 100;
      balance = Math.round((total - advance) * 100) / 100;
      infoEl.innerHTML = `
        <strong>Efectivo contra entrega (50% anticipo):</strong>
        <div style="margin:6px 0;">
          • Anticipo para confirmar pedido: <strong>${formatMoney(advance)}</strong><br>
          • Saldo en efectivo al entregar: <strong>${formatMoney(balance)}</strong>
        </div>
        <div style="font-size:0.8rem;color:var(--muted);">Puedes depositar el anticipo del 50% en cualquiera de estas cuentas:</div>
        ${renderBankAccountsHtml()}
      `;
    } else {
      const directPoket = (items.length === 1 && items[0].poket_link) ? items[0].poket_link : state.poketBaseUrl;
      infoEl.innerHTML = directPoket
        ? `<strong>Pago con tarjeta Poket (${formatMoney(total)}):</strong><br>Al confirmar tu pedido te mostraremos el enlace directo de pago Poket y la confirmación por WhatsApp.`
        : `<strong>Solicitar enlace de pago Poket (${formatMoney(total)}):</strong><br>Aceptamos Visa, Mastercard, AMEX y Discover. Al confirmar, se abrirá tu pedido por WhatsApp para generarte y enviarte tu enlace de pago único.`;
    }

    summaryEl.innerHTML = `
      <div class="summary-line"><span>Subtotal arreglos</span><span>${formatMoney(subtotal)}</span></div>
      <div class="summary-line"><span>Envío (Managua)</span><span>Por coordinar en WhatsApp</span></div>
      <div class="summary-line total"><span>Total del arreglo</span><span>${formatMoney(total)}</span></div>
      ${method === 'efectivo_50' ? `
        <div class="summary-line" style="color:var(--forest);font-weight:700;"><span>Anticipo 50% requerido</span><span>${formatMoney(advance)}</span></div>
        <div class="summary-line" style="color:var(--muted);"><span>Saldo contra entrega</span><span>${formatMoney(balance)}</span></div>
      ` : ''}
    `;
  }

  function renderCartModal() {
    const listEl = document.getElementById('cartItemsList');
    const toolbarEl = document.getElementById('cartToolbar');
    const formEl = document.getElementById('checkoutForm');
    const confView = document.getElementById('confirmationView');
    const checkoutView = document.getElementById('checkoutView');

    checkoutView.classList.remove('hidden');
    confView.classList.add('hidden');
    document.getElementById('cartModalTitle').textContent = 'Tu Pedido';

    const { items } = getCartTotals();
    if (!items.length) {
      if (toolbarEl) toolbarEl.classList.add('hidden');
      listEl.innerHTML = '<div class="empty-state">Tu carrito está vacío. Elige un arreglo para comenzar.</div>';
      formEl.classList.add('hidden');
      return;
    }

    if (toolbarEl) toolbarEl.classList.remove('hidden');
    formEl.classList.remove('hidden');
    listEl.innerHTML = items.map((item) => `
      <div class="cart-item">
        <img src="${escapeHtml(item.image_link)}" alt="${escapeHtml(item.title)}">
        <div>
          <div style="font-weight:700;font-size:0.94rem;">${escapeHtml(item.title)}</div>
          <div style="font-size:0.8rem;color:var(--muted);">${formatMoney(item.priceNumeric)} c/u</div>
          <div style="font-weight:800;font-size:0.88rem;color:var(--forest);">${formatMoney(item.lineTotal)}</div>
        </div>
        <div class="qty-controls">
          <button type="button" class="qty-btn" data-qty-id="${escapeHtml(item.id)}" data-delta="-1">−</button>
          <span style="min-width:18px;text-align:center;font-weight:700;">${item.qty}</span>
          <button type="button" class="qty-btn" data-qty-id="${escapeHtml(item.id)}" data-delta="1">+</button>
        </div>
      </div>
    `).join('');

    updatePaymentPreview();
  }

  function openCartModal() {
    renderCartModal();
    document.getElementById('cartModal').classList.remove('hidden');

    const { items, totalCount, total } = getCartTotals();
    if (items.length) {
      trackPixel('InitiateCheckout', {
        content_ids: items.map((i) => i.id),
        num_items: totalCount,
        value: total,
        currency: CFG.CURRENCY,
      });
    }
  }

  function buildWhatsAppOrderUrl(order, verifiedItems) {
    const methodLabels = {
      transferencia: 'Transferencia bancaria (100%)',
      efectivo_50: 'Efectivo contra entrega (50% anticipo)',
      poket: 'Tarjeta (Solicitar enlace de pago Poket)',
    };
    const lines = [
      'Hola Alegorías, acabo de registrar mi pedido:',
      '',
      `*Pedido:* ${order.order_id}`,
      `*De:* ${order.customer_name} (${order.phone})`,
      `*Para:* ${order.recipient_name || order.customer_name} (${order.recipient_phone || order.phone})`,
      `*Zona (Managua):* ${order.zone}`,
      `*Dirección:* ${order.address}`,
      '',
      '*Arreglos:*',
      ...verifiedItems.map((i) => `• ${i.qty}x ${i.title} (${formatMoney(i.line_total)})`),
      '',
      `*Total arreglos:* ${formatMoney(order.total)}`,
      `*Envío:* Por coordinar según zona`,
      `*Método de pago:* ${methodLabels[order.payment_method] || order.payment_method}`,
    ];

    if (order.payment_method === 'efectivo_50') {
      lines.push(`*Anticipo 50%:* ${formatMoney(order.advance_required)}`);
      lines.push(`*Saldo al recibir:* ${formatMoney(order.remaining_balance)}`);
    } else if (order.payment_method === 'poket') {
      lines.push(`*Solicitud:* Por favor enviarme el enlace de pago Poket por ${formatMoney(order.total)} (+ envío si aplica).`);
    } else {
      lines.push(`*Transferencia:* Adjunto mi comprobante de pago.`);
    }

    if (order.notes) {
      lines.push('', `*Dedicatoria / Nota:* ${order.notes}`);
    }

    return 'https://wa.me/' + CFG.WHATSAPP_NUMBER + '?text=' + encodeURIComponent(lines.join('\n'));
  }

  async function handleCheckoutSubmit(e) {
    e.preventDefault();
    const errEl = document.getElementById('checkoutError');
    errEl.classList.add('hidden');

    const { items } = getCartTotals();
    if (!items.length) return;

    const customerName = document.getElementById('customerName').value.trim();
    const phone = document.getElementById('customerPhone').value.trim();
    const recipientName = document.getElementById('recipientName').value.trim();
    const recipientPhone = document.getElementById('recipientPhone').value.trim();
    const zone = document.getElementById('customerZone').value.trim();
    const address = document.getElementById('customerAddress').value.trim();
    const notes = document.getElementById('orderNotes').value.trim();
    const paymentMethod = getSelectedPaymentMethod();
    const acceptTerms = Boolean(document.getElementById('acceptTermsChk') && document.getElementById('acceptTermsChk').checked);

    if (!customerName || !phone || !recipientName || !recipientPhone || !zone || !address) {
      errEl.textContent = 'Por favor completa tus datos, los del destinatario (Para y teléfono), zona y dirección.';
      errEl.classList.remove('hidden');
      return;
    }

    if (!acceptTerms) {
      errEl.textContent = 'Debes aceptar los Términos y Condiciones (anticipos no reembolsables) y la Política de Privacidad para continuar.';
      errEl.classList.remove('hidden');
      return;
    }

    const submitBtn = document.getElementById('submitOrderBtn');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Registrando pedido...';

    const clientEventId = 'evt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);

    try {
      const resp = await fetch(CFG.APPS_SCRIPT_URL, {
        method: 'POST',
        body: JSON.stringify({
          action: 'createOrder',
          customer_name: customerName,
          phone,
          recipient_name: recipientName,
          recipient_phone: recipientPhone,
          zone,
          address,
          notes,
          payment_method: paymentMethod,
          items: items.map((i) => ({ id: i.id, qty: i.qty })),
          utm: getAttribution(),
          meta_context: {
            fbp: getCookieValue('_fbp'),
            fbc: getCookieValue('_fbc'),
            user_agent: navigator.userAgent || '',
          },
          event_id: clientEventId,
        }),
      });

      const data = await resp.json();
      if (!data.ok || !data.order) {
        throw new Error(data.error || 'Error al guardar el pedido.');
      }

      const order = data.order;
      const verifiedItems = data.verified_items || [];

      // Disparamos Lead (pedido solicitado sin confirmar pago aún); Purchase (Comprar) se envía solo vía Meta CAPI al confirmarse en el CRM.
      trackPixel('Lead', {
        content_ids: verifiedItems.map((i) => i.id),
        content_type: 'product',
        num_items: verifiedItems.reduce((s, i) => s + i.qty, 0),
        value: Number(order.total),
        currency: CFG.CURRENCY,
      }, 'lead_' + order.event_id);

      state.cart = [];
      saveJson(CART_KEY, []);
      updateCartUI();

      renderOrderConfirmation(order, verifiedItems);
    } catch (err) {
      errEl.textContent = err.message || 'No pudimos registrar el pedido. Intenta nuevamente.';
      errEl.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Confirmar pedido';
    }
  }

  function renderOrderConfirmation(order, verifiedItems) {
    document.getElementById('cartModalTitle').textContent = '¡Pedido Registrado!';
    document.getElementById('checkoutView').classList.add('hidden');
    const conf = document.getElementById('confirmationView');
    conf.classList.remove('hidden');

    const waUrl = buildWhatsAppOrderUrl(order, verifiedItems);
    const directPoket = (verifiedItems.length === 1 && verifiedItems[0].poket_link)
      ? verifiedItems[0].poket_link
      : state.poketBaseUrl;

    conf.innerHTML = `
      <div class="info-box mint">
        <div style="font-size:0.82rem;">Número de pedido</div>
        <div style="font-size:1.3rem;font-weight:800;">${escapeHtml(order.order_id)}</div>
        <div style="margin-top:4px;">Estado inicial: <strong>${escapeHtml(order.status)}</strong></div>
      </div>

      <div class="summary-lines">
        <div class="summary-line"><span>Resumen</span><span>${escapeHtml(order.items_summary)}</span></div>
        <div class="summary-line"><span>Para</span><span>${escapeHtml(order.recipient_name || order.customer_name)} (${escapeHtml(order.recipient_phone || order.phone)})</span></div>
        <div class="summary-line"><span>Zona</span><span>${escapeHtml(order.zone)}</span></div>
        <div class="summary-line total"><span>Total arreglos</span><span>${formatMoney(order.total)}</span></div>
        ${order.payment_method === 'efectivo_50' ? `
          <div class="summary-line" style="color:var(--forest);font-weight:700;"><span>Anticipo 50%</span><span>${formatMoney(order.advance_required)}</span></div>
          <div class="summary-line"><span>Saldo contra entrega</span><span>${formatMoney(order.remaining_balance)}</span></div>
        ` : ''}
      </div>

      ${order.payment_method !== 'poket' ? `
        <div class="info-box">
          <strong>Cuentas para depósito / transferencia:</strong>
          ${renderBankAccountsHtml()}
        </div>
      ` : ''}

      ${order.payment_method === 'poket' && directPoket ? `
        <a href="${escapeHtml(directPoket)}" target="_blank" rel="noopener" class="btn-primary-full" style="margin-bottom:10px;">
          Pagar con Poket ahora
        </a>
      ` : ''}

      <a href="${escapeHtml(waUrl)}" target="_blank" rel="noopener" class="btn-primary-full btn-whatsapp wa-track-link">
        <svg class="wa-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.52 3.48A11.86 11.86 0 0 0 12.06 0C5.5 0 .16 5.34.16 11.9c0 2.1.55 4.14 1.6 5.95L0 24l6.33-1.66a11.85 11.85 0 0 0 5.73 1.46h.01c6.56 0 11.9-5.34 11.9-11.9 0-3.18-1.24-6.17-3.45-8.42Zm-8.46 18.3h-.01a9.87 9.87 0 0 1-5.03-1.38l-.36-.21-3.76.99 1-3.66-.24-.38a9.88 9.88 0 0 1-1.51-5.24c0-5.46 4.44-9.9 9.91-9.9 2.65 0 5.14 1.03 7.01 2.9a9.84 9.84 0 0 1 2.9 7c0 5.46-4.44 9.88-9.91 9.88Zm5.43-7.41c-.3-.15-1.76-.87-2.04-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.08-.79.37-.27.3-1.04 1.02-1.04 2.48s1.07 2.88 1.22 3.08c.15.2 2.1 3.2 5.08 4.49.71.31 1.26.49 1.69.63.71.23 1.36.2 1.87.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.41-.07-.13-.27-.2-.57-.35Z"/></svg>
        <span>Enviar pedido por WhatsApp</span>
      </a>
      <p style="text-align:center;font-size:0.78rem;color:var(--muted);margin-top:10px;">
        <strong>Último paso:</strong> toca el botón verde para enviarnos tu pedido${order.payment_method === 'poket' ? ' y recibir tu enlace de pago' : ' y tu comprobante si ya transferiste'}. Atención: ${escapeHtml(CFG.BUSINESS_HOURS)}
      </p>
    `;
  }

  function openLegalModal(type) {
    const titleEl = document.getElementById('legalModalTitle');
    const bodyEl = document.getElementById('legalModalBody');
    if (type === 'privacy') {
      titleEl.textContent = 'Política de Privacidad';
      bodyEl.innerHTML = `
        <p><strong>1. Datos recopilados:</strong> Recopilamos únicamente nombre y teléfono del comprador, datos del destinatario, zona y dirección en Managua, dedicatoria y método de pago para coordinar y entregar tu arreglo. No almacenamos tarjetas ni contraseñas bancarias.</p>
        <p><strong>2. Medición y cookies:</strong> Usamos <code>localStorage</code> y <strong>Meta Pixel / API de Conversiones</strong> para medir pedidos y atribución publicitaria; los datos de contacto para medición se protegen mediante cifrado hash SHA-256.</p>
        <p><strong>3. Derechos:</strong> No vendemos tus datos a terceros. Puedes solicitar actualización o eliminación escribiéndonos por WhatsApp o en Camino de Oriente, Edificio E módulo 3B.</p>
      `;
    } else {
      titleEl.textContent = 'Términos y Condiciones';
      bodyEl.innerHTML = `
        <p><strong>1. No reembolso de anticipos ni pagos:</strong> Al tratarse de flores frescas y productos perecederos elaborados bajo pedido, <strong>todo anticipo (incluyendo el 50% en efectivo contra entrega) y todo pago por transferencia, KASH o Poket NO es reembolsable</strong> una vez confirmado el pedido.</p>
        <p><strong>2. Sustituciones naturales:</strong> Alegorías podrá sustituir flores o follajes por opciones equivalentes de igual o superior calidad manteniendo la paleta y estética del arreglo, sin lugar a devolución.</p>
        <p><strong>3. Entregas y exoneración:</strong> El cliente es responsable de la exactitud de la dirección y disponibilidad de quien recibe (espera máx. 15 min; un segundo envío conlleva costo de flete adicional). Alegorías queda exonerada de responsabilidad por caso fortuito, fuerza mayor, clima, tráfico, datos erróneos o manipulación posterior tras la entrega.</p>
        <p><a href="terminos.html" target="_blank" rel="noopener" style="color:var(--forest);font-weight:700;">Leer documento legal completo →</a></p>
      `;
    }
    document.getElementById('legalModal').classList.remove('hidden');
  }

  /* ===========================
   *  EVENTOS UI & ARRANQUE
   * =========================== */

  function bindEvents() {
    document.getElementById('searchInput').addEventListener('input', (e) => {
      state.search = e.target.value;
      renderCatalog();
    });

    document.getElementById('sortSelect').addEventListener('change', (e) => {
      state.sort = e.target.value;
      renderCatalog();
    });

    document.getElementById('occasionFilters').addEventListener('click', (e) => {
      const btn = e.target.closest('.filter-chip');
      if (!btn) return;
      document.querySelectorAll('.filter-chip').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.filter = btn.dataset.filter;
      renderCatalog();
    });

    document.getElementById('catalogGrid').addEventListener('click', (e) => {
      const addBtn = e.target.closest('[data-add-id]');
      if (addBtn) {
        addToCart(addBtn.dataset.addId);
        return;
      }
      const detailTarget = e.target.closest('[data-open-detail]');
      if (detailTarget) {
        openProductDetail(detailTarget.dataset.openDetail);
      }
    });

    document.getElementById('detailAddBtn').addEventListener('click', () => {
      if (!state.activeProduct) return;
      addToCart(state.activeProduct.id);
      document.getElementById('productModal').classList.add('hidden');
      openCartModal();
    });

    document.getElementById('openCartBtn').addEventListener('click', openCartModal);
    document.getElementById('stickyCartBtn').addEventListener('click', openCartModal);
    document.getElementById('clearCartBtn').addEventListener('click', clearCart);

    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById(btn.dataset.close).classList.add('hidden');
      });
    });

    document.querySelectorAll('.overlay').forEach((overlay) => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) overlay.classList.add('hidden');
      });
    });

    document.getElementById('cartItemsList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-qty-id]');
      if (!btn) return;
      changeQty(btn.dataset.qtyId, Number(btn.dataset.delta));
    });

    document.getElementById('paymentMethodsGroup').addEventListener('change', updatePaymentPreview);

    document.addEventListener('click', (e) => {
      const copyBtn = e.target.closest('[data-copy]');
      if (!copyBtn) return;
      const val = copyBtn.dataset.copy;
      if (navigator.clipboard) {
        navigator.clipboard.writeText(val).then(() => {
          const orig = copyBtn.textContent;
          copyBtn.textContent = '¡Copiado!';
          setTimeout(() => { copyBtn.textContent = orig; }, 1400);
        });
      }
    });

    document.getElementById('checkoutForm').addEventListener('submit', handleCheckoutSubmit);
    window.addEventListener('hashchange', handleDeepLink);

    const sameChk = document.getElementById('sameAsBuyerChk');
    if (sameChk) {
      sameChk.addEventListener('change', () => {
        if (sameChk.checked) {
          document.getElementById('recipientName').value = document.getElementById('customerName').value.trim();
          document.getElementById('recipientPhone').value = document.getElementById('customerPhone').value.trim();
        }
      });
    }

    document.addEventListener('click', (e) => {
      const legalBtn = e.target.closest('[data-open-legal]');
      if (legalBtn) {
        openLegalModal(legalBtn.dataset.openLegal);
        return;
      }
      const switchBtn = e.target.closest('[data-switch-collection], .collection-tab');
      if (switchBtn) {
        const col = switchBtn.dataset.switchCollection || switchBtn.dataset.collection || 'regular';
        state.conjuntoFilter = col === 'regular' ? '' : col;
        state.filter = 'all';
        renderCatalog();
        return;
      }
      const waLink = e.target.closest('a.wa-track-link, a[href*="wa.me/"]');
      if (waLink) {
        trackPixel('Contact', { content_name: 'WhatsApp', content_category: 'wa.me' });
      }
    });
  }

  function populateZonesDatalist() {
    const dl = document.getElementById('managuaZonesList');
    dl.innerHTML = CFG.SUGGESTED_ZONES.map((z) => `<option value="${escapeHtml(z)}"></option>`).join('');
  }

  document.addEventListener('DOMContentLoaded', () => {
    captureAttribution();
    if (CFG.META_PIXEL_ID) initMetaPixel(CFG.META_PIXEL_ID);
    populateZonesDatalist();
    bindEvents();
    updateCartUI();
    loadCatalog();
  });
})();
