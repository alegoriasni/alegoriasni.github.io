/**
 * Alegorías E-commerce + CRM + Meta DPA Backend (Google Apps Script)
 *
 * Script Properties requeridas (Project Settings -> Script Properties):
 *   - SHEET_ID                (default: 1TzIVzIEmmIAewzAEo6s2kqRM7x2d8QTiGSJG5TQONn0)
 *   - DRIVE_IMAGES_FOLDER_ID  (default: 1Mj_FOtVqiZcY-7kEFf3uPrqFsx2CnEY-)
 *   - ADMIN_PIN               (obligatorio, configurar manualmente en Script Properties)
 *   - TOKEN_SECRET            (autogenerado en initSetup() si no existe)
 *   - META_PIXEL_ID           (opcional, ID público del Pixel de Meta)
 *   - META_ACCESS_TOKEN       (opcional, NUNCA expuesto al cliente; solo usado server-side CAPI)
 *   - POKET_BASE_URL          (opcional, link base de pago Poket)
 */

const DEFAULTS = {
  SHEET_ID: '1TzIVzIEmmIAewzAEo6s2kqRM7x2d8QTiGSJG5TQONn0',
  DRIVE_IMAGES_FOLDER_ID: '1Mj_FOtVqiZcY-7kEFf3uPrqFsx2CnEY-',
  DRIVE_ROOT_FOLDER_ID: '1mUIPS0o0FU91o2ndJAmRx6RtkVeqb7Nl',
  WHATSAPP_NUMBER: '50577202929',
  BUSINESS_HOURS: 'Lunes a Domingo de 8:00 AM a 5:00 PM',
  STORE_URL: 'https://alegoriasni.github.io/',
  CURRENCY: 'NIO',
  SESSION_TTL_MS: 8 * 60 * 60 * 1000,
  MAX_LOGIN_ATTEMPTS: 5,
  LOGIN_LOCK_SECONDS: 900,
};

const TABS = {
  CATALOGO: 'Catalogo',
  PEDIDOS: 'Pedidos',
  EVENTOS: 'Eventos_Ads',
  CONJUNTOS: 'Conjuntos',
};

const CONFIRMED_STATUSES = [
  'Confirmado (Pagado / 50%)',
  'En preparación',
  'En ruta',
  'Entregado',
];

/**
 * Inicializa Script Properties no sensibles si faltan.
 * Nota: ADMIN_PIN y META_ACCESS_TOKEN deben configurarse manualmente
 * en Project Settings -> Script Properties para no exponer secretos en el código.
 */
function initSetup() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SHEET_ID')) {
    props.setProperty('SHEET_ID', DEFAULTS.SHEET_ID);
  }
  if (!props.getProperty('DRIVE_IMAGES_FOLDER_ID')) {
    props.setProperty('DRIVE_IMAGES_FOLDER_ID', DEFAULTS.DRIVE_IMAGES_FOLDER_ID);
  }
  if (!props.getProperty('TOKEN_SECRET')) {
    props.setProperty('TOKEN_SECRET', Utilities.getUuid() + '-' + Utilities.getUuid());
  }
  return {
    ok: true,
    hasAdminPin: Boolean(props.getProperty('ADMIN_PIN')),
    hasTokenSecret: Boolean(props.getProperty('TOKEN_SECRET')),
    hasMetaToken: Boolean(props.getProperty('META_ACCESS_TOKEN')),
    hasPixelId: Boolean(props.getProperty('META_PIXEL_ID')),
  };
}

function getProp_(key, fallback) {
  const val = PropertiesService.getScriptProperties().getProperty(key);
  return val !== null && val !== '' ? val : fallback;
}

function getSpreadsheet_() {
  const sheetId = getProp_('SHEET_ID', DEFAULTS.SHEET_ID);
  return SpreadsheetApp.openById(sheetId);
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function csvResponse_(csvText, filename) {
  return ContentService
    .createTextOutput(csvText)
    .setMimeType(ContentService.MimeType.CSV);
}

function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    const action = (params.action || params.feed || 'health').toLowerCase();

    if (action === 'health') {
      return jsonResponse_({
        ok: true,
        service: 'Alegorias API',
        version: '1.0.0',
        time: new Date().toISOString(),
      });
    }

    if (action === 'catalog') {
      const catalog = readSheetObjects_(TABS.CATALOGO).map(enrichCatalogItem_);
      const sets = readConjuntos_();
      return jsonResponse_({
        ok: true,
        items: catalog,
        sets: sets,
        config: {
          whatsappNumber: DEFAULTS.WHATSAPP_NUMBER,
          businessHours: DEFAULTS.BUSINESS_HOURS,
          currency: DEFAULTS.CURRENCY,
          pixelId: getProp_('META_PIXEL_ID', ''),
          poketBaseUrl: getProp_('POKET_BASE_URL', ''),
        },
      });
    }

    if (action === 'dpa_feed' || action === 'dpa') {
      const excludeDrafts = params.exclude_drafts === '1';
      const setFilter = String(params.set || params.conjunto || '').trim().toLowerCase();
      const rows = readSheetObjects_(TABS.CATALOGO).filter(function (row) {
        if (!row.id || !row.title || !row.price || !row.image_link) return false;
        const label = String(row.custom_label_0 || '').toLowerCase();
        if (excludeDrafts && label.indexOf('borrador_prueba') !== -1) {
          return false;
        }
        if (setFilter) {
          const tokens = label.split('|').map(function (s) { return s.trim(); });
          if (tokens.indexOf(setFilter) === -1) return false;
        }
        return true;
      });
      const headers = [
        'id',
        'title',
        'description',
        'availability',
        'condition',
        'price',
        'link',
        'image_link',
        'brand',
        'custom_label_0',
      ];
      const csv = toCsv_(headers, rows);
      return csvResponse_(csv, 'alegorias-dpa-feed.csv');
    }

    return jsonResponse_({ ok: false, error: 'Acción GET no soportada' });
  } catch (err) {
    return jsonResponse_({ ok: false, error: err.message || String(err) });
  }
}

function doPost(e) {
  try {
    const raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    const body = JSON.parse(raw);
    const action = body.action || '';

    if (action === 'createOrder') {
      return jsonResponse_(handleCreateOrder_(body));
    }

    if (action === 'adminLogin') {
      return jsonResponse_(handleAdminLogin_(body));
    }

    // Todas las demás acciones requieren token de administrador válido
    const auth = verifySessionToken_(body.token);
    if (!auth.valid) {
      return jsonResponse_({ ok: false, unauthorized: true, error: auth.reason || 'Sesión inválida o expirada' });
    }

    switch (action) {
      case 'getAdminDashboard':
        return jsonResponse_(handleGetAdminDashboard_());
      case 'saveProduct':
        return jsonResponse_(handleSaveProduct_(body.product || {}));
      case 'toggleAvailability':
        return jsonResponse_(handleToggleAvailability_(body.id));
      case 'bulkUpdateSet':
        return jsonResponse_(handleBulkUpdateSet_(body));
      case 'bulkSetAvailability':
        return jsonResponse_(handleBulkSetAvailability_(body));
      case 'saveConjunto':
        return jsonResponse_(handleSaveConjunto_(body.conjunto || {}));
      case 'uploadImage':
        return jsonResponse_(handleUploadImage_(body));
      case 'analyzeImageWithGemini':
        return jsonResponse_(handleAnalyzeImageWithGemini_(body));
      case 'listGeminiModels':
        return jsonResponse_(handleListGeminiModels_());
      case 'updateOrderStatus':
        return jsonResponse_(handleUpdateOrderStatus_(body));
      case 'updateOrder':
        return jsonResponse_(handleUpdateOrder_(body));
      case 'createManualOrder':
        return jsonResponse_(handleCreateManualOrder_(body));
      case 'exportConversionsCsv':
        return jsonResponse_(handleExportConversionsCsv_());
      case 'testMetaCapi':
        return jsonResponse_(handleTestMetaCapi_(body));
      default:
        return jsonResponse_({ ok: false, error: 'Acción POST no soportada' });
    }
  } catch (err) {
    return jsonResponse_({ ok: false, error: err.message || String(err) });
  }
}

