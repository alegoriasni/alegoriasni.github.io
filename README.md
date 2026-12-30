# Alegorías — E-commerce + CRM + Meta Ads DPA

Sistema de tienda online mobile-first, panel administrativo/CRM y feed dinámico para Meta Commerce Manager (DPA) de **Alegorías Follajes & Flores** (Managua, Nicaragua), con arquitectura de costo \$0 en infraestructura.

## Arquitectura
- **Frontend (`index.html`, `admin.html`):** HTML/CSS/JS estático alojado en GitHub Pages.
- **Backend (`apps-script/Code.gs`):** Google Apps Script conectado a Google Sheets y Google Drive.
- **Base de datos y Feed (Google Sheets):**
  - `Catalogo`: inventario + feed programable Meta DPA (`?action=dpa_feed` y `?action=dpa_feed&set=<conjunto>`).
  - `Conjuntos`: configuración dinámica de campañas, banners estacionales y visibilidad.
  - `Pedidos`: CRM de pedidos, desglose de anticipo 50%/100%, destinatario y atribución UTM/`fbclid`.
  - `Eventos_Ads`: bitácora deduplicada de conversiones `Purchase` por `event_id`.

## Seguridad
- `ADMIN_PIN`, `TOKEN_SECRET`, `GEMINI_API_KEY`, `META_PIXEL_ID` y `META_ACCESS_TOKEN` residen únicamente en **Apps Script Properties**, nunca en este repositorio.