/* ===========================
 *  AUTENTICACIÓN Y SEGURIDAD
 * =========================== */

function handleAdminLogin_(body) {
  const expectedPin = getProp_('ADMIN_PIN', '');
  if (!expectedPin) {
    return { ok: false, error: 'ADMIN_PIN no configurado en Script Properties.' };
  }

  const cache = CacheService.getScriptCache();
  const attemptsKey = 'login_failures';
  const failures = Number(cache.get(attemptsKey) || '0');
  if (failures >= DEFAULTS.MAX_LOGIN_ATTEMPTS) {
    return {
      ok: false,
      locked: true,
      error: 'Demasiados intentos fallidos. Intenta nuevamente en 15 minutos.',
    };
  }

  const provided = String(body.pin || '').trim();
  if (!constantTimeEquals_(provided, expectedPin)) {
    cache.put(attemptsKey, String(failures + 1), DEFAULTS.LOGIN_LOCK_SECONDS);
    return { ok: false, error: 'PIN incorrecto.' };
  }

  cache.remove(attemptsKey);
  const exp = Date.now() + DEFAULTS.SESSION_TTL_MS;
  const token = signToken_({ role: 'admin', exp: exp });
  return { ok: true, token: token, expiresAt: exp };
}

function constantTimeEquals_(a, b) {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function getSecret_() {
  let secret = getProp_('TOKEN_SECRET', '');
  if (!secret) {
    secret = Utilities.getUuid() + '-' + Utilities.getUuid();
    PropertiesService.getScriptProperties().setProperty('TOKEN_SECRET', secret);
  }
  return secret;
}

function signToken_(payloadObj) {
  const payloadB64 = Utilities.base64EncodeWebSafe(JSON.stringify(payloadObj));
  const sigBytes = Utilities.computeHmacSha256Signature(payloadB64, getSecret_());
  const sigB64 = Utilities.base64EncodeWebSafe(sigBytes);
  return payloadB64 + '.' + sigB64;
}

function verifySessionToken_(token) {
  if (!token || typeof token !== 'string' || token.indexOf('.') === -1) {
    return { valid: false, reason: 'Token ausente' };
  }
  const parts = token.split('.');
  if (parts.length !== 2) return { valid: false, reason: 'Formato inválido' };
  const payloadB64 = parts[0];
  const providedSig = parts[1];
  const expectedSig = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(payloadB64, getSecret_())
  );
  if (!constantTimeEquals_(providedSig, expectedSig)) {
    return { valid: false, reason: 'Firma inválida' };
  }
  const payloadJson = Utilities.newBlob(Utilities.base64DecodeWebSafe(payloadB64)).getDataAsString();
  const payload = JSON.parse(payloadJson);
  if (!payload.exp || Date.now() > Number(payload.exp)) {
    return { valid: false, reason: 'Sesión expirada' };
  }
  return { valid: true, payload: payload };
}

/* ===========================
 *  PEDIDOS (PÚBLICO -> CRM)
 * =========================== */

function handleCreateOrder_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const customerName = String(body.customer_name || '').trim();
    const phone = String(body.phone || '').trim();
    const recipientName = String(body.recipient_name || customerName).trim();
    const recipientPhone = String(body.recipient_phone || phone).trim();
    const address = String(body.address || '').trim();
    const zone = String(body.zone || 'Managua (por coordinar)').trim();
    const paymentMethod = String(body.payment_method || '').trim();
    const notes = String(body.notes || '').trim();
    const itemsReq = Array.isArray(body.items) ? body.items : [];

    if (!customerName || !phone || !recipientName || !recipientPhone || !address || itemsReq.length === 0) {
      throw new Error('Completa tus datos, los del destinatario, dirección y al menos un arreglo.');
    }
    if (['transferencia', 'efectivo_50', 'poket'].indexOf(paymentMethod) === -1) {
      throw new Error('Método de pago inválido.');
    }

    const catalog = readSheetObjects_(TABS.CATALOGO).map(enrichCatalogItem_);
    const catalogMap = {};
    catalog.forEach(function (item) {
      catalogMap[item.id] = item;
    });

    const verifiedItems = [];
    let subtotal = 0;

    itemsReq.forEach(function (reqItem) {
      const sku = catalogMap[String(reqItem.id || '').trim()];
      if (!sku) {
        throw new Error('Producto no encontrado: ' + reqItem.id);
      }
      if (String(sku.availability || '').toLowerCase() !== 'in stock') {
        throw new Error('El arreglo "' + sku.title + '" no está disponible actualmente.');
      }
      const qty = Math.max(1, Math.min(50, Math.floor(Number(reqItem.qty) || 1)));
      const lineTotal = round2_(sku.priceNumeric * qty);
      subtotal = round2_(subtotal + lineTotal);
      verifiedItems.push({
        id: sku.id,
        title: sku.title,
        qty: qty,
        unit_price: sku.priceNumeric,
        line_total: lineTotal,
        poket_link: sku.poket_link || '',
      });
    });

    // En la fase demo el envío por zona de Managua se coordina por WhatsApp (tarifa base 0)
    const deliveryFee = 0;
    const total = round2_(subtotal + deliveryFee);

    let advanceRequired = total;
    let remainingBalance = 0;
    let status = 'Esperando comprobante';

    if (paymentMethod === 'efectivo_50') {
      advanceRequired = round2_(total * 0.5);
      remainingBalance = round2_(total - advanceRequired);
      status = 'Nuevo';
    } else if (paymentMethod === 'poket') {
      advanceRequired = total;
      remainingBalance = 0;
      status = 'Esperando comprobante';
    }

    const now = new Date();
    const dateIso = Utilities.formatDate(now, 'America/Managua', "yyyy-MM-dd'T'HH:mm:ssXXX");
    const orderId = 'ALG-' + Utilities.formatDate(now, 'America/Managua', 'yyyyMMdd') + '-' +
      String(Math.floor(1000 + Math.random() * 9000));
    const eventId = String(body.event_id || ('evt_' + orderId + '_' + Date.now()));
    const itemsSummary = verifiedItems.map(function (i) {
      return i.qty + 'x ' + i.title + ' (C$' + i.line_total + ')';
    }).join(', ');

    const utm = body.utm || {};
    const rowObj = {
      order_id: orderId,
      date: dateIso,
      customer_name: customerName,
      phone: phone,
      address: address,
      zone: zone,
      delivery_fee: deliveryFee,
      items_json: JSON.stringify(verifiedItems),
      items_summary: itemsSummary,
      subtotal: subtotal,
      total: total,
      payment_method: paymentMethod,
      advance_required: advanceRequired,
      remaining_balance: remainingBalance,
      status: status,
      utm_source: String(utm.utm_source || ''),
      utm_medium: String(utm.utm_medium || ''),
      utm_campaign: String(utm.utm_campaign || ''),
      utm_content: String(utm.utm_content || ''),
      utm_term: String(utm.utm_term || ''),
      fbclid: String(utm.fbclid || ''),
      event_id: eventId,
      notes: notes,
      recipient_name: recipientName,
      recipient_phone: recipientPhone,
      meta_context_json: JSON.stringify(body.meta_context || {}),
      discount: 0,
    };

    appendObjectRow_(TABS.PEDIDOS, rowObj);

    return {
      ok: true,
      order: rowObj,
      verified_items: verifiedItems,
    };
  } finally {
    lock.releaseLock();
  }
}

/* ===========================
 *  ADMIN + CRM + INSIGHTS
 * =========================== */

function handleGetAdminDashboard_() {
  const catalog = readSheetObjects_(TABS.CATALOGO).map(enrichCatalogItem_);
  const orders = readSheetObjects_(TABS.PEDIDOS).reverse();
  const events = readSheetObjects_(TABS.EVENTOS).reverse();

  let confirmedRevenue = 0;
  let pendingOrders = 0;
  const statusCounts = {};
  const utmMap = {};

  orders.forEach(function (o) {
    const st = o.status || 'Nuevo';
    statusCounts[st] = (statusCounts[st] || 0) + 1;
    if (st === 'Nuevo' || st === 'Esperando comprobante') pendingOrders++;

    if (CONFIRMED_STATUSES.indexOf(st) !== -1) {
      confirmedRevenue = round2_(confirmedRevenue + Number(o.total || 0));
      const src = o.utm_source || 'directo / organico';
      const camp = o.utm_campaign || '(sin campaña)';
      const key = src + ' | ' + camp;
      if (!utmMap[key]) {
        utmMap[key] = { source: src, campaign: camp, orders: 0, revenue: 0 };
      }
      utmMap[key].orders += 1;
      utmMap[key].revenue = round2_(utmMap[key].revenue + Number(o.total || 0));
    }
  });

  const topSkus = catalog
    .slice()
    .sort(function (a, b) {
      return (Number(b.revenue_total) || 0) - (Number(a.revenue_total) || 0);
    })
    .slice(0, 8);

  const utmAttribution = Object.keys(utmMap)
    .map(function (k) { return utmMap[k]; })
    .sort(function (a, b) { return b.revenue - a.revenue; });

  const setsMap = {};
  const knownOccasions = ['romance', 'cumpleanos', 'detalles', 'especiales'];
  catalog.forEach(function (item) {
    const tags = item.tags || [];
    tags.forEach(function (rawTag) {
      const tag = String(rawTag || '').trim().toLowerCase();
      if (!tag || knownOccasions.indexOf(tag) !== -1 || tag === 'activo') return;
      if (!setsMap[tag]) {
        setsMap[tag] = { name: tag, totalSkus: 0, inStockSkus: 0, revenue: 0 };
      }
      setsMap[tag].totalSkus += 1;
      if (String(item.availability).toLowerCase() === 'in stock') {
        setsMap[tag].inStockSkus += 1;
      }
      setsMap[tag].revenue = round2_(setsMap[tag].revenue + (Number(item.revenue_total) || 0));
    });
  });
  const productSets = Object.keys(setsMap).map(function (k) { return setsMap[k]; });

  return {
    ok: true,
    catalog: catalog,
    orders: orders,
    events: events,
    productSets: productSets,
    conjuntos: readConjuntos_(),
    insights: {
      confirmedRevenue: confirmedRevenue,
      confirmedEventsCount: events.length,
      totalOrders: orders.length,
      pendingOrders: pendingOrders,
      statusCounts: statusCounts,
      topSkus: topSkus,
      utmAttribution: utmAttribution,
    },
    configStatus: {
      hasPixelId: Boolean(getProp_('META_PIXEL_ID', '')),
      hasMetaToken: Boolean(getProp_('META_ACCESS_TOKEN', '')),
      hasPoketBaseUrl: Boolean(getProp_('POKET_BASE_URL', '')),
      hasGeminiKey: Boolean(getGeminiApiKey_()),
    },
  };
}

function handleSaveProduct_(p) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = getSpreadsheet_();
    const sheet = ss.getSheetByName(TABS.CATALOGO);
    const data = sheet.getDataRange().getValues();
    const headers = data[0];

    const id = String(p.id || '').trim() || generateNextSkuId_(data, headers);
    const numericPrice = parseNumericPrice_(p.price);
    if (!String(p.title || '').trim() || numericPrice <= 0) {
      throw new Error('Título y precio válido (> 0) son obligatorios.');
    }

    const rowIndex = findRowIndexByCol_(data, headers, 'id', id);
    let existingSales = 0;
    let existingRevenue = 0;
    if (rowIndex !== -1) {
      const salesIdx = headers.indexOf('sales_count');
      const revIdx = headers.indexOf('revenue_total');
      existingSales = salesIdx !== -1 ? Number(data[rowIndex][salesIdx] || 0) : 0;
      existingRevenue = revIdx !== -1 ? Number(data[rowIndex][revIdx] || 0) : 0;
    }

    const rowObj = {
      id: id,
      title: String(p.title).trim(),
      description: String(p.description || '').trim(),
      availability: p.availability === 'out of stock' ? 'out of stock' : 'in stock',
      condition: 'new',
      price: numericPrice.toFixed(2) + ' ' + DEFAULTS.CURRENCY,
      link: String(p.link || (DEFAULTS.STORE_URL + '#producto=' + encodeURIComponent(id))).trim(),
      image_link: String(p.image_link || '').trim(),
      brand: String(p.brand || 'Alegorías').trim(),
      custom_label_0: String(p.custom_label_0 || 'diciembre|activo').trim(),
      poket_link: String(p.poket_link || '').trim(),
      sales_count: existingSales,
      revenue_total: existingRevenue,
    };

    const rowValues = headers.map(function (h) {
      return rowObj.hasOwnProperty(h) ? rowObj[h] : '';
    });

    if (rowIndex !== -1) {
      sheet.getRange(rowIndex + 1, 1, 1, headers.length).setValues([rowValues]);
    } else {
      sheet.appendRow(rowValues);
    }

    return { ok: true, product: enrichCatalogItem_(rowObj) };
  } finally {
    lock.releaseLock();
  }
}

function handleToggleAvailability_(id) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = getSpreadsheet_();
    const sheet = ss.getSheetByName(TABS.CATALOGO);
    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    const rowIndex = findRowIndexByCol_(data, headers, 'id', String(id || '').trim());
    if (rowIndex === -1) throw new Error('Producto no encontrado.');

    const availCol = headers.indexOf('availability');
    const current = String(data[rowIndex][availCol] || 'in stock').toLowerCase();
    const next = current === 'in stock' ? 'out of stock' : 'in stock';
    sheet.getRange(rowIndex + 1, availCol + 1).setValue(next);
    return { ok: true, id: id, availability: next };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Asigna o remueve etiquetas de conjunto/estado en lote sobre varios SKUs.
 */
function handleBulkUpdateSet_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const addTag = String(body.addTag || '').trim().toLowerCase().replace(/\s+/g, '_');
    const removeTag = String(body.removeTag || '').trim().toLowerCase();
    const setActive = Boolean(body.setActive);
    if (!ids.length) throw new Error('Selecciona al menos un arreglo.');

    const ss = getSpreadsheet_();
    const sheet = ss.getSheetByName(TABS.CATALOGO);
    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    const labelCol = headers.indexOf('custom_label_0');
    if (labelCol === -1) throw new Error('Falta columna custom_label_0.');

    let updated = 0;
    ids.forEach(function (id) {
      const idx = findRowIndexByCol_(data, headers, 'id', id);
      if (idx === -1) return;
      let tags = String(data[idx][labelCol] || '')
        .split('|')
        .map(function (s) { return s.trim().toLowerCase(); })
        .filter(Boolean);

      if (removeTag) {
        tags = tags.filter(function (t) { return t !== removeTag; });
      }
      if (setActive) {
        tags = tags.filter(function (t) { return t !== 'borrador_prueba'; });
        if (tags.indexOf('activo') === -1) tags.push('activo');
      }
      if (addTag && tags.indexOf(addTag) === -1) {
        tags.unshift(addTag);
      }
      const nextLabel = tags.join('|');
      sheet.getRange(idx + 1, labelCol + 1).setValue(nextLabel);
      updated++;
    });

    return { ok: true, updated: updated };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Marca todos los productos de un conjunto como in stock o out of stock de golpe.
 */
function handleBulkSetAvailability_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const setKey = String(body.set_key || '').trim().toLowerCase();
    const targetAvail = body.availability === 'out of stock' ? 'out of stock' : 'in stock';
    if (!setKey) throw new Error('set_key requerido.');

    const ss = getSpreadsheet_();
    const sheet = ss.getSheetByName(TABS.CATALOGO);
    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    const labelCol = headers.indexOf('custom_label_0');
    const availCol = headers.indexOf('availability');
    if (labelCol === -1 || availCol === -1) throw new Error('Columnas requeridas faltantes.');

    let updated = 0;
    for (let i = 1; i < data.length; i++) {
      const tokens = String(data[i][labelCol] || '')
        .toLowerCase()
        .split('|')
        .map(function (s) { return s.trim(); });
      if (tokens.indexOf(setKey) !== -1) {
        sheet.getRange(i + 1, availCol + 1).setValue(targetAvail);
        updated++;
      }
    }
    return { ok: true, set_key: setKey, availability: targetAvail, updated: updated };
  } finally {
    lock.releaseLock();
  }
}

function ensureConjuntosSheet_() {
  const ss = getSpreadsheet_();
  let sheet = ss.getSheetByName(TABS.CONJUNTOS);
  if (!sheet) {
    sheet = ss.insertSheet(TABS.CONJUNTOS);
    const headers = [
      'set_key',
      'title',
      'subtitle',
      'eyebrow',
      'theme',
      'cta_text',
      'visible_en_tienda',
      'mostrar_banner',
      'mostrar_tab',
      'excluir_de_general',
      'updated_at',
    ];
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setBackground('#234C44').setFontColor('#FFFFFF').setFontWeight('bold');
    sheet.setFrozenRows(1);
    const now = new Date().toISOString();
    sheet.appendRow([
      'purisima',
      'Colección La Purísima',
      'Arreglos de 1 metro, ánforas, botones de rosa y cirios para tu altar.',
      'Temporada Especial',
      'azul_purisima',
      'Ver Especial Purísima →',
      true,
      true,
      true,
      true,
      now,
    ]);
    sheet.appendRow([
      'diciembre',
      'Catálogo Diciembre',
      'Ramos, cestas y detalles artesanales disponibles todo el mes.',
      'Catálogo del Mes',
      'bosque_alegorias',
      'Ver Diciembre →',
      true,
      false,
      false,
      false,
      now,
    ]);
  }
  return sheet;
}

function readConjuntos_() {
  ensureConjuntosSheet_();
  return readSheetObjects_(TABS.CONJUNTOS).map(function (r) {
    return {
      set_key: String(r.set_key || '').trim().toLowerCase(),
      title: String(r.title || ''),
      subtitle: String(r.subtitle || ''),
      eyebrow: String(r.eyebrow || ''),
      theme: String(r.theme || 'bosque_alegorias'),
      cta_text: String(r.cta_text || 'Ver colección →'),
      visible_en_tienda: r.visible_en_tienda === true || String(r.visible_en_tienda).toLowerCase() === 'true',
      mostrar_banner: r.mostrar_banner === true || String(r.mostrar_banner).toLowerCase() === 'true',
      mostrar_tab: r.mostrar_tab === true || String(r.mostrar_tab).toLowerCase() === 'true',
      excluir_de_general: r.excluir_de_general === true || String(r.excluir_de_general).toLowerCase() === 'true',
      updated_at: String(r.updated_at || ''),
    };
  }).filter(function (c) { return Boolean(c.set_key); });
}

function handleSaveConjunto_(c) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = ensureConjuntosSheet_();
    const setKey = String(c.set_key || '').trim().toLowerCase().replace(/\s+/g, '_');
    if (!setKey) throw new Error('La clave del conjunto (ej. san_valentin) es obligatoria.');

    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    const rowIndex = findRowIndexByCol_(data, headers, 'set_key', setKey);

    const obj = {
      set_key: setKey,
      title: String(c.title || setKey).trim(),
      subtitle: String(c.subtitle || '').trim(),
      eyebrow: String(c.eyebrow || 'Colección Especial').trim(),
      theme: String(c.theme || 'bosque_alegorias').trim(),
      cta_text: String(c.cta_text || 'Ver colección →').trim(),
      visible_en_tienda: Boolean(c.visible_en_tienda),
      mostrar_banner: Boolean(c.mostrar_banner),
      mostrar_tab: Boolean(c.mostrar_tab),
      excluir_de_general: Boolean(c.excluir_de_general),
      updated_at: new Date().toISOString(),
    };

    const rowValues = headers.map(function (h) {
      return obj.hasOwnProperty(h) ? obj[h] : '';
    });

    if (rowIndex !== -1) {
      sheet.getRange(rowIndex + 1, 1, 1, headers.length).setValues([rowValues]);
    } else {
      sheet.appendRow(rowValues);
    }

    return { ok: true, conjunto: obj };
  } finally {
    lock.releaseLock();
  }
}

function handleUploadImage_(body) {
  const base64Data = String(body.base64 || '');
  const filename = String(body.filename || ('alegorias-' + Date.now() + '.jpg'));
  const mimeType = String(body.mimeType || 'image/jpeg');
  if (!base64Data) throw new Error('Imagen vacía.');

  const cleanB64 = base64Data.indexOf('base64,') !== -1
    ? base64Data.split('base64,')[1]
    : base64Data;

  const bytes = Utilities.base64Decode(cleanB64);
  const blob = Utilities.newBlob(bytes, mimeType, filename);
  const folder = resolveTargetImageFolder_(body.subfolder || '');
  const file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

  const fileId = file.getId();
  return {
    ok: true,
    fileId: fileId,
    image_link: 'https://lh3.googleusercontent.com/d/' + fileId + '=w1000',
  };
}

function resolveTargetImageFolder_(subfolderName) {
  const clean = String(subfolderName || '').trim();
  if (!clean) {
    const folderId = getProp_('DRIVE_IMAGES_FOLDER_ID', DEFAULTS.DRIVE_IMAGES_FOLDER_ID);
    return DriveApp.getFolderById(folderId);
  }
  const rootId = getProp_('DRIVE_ROOT_FOLDER_ID', DEFAULTS.DRIVE_ROOT_FOLDER_ID);
  const root = DriveApp.getFolderById(rootId);
  const targetName = 'Catalogo-' + clean.charAt(0).toUpperCase() + clean.slice(1);
  const existing = root.getFoldersByName(targetName);
  const folder = existing.hasNext() ? existing.next() : root.createFolder(targetName);
  folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return folder;
}

/* ===========================
 *  GEMINI VISION (INGESTA IA)
 * =========================== */

function getGeminiApiKey_() {
  const candidates = ['GEMINI_API_KEY', 'GEMINI_KEY', 'GOOGLE_API_KEY', 'API_KEY'];
  for (let i = 0; i < candidates.length; i++) {
    const v = getProp_(candidates[i], '');
    if (v) return v;
  }
  return '';
}

function handleListGeminiModels_() {
  const apiKey = getGeminiApiKey_();
  if (!apiKey) throw new Error('GEMINI_API_KEY no encontrada en Script Properties.');
  const url = 'https://generativelanguage.googleapis.com/v1beta/models?key=' + encodeURIComponent(apiKey);
  const resp = UrlFetchApp.fetch(url, { method: 'get', muteHttpExceptions: true });
  const code = resp.getResponseCode();
  const txt = resp.getContentText();
  if (code < 200 || code >= 300) {
    throw new Error('ListModels (' + code + '): ' + txt.slice(0, 300));
  }
  const data = JSON.parse(txt);
  const models = (data.models || [])
    .filter(function (m) {
      return (m.supportedGenerationMethods || []).indexOf('generateContent') !== -1;
    })
    .map(function (m) { return String(m.name || '').replace(/^models\//, ''); });
  return { ok: true, models: models };
}

function getPreferredGeminiModels_(apiKey) {
  const preferred = ['gemini-2.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-2.5-flash', 'gemini-flash-latest'];
  const cache = CacheService.getScriptCache();
  const lastWinner = cache.get('gemini_winner_model_v1');
  try {
    const cached = cache.get('gemini_models_v1');
    let available = cached ? JSON.parse(cached) : null;
    if (!available) {
      const res = handleListGeminiModels_();
      available = res.models || [];
      if (available.length) cache.put('gemini_models_v1', JSON.stringify(available), 3600);
    }
    if (available && available.length) {
      const ordered = preferred.filter(function (m) { return available.indexOf(m) !== -1; });
      if (lastWinner && available.indexOf(lastWinner) !== -1) {
        return [lastWinner].concat(ordered.filter(function (m) { return m !== lastWinner; })).slice(0, 4);
      }
      return ordered.length ? ordered.slice(0, 4) : available.slice(0, 4);
    }
  } catch (err) {
    // Fallback to static list if ListModels fails
  }
  return lastWinner ? [lastWinner].concat(preferred.filter(function (m) { return m !== lastWinner; })) : preferred;
}

function handleAnalyzeImageWithGemini_(body) {
  const apiKey = getGeminiApiKey_();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY no encontrada en Script Properties.');
  }
  const base64Data = String(body.base64 || '');
  if (!base64Data) throw new Error('Imagen base64 requerida.');
  const cleanB64 = base64Data.indexOf('base64,') !== -1 ? base64Data.split('base64,')[1] : base64Data;
  const mimeType = String(body.mimeType || 'image/jpeg');
  const targetSet = String(body.targetSet || 'general').trim();

  const promptText = [
    'Eres el director de catálogo de la floristería artesanal "Alegorías Follajes & Flores" en Managua, Nicaragua.',
    'Analiza esta fotografía de un arreglo o artículo floral destinado al conjunto/campaña "' + targetSet + '".',
    'Reglas:',
    '1. Si la foto ya contiene texto impreso con nombre del arreglo, descripción o precio en córdobas (C$), extráelos con precisión sin inventar otros valores.',
    '2. Si la foto NO tiene texto o falta algún dato, crea un nombre comercial elegante en español, redacta una descripción breve y atractiva (1-2 frases, máximo 160 caracteres) mencionando flores/elementos visibles, y sugiere un precio realista en córdobas nicaragüenses (NIO, entero múltiplo de 50 o 100).',
    '3. Clasifica "occasion" usando SOLO uno de: romance, cumpleanos, detalles, especiales.',
    '4. Responde EXCLUSIVAMENTE en JSON válido con las llaves: title, description, priceNumeric, occasion, extractedFromText (boolean).',
  ].join('\n');

  const requestPayload = {
    contents: [{
      parts: [
        { text: promptText },
        { inline_data: { mime_type: mimeType, data: cleanB64 } },
      ],
    }],
    generationConfig: {
      temperature: 0.25,
      responseMimeType: 'application/json',
    },
  };

  const models = getPreferredGeminiModels_(apiKey);
  const errors = [];

  for (let i = 0; i < models.length; i++) {
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
      encodeURIComponent(models[i]) + ':generateContent?key=' + encodeURIComponent(apiKey);
    const resp = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(requestPayload),
      muteHttpExceptions: true,
    });
    const code = resp.getResponseCode();
    const rawText = resp.getContentText();

    if (code >= 200 && code < 300) {
      const json = JSON.parse(rawText);
      const modelText = json && json.candidates && json.candidates[0] &&
        json.candidates[0].content && json.candidates[0].content.parts &&
        json.candidates[0].content.parts[0] && json.candidates[0].content.parts[0].text;
      if (!modelText) {
        errors.push(models[i] + ': respuesta vacía');
        continue;
      }
      const cleaned = String(modelText).replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      const parsed = JSON.parse(cleaned);
      const occ = String(parsed.occasion || 'especiales').toLowerCase();
      const validOcc = ['romance', 'cumpleanos', 'detalles', 'especiales'].indexOf(occ) !== -1 ? occ : 'especiales';
      CacheService.getScriptCache().put('gemini_winner_model_v1', models[i], 3600);
      return {
        ok: true,
        model: models[i],
        suggestion: {
          title: String(parsed.title || 'Arreglo Floral').trim(),
          description: String(parsed.description || '').trim(),
          priceNumeric: Math.max(50, Math.round(Number(parsed.priceNumeric) || 1000)),
          occasion: validOcc,
          extractedFromText: Boolean(parsed.extractedFromText),
        },
      };
    }
    errors.push(models[i] + ' (' + code + '): ' + rawText.slice(0, 180));
  }

  throw new Error(errors.join(' || '));
}

function handleUpdateOrderStatus_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const orderId = String(body.order_id || '').trim();
    const nextStatus = String(body.status || '').trim();
    if (!orderId || !nextStatus) throw new Error('order_id y status requeridos.');

    const ss = getSpreadsheet_();
    const sheet = ss.getSheetByName(TABS.PEDIDOS);
    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    const rowIndex = findRowIndexByCol_(data, headers, 'order_id', orderId);
    if (rowIndex === -1) throw new Error('Pedido no encontrado.');

    const statusCol = headers.indexOf('status');
    sheet.getRange(rowIndex + 1, statusCol + 1).setValue(nextStatus);

    if (typeof body.notes === 'string') {
      const notesCol = headers.indexOf('notes');
      if (notesCol !== -1) {
        sheet.getRange(rowIndex + 1, notesCol + 1).setValue(body.notes);
      }
    }

    const updatedOrder = rowToObject_(headers, data[rowIndex]);
    updatedOrder.status = nextStatus;

    let conversionResult = { recorded: false };
    if (CONFIRMED_STATUSES.indexOf(nextStatus) !== -1) {
      conversionResult = recordConfirmedPurchaseOnce_(updatedOrder, Boolean(body.skip_capi));
    }

    return {
      ok: true,
      order_id: orderId,
      status: nextStatus,
      conversion: conversionResult,
    };
  } finally {
    lock.releaseLock();
  }
}

function handleCreateManualOrder_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const customerName = String(body.customer_name || '').trim();
    const phone = String(body.phone || '').trim();
    const recipientName = String(body.recipient_name || customerName).trim();
    const recipientPhone = String(body.recipient_phone || phone).trim();
    const address = String(body.address || '').trim();
    const zone = String(body.zone || 'Managua (por coordinar)').trim();
    const paymentMethod = String(body.payment_method || 'transferencia').trim();
    const initialStatus = String(body.status || 'Nuevo').trim();
    const channel = String(body.channel || 'whatsapp_directo').trim();
    const notes = String(body.notes || '').trim();
    const skipCapi = Boolean(body.skip_capi);
    const itemsReq = Array.isArray(body.items) ? body.items : [];

    if (!customerName || !phone || !address || itemsReq.length === 0) {
      throw new Error('Completa cliente, teléfono, dirección y al menos un arreglo.');
    }

    const catalog = readSheetObjects_(TABS.CATALOGO).map(enrichCatalogItem_);
    const catalogMap = {};
    catalog.forEach(function (item) { catalogMap[item.id] = item; });

    const verifiedItems = [];
    let subtotal = 0;

    itemsReq.forEach(function (reqItem) {
      const qty = Math.max(1, Math.min(50, Math.floor(Number(reqItem.qty) || 1)));
      if (reqItem.custom_title) {
        const customPrice = round2_(Math.max(1, Number(reqItem.unit_price) || 0));
        if (customPrice <= 0) throw new Error('Precio inválido en arreglo personalizado.');
        const lineTotal = round2_(customPrice * qty);
        subtotal = round2_(subtotal + lineTotal);
        verifiedItems.push({
          id: String(reqItem.id || 'CUSTOM'),
          title: String(reqItem.custom_title).trim(),
          qty: qty,
          unit_price: customPrice,
          line_total: lineTotal,
          poket_link: '',
        });
      } else {
        const sku = catalogMap[String(reqItem.id || '').trim()];
        if (!sku) throw new Error('Producto no encontrado: ' + reqItem.id);
        const lineTotal = round2_(sku.priceNumeric * qty);
        subtotal = round2_(subtotal + lineTotal);
        verifiedItems.push({
          id: sku.id,
          title: sku.title,
          qty: qty,
          unit_price: sku.priceNumeric,
          line_total: lineTotal,
          poket_link: sku.poket_link || '',
        });
      }
    });

    const deliveryFee = round2_(Math.max(0, Number(body.delivery_fee) || 0));
    const discount = round2_(Math.max(0, Number(body.discount) || 0));
    const total = round2_(Math.max(0, subtotal - discount + deliveryFee));
    let advanceRequired = total;
    let remainingBalance = 0;
    if (paymentMethod === 'efectivo_50') {
      advanceRequired = round2_(total * 0.5);
      remainingBalance = round2_(total - advanceRequired);
    }

    const now = new Date();
    const dateIso = Utilities.formatDate(now, 'America/Managua', "yyyy-MM-dd'T'HH:mm:ssXXX");
    const orderId = 'ALG-' + Utilities.formatDate(now, 'America/Managua', 'yyyyMMdd') + '-' +
      String(Math.floor(1000 + Math.random() * 9000));
    const eventId = 'evt_' + orderId + '_' + Date.now();
    const itemsSummary = buildItemsSummary_(verifiedItems, discount, deliveryFee);

    const rowObj = {
      order_id: orderId,
      date: dateIso,
      customer_name: customerName,
      phone: phone,
      address: address,
      zone: zone,
      delivery_fee: deliveryFee,
      items_json: JSON.stringify(verifiedItems),
      items_summary: itemsSummary,
      subtotal: subtotal,
      total: total,
      payment_method: paymentMethod,
      advance_required: advanceRequired,
      remaining_balance: remainingBalance,
      status: initialStatus,
      utm_source: channel,
      utm_medium: 'manual_crm',
      utm_campaign: String(body.campaign || ''),
      utm_content: '',
      utm_term: '',
      fbclid: '',
      event_id: eventId,
      notes: notes,
      recipient_name: recipientName,
      recipient_phone: recipientPhone,
      meta_context_json: '{}',
      discount: discount,
    };

    appendObjectRow_(TABS.PEDIDOS, rowObj);

    let conversionResult = { recorded: false };
    if (CONFIRMED_STATUSES.indexOf(initialStatus) !== -1) {
      conversionResult = recordConfirmedPurchaseOnce_(rowObj, skipCapi);
    }

    return { ok: true, order: rowObj, conversion: conversionResult };
  } finally {
    lock.releaseLock();
  }
}

function buildItemsSummary_(items, discount, deliveryFee) {
  const parts = items.map(function (i) {
    const prefix = i.is_extra ? 'Extra: ' : '';
    return prefix + i.qty + 'x ' + i.title + ' (C$' + i.line_total + ')';
  });
  let summary = parts.join(', ');
  if (discount > 0) summary += ' · Desc: -C$' + discount;
  if (deliveryFee > 0) summary += ' · Envío: C$' + deliveryFee;
  return summary;
}

/**
 * Edita un pedido existente (cambios de arreglo, extras, envío, descuento, datos y estado).
 */
function handleUpdateOrder_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const o = body.order || {};
    const orderId = String(o.order_id || '').trim();
    if (!orderId) throw new Error('order_id requerido.');

    const ss = getSpreadsheet_();
    const sheet = ss.getSheetByName(TABS.PEDIDOS);
    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    const rowIndex = findRowIndexByCol_(data, headers, 'order_id', orderId);
    if (rowIndex === -1) throw new Error('Pedido no encontrado.');

    const existing = rowToObject_(headers, data[rowIndex]);
    const catalog = readSheetObjects_(TABS.CATALOGO).map(enrichCatalogItem_);
    const catalogMap = {};
    catalog.forEach(function (item) { catalogMap[item.id] = item; });

    const itemsReq = Array.isArray(o.items) ? o.items : [];
    if (itemsReq.length === 0) throw new Error('El pedido debe tener al menos un ítem.');

    const resolvedItems = [];
    let subtotal = 0;
    itemsReq.forEach(function (reqItem) {
      const qty = Math.max(1, Math.min(50, Math.floor(Number(reqItem.qty) || 1)));
      if (reqItem.is_extra || reqItem.custom_title || String(reqItem.id) === 'EXTRA' || String(reqItem.id) === 'CUSTOM') {
        const title = String(reqItem.title || reqItem.custom_title || 'Extra').trim();
        const unitPrice = round2_(Math.max(0, Number(reqItem.unit_price) || 0));
        const lineTotal = round2_(unitPrice * qty);
        subtotal = round2_(subtotal + lineTotal);
        resolvedItems.push({
          id: String(reqItem.id || 'EXTRA'),
          title: title,
          qty: qty,
          unit_price: unitPrice,
          line_total: lineTotal,
          is_extra: Boolean(reqItem.is_extra || String(reqItem.id) === 'EXTRA'),
          poket_link: '',
        });
      } else {
        const sku = catalogMap[String(reqItem.id || '').trim()];
        const unitPrice = reqItem.unit_price !== undefined && Number(reqItem.unit_price) > 0
          ? round2_(Number(reqItem.unit_price))
          : (sku ? sku.priceNumeric : 0);
        const title = String(reqItem.title || (sku ? sku.title : reqItem.id)).trim();
        const lineTotal = round2_(unitPrice * qty);
        subtotal = round2_(subtotal + lineTotal);
        resolvedItems.push({
          id: String(reqItem.id),
          title: title,
          qty: qty,
          unit_price: unitPrice,
          line_total: lineTotal,
          poket_link: sku ? (sku.poket_link || '') : '',
        });
      }
    });

    const deliveryFee = round2_(Math.max(0, Number(o.delivery_fee) || 0));
    const discount = round2_(Math.max(0, Number(o.discount) || 0));
    const total = round2_(Math.max(0, subtotal - discount + deliveryFee));
    const paymentMethod = String(o.payment_method || existing.payment_method || 'transferencia').trim();
    let advanceRequired = total;
    let remainingBalance = 0;
    if (paymentMethod === 'efectivo_50') {
      advanceRequired = round2_(total * 0.5);
      remainingBalance = round2_(total - advanceRequired);
    }

    const nextStatus = String(o.status || existing.status || 'Nuevo').trim();
    const updatedObj = Object.assign({}, existing, {
      customer_name: String(o.customer_name || existing.customer_name).trim(),
      phone: String(o.phone || existing.phone).trim(),
      recipient_name: String(o.recipient_name || existing.recipient_name || o.customer_name).trim(),
      recipient_phone: String(o.recipient_phone || existing.recipient_phone || o.phone).trim(),
      zone: String(o.zone || existing.zone).trim(),
      address: String(o.address || existing.address).trim(),
      delivery_fee: deliveryFee,
      discount: discount,
      items_json: JSON.stringify(resolvedItems),
      items_summary: buildItemsSummary_(resolvedItems, discount, deliveryFee),
      subtotal: subtotal,
      total: total,
      payment_method: paymentMethod,
      advance_required: advanceRequired,
      remaining_balance: remainingBalance,
      status: nextStatus,
      notes: typeof o.notes === 'string' ? o.notes : (existing.notes || ''),
    });

    const rowValues = headers.map(function (h) {
      return updatedObj.hasOwnProperty(h) ? updatedObj[h] : '';
    });
    sheet.getRange(rowIndex + 1, 1, 1, headers.length).setValues([rowValues]);

    let conversionResult = { recorded: false };
    if (CONFIRMED_STATUSES.indexOf(nextStatus) !== -1) {
      conversionResult = recordConfirmedPurchaseOnce_(updatedObj, Boolean(body.skip_capi));
    }

    return { ok: true, order: updatedObj, conversion: conversionResult };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Registra la conversión Purchase en Eventos_Ads una sola vez por event_id
 * e incrementa sales_count y revenue_total en Catalogo de forma idempotente.
 */
function recordConfirmedPurchaseOnce_(order, skipCapi) {
  const eventId = String(order.event_id || '').trim();
  if (!eventId) return { recorded: false, reason: 'Sin event_id' };

  const existingEvents = readSheetObjects_(TABS.EVENTOS);
  const alreadyExists = existingEvents.some(function (ev) {
    return String(ev.event_id) === eventId;
  });
  if (alreadyExists) {
    return { recorded: false, deduplicated: true };
  }

  let items = [];
  try {
    items = JSON.parse(order.items_json || '[]');
  } catch (err) {
    items = [];
  }

  const contentIds = items.map(function (i) { return i.id; }).join(',');
  const numItems = items.reduce(function (acc, i) { return acc + (Number(i.qty) || 1); }, 0);
  const phoneHash = sha256Hex_(normalizePhone_(order.phone));
  const nameParts = normalizeNameParts_(order.customer_name);
  let metaCtx = {};
  try {
    metaCtx = JSON.parse(order.meta_context_json || '{}');
  } catch (err) {
    metaCtx = {};
  }
  const eventTime = Math.floor(Date.now() / 1000);
  let statusSync = 'ready_csv';

  // Si existe META_ACCESS_TOKEN + META_PIXEL_ID en Script Properties, enviar a Meta CAPI
  const pixelId = getProp_('META_PIXEL_ID', '');
  const accessToken = getProp_('META_ACCESS_TOKEN', '');
  if (skipCapi) {
    statusSync = 'local_practice';
  } else if (pixelId && accessToken) {
    statusSync = sendMetaCapiPurchase_(pixelId, accessToken, {
      eventId: eventId,
      orderId: order.order_id,
      eventTime: eventTime,
      value: Number(order.total || 0),
      currency: DEFAULTS.CURRENCY,
      contentIds: items.map(function (i) { return i.id; }),
      contents: items.map(function (i) {
        return { id: i.id, quantity: Number(i.qty) || 1, item_price: Number(i.unit_price) || 0 };
      }),
      numItems: numItems,
      phoneHash: phoneHash,
      fnHash: nameParts.fn ? sha256Hex_(nameParts.fn) : '',
      lnHash: nameParts.ln ? sha256Hex_(nameParts.ln) : '',
      cityHash: sha256Hex_('managua'),
      countryHash: sha256Hex_('ni'),
      fbp: String(metaCtx.fbp || ''),
      fbc: String(metaCtx.fbc || ''),
      userAgent: String(metaCtx.user_agent || ''),
      fbclid: order.fbclid || '',
      sourceUrl: DEFAULTS.STORE_URL,
      testEventCode: getProp_('META_TEST_EVENT_CODE', ''),
    });
  }

  appendObjectRow_(TABS.EVENTOS, {
    event_id: eventId,
    event_name: 'Purchase',
    event_time: eventTime,
    order_id: order.order_id,
    value: Number(order.total || 0),
    currency: DEFAULTS.CURRENCY,
    content_ids: contentIds,
    num_items: numItems,
    customer_phone_hash: phoneHash,
    utm_source: order.utm_source || '',
    utm_medium: order.utm_medium || '',
    utm_campaign: order.utm_campaign || '',
    utm_content: order.utm_content || '',
    utm_term: order.utm_term || '',
    fbclid: order.fbclid || '',
    status_sync: statusSync,
    created_at: new Date().toISOString(),
  });

  // Actualizar métricas de SKU en Catalogo (solo la primera vez que se confirma)
  incrementCatalogSales_(items);

  return { recorded: true, status_sync: statusSync };
}

function incrementCatalogSales_(items) {
  if (!items || !items.length) return;
  const ss = getSpreadsheet_();
  const sheet = ss.getSheetByName(TABS.CATALOGO);
  const data = sheet.getDataRange().getValues();
  const headers = data[0];
  const salesCol = headers.indexOf('sales_count');
  const revCol = headers.indexOf('revenue_total');
  if (salesCol === -1 || revCol === -1) return;

  items.forEach(function (item) {
    const idx = findRowIndexByCol_(data, headers, 'id', item.id);
    if (idx !== -1) {
      const nextSales = Number(data[idx][salesCol] || 0) + (Number(item.qty) || 1);
      const nextRev = round2_(Number(data[idx][revCol] || 0) + Number(item.line_total || 0));
      data[idx][salesCol] = nextSales;
      data[idx][revCol] = nextRev;
      sheet.getRange(idx + 1, salesCol + 1).setValue(nextSales);
      sheet.getRange(idx + 1, revCol + 1).setValue(nextRev);
    }
  });
}

function sendMetaCapiPurchase_(pixelId, accessToken, evt) {
  try {
    const url = 'https://graph.facebook.com/v21.0/' + encodeURIComponent(pixelId) + '/events';
    const userData = { ph: [evt.phoneHash] };
    if (evt.fnHash) userData.fn = [evt.fnHash];
    if (evt.lnHash) userData.ln = [evt.lnHash];
    if (evt.cityHash) userData.ct = [evt.cityHash];
    if (evt.countryHash) userData.country = [evt.countryHash];
    if (evt.fbp) userData.fbp = evt.fbp;
    if (evt.fbc) {
      userData.fbc = evt.fbc;
    } else if (evt.fbclid) {
      userData.fbc = 'fb.1.' + (evt.eventTime * 1000) + '.' + evt.fbclid;
    }
    if (evt.userAgent) userData.client_user_agent = evt.userAgent;
    const customData = {
      currency: evt.currency,
      value: evt.value,
      content_ids: evt.contentIds,
      content_type: 'product',
      num_items: evt.numItems,
    };
    if (evt.orderId) {
      customData.order_id = String(evt.orderId);
    }
    if (evt.contents && evt.contents.length) {
      customData.contents = evt.contents;
    }
    const payload = {
      data: [{
        event_name: evt.eventName || 'Purchase',
        event_time: evt.eventTime,
        event_id: evt.eventId,
        action_source: 'website',
        event_source_url: evt.sourceUrl || DEFAULTS.STORE_URL,
        user_data: userData,
        custom_data: customData,
      }],
    };
    if (evt.testEventCode) {
      payload.test_event_code = evt.testEventCode;
    }
    const resp = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + accessToken },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true,
    });
    const code = resp.getResponseCode();
    if (code >= 200 && code < 300) {
      return 'capi_sent';
    }
    return 'capi_error_' + code + ': ' + resp.getContentText().slice(0, 140);
  } catch (err) {
    return 'capi_error: ' + (err.message || String(err)).slice(0, 100);
  }
}

function handleTestMetaCapi_(body) {
  const pixelId = getProp_('META_PIXEL_ID', '');
  const accessToken = getProp_('META_ACCESS_TOKEN', '');
  if (!pixelId || !accessToken) {
    throw new Error('Falta configurar META_PIXEL_ID y/o META_ACCESS_TOKEN en Script Properties.');
  }
  const testCode = String(body.test_event_code || getProp_('META_TEST_EVENT_CODE', '')).trim();
  const res = sendMetaCapiPurchase_(pixelId, accessToken, {
    eventName: 'PageView',
    eventId: 'test_' + Date.now(),
    eventTime: Math.floor(Date.now() / 1000),
    value: 0,
    currency: DEFAULTS.CURRENCY,
    contentIds: ['ALG-DIC-01'],
    numItems: 1,
    phoneHash: sha256Hex_('50577202929'),
    fbclid: '',
    sourceUrl: DEFAULTS.STORE_URL,
    testEventCode: testCode,
  });
  return {
    ok: res === 'capi_sent',
    status_sync: res,
    pixelId: pixelId,
    usedTestEventCode: testCode || null,
  };
}

function handleExportConversionsCsv_() {
  const events = readSheetObjects_(TABS.EVENTOS);
  const headers = [
    'event_id',
    'event_name',
    'event_time',
    'order_id',
    'value',
    'currency',
    'content_ids',
    'num_items',
    'customer_phone_hash',
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_content',
    'utm_term',
    'fbclid',
    'status_sync',
  ];
  return {
    ok: true,
    count: events.length,
    csv: toCsv_(headers, events),
    filename: 'alegorias-conversiones-meta-' + Utilities.formatDate(new Date(), 'America/Managua', 'yyyyMMdd') + '.csv',
  };
}

/* ===========================
 *  UTILIDADES DE HOJAS Y CSV
 * =========================== */

function readSheetObjects_(tabName) {
  const sheet = getSpreadsheet_().getSheetByName(tabName);
  if (!sheet) return [];
  const data = sheet.getDataRange().getValues();
  if (data.length < 2) return [];
  const headers = data[0];
  const rows = [];
  for (let i = 1; i < data.length; i++) {
    if (data[i].every(function (c) { return c === '' || c === null; })) continue;
    rows.push(rowToObject_(headers, data[i]));
  }
  return rows;
}

function rowToObject_(headers, row) {
  const obj = {};
  for (let j = 0; j < headers.length; j++) {
    obj[headers[j]] = row[j];
  }
  return obj;
}

function appendObjectRow_(tabName, obj) {
  const sheet = getSpreadsheet_().getSheetByName(tabName);
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const row = headers.map(function (h) {
    return obj.hasOwnProperty(h) ? obj[h] : '';
  });
  sheet.appendRow(row);
}

function findRowIndexByCol_(data, headers, colName, value) {
  const idx = headers.indexOf(colName);
  if (idx === -1) return -1;
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idx]) === String(value)) return i;
  }
  return -1;
}

function enrichCatalogItem_(row) {
  const priceNumeric = parseNumericPrice_(row.price);
  const labels = String(row.custom_label_0 || '').split('|').map(function (s) { return s.trim(); }).filter(Boolean);
  return {
    id: String(row.id || ''),
    title: String(row.title || ''),
    description: String(row.description || ''),
    availability: String(row.availability || 'in stock'),
    condition: String(row.condition || 'new'),
    price: String(row.price || (priceNumeric.toFixed(2) + ' ' + DEFAULTS.CURRENCY)),
    priceNumeric: priceNumeric,
    currency: DEFAULTS.CURRENCY,
    link: String(row.link || ''),
    image_link: String(row.image_link || ''),
    brand: String(row.brand || 'Alegorías'),
    custom_label_0: String(row.custom_label_0 || ''),
    tags: labels,
    poket_link: String(row.poket_link || ''),
    sales_count: Number(row.sales_count || 0),
    revenue_total: Number(row.revenue_total || 0),
  };
}

function parseNumericPrice_(val) {
  if (typeof val === 'number') return round2_(val);
  const match = String(val || '').replace(/,/g, '').match(/[\d.]+/);
  return match ? round2_(parseFloat(match[0])) : 0;
}

function generateNextSkuId_(data, headers) {
  const idIdx = headers.indexOf('id');
  let maxNum = 0;
  for (let i = 1; i < data.length; i++) {
    const m = String(data[i][idIdx] || '').match(/(\d+)$/);
    if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
  }
  return 'ALG-' + String(maxNum + 1).padStart(3, '0');
}

function normalizePhone_(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 8) return '505' + digits;
  return digits;
}

function normalizeNameParts_(fullName) {
  const clean = String(fullName || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return {
    fn: clean.length > 0 ? clean[0] : '',
    ln: clean.length > 1 ? clean[clean.length - 1] : '',
  };
}

function sha256Hex_(input) {
  const raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, input, Utilities.Charset.UTF_8);
  return raw.map(function (b) {
    const v = b < 0 ? b + 256 : b;
    return v.toString(16).padStart(2, '0');
  }).join('');
}

function round2_(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function toCsv_(headers, rows) {
  const esc = function (v) {
    const s = v === null || v === undefined ? '' : String(v);
    if (s.indexOf('"') !== -1 || s.indexOf(',') !== -1 || s.indexOf('\n') !== -1 || s.indexOf('\r') !== -1) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  };
  const lines = [headers.map(esc).join(',')];
  rows.forEach(function (r) {
    lines.push(headers.map(function (h) { return esc(r[h]); }).join(','));
  });
  return lines.join('\r\n');
}
