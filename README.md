# Mi Gestión Voypati

Aplicación independiente para controlar las gestiones de mercado, referidos y transporte.

## Requisitos
- Node.js 20+
- npm

## Inicio local
```bash
Copia `.env.example` como `.env` en la carpeta raíz del proyecto (junto a `package.json`). En Windows PowerShell: `Copy-Item .env.example .env`.
npm install
npm run dev
```
Frontend: http://localhost:5173  
Backend: http://localhost:4000

Los registros manuales se guardan en `server/data/gestion.json`. La sesión de Voypati se mantiene en memoria del backend y se pierde al reiniciar el servidor; inicia sesión nuevamente.

## Integración Voypati
- Autenticación: `POST https://api.7casa.com/api/v1/auth/` (el backend envía `X-CSRFTOKEN` solo si configuras `VOYPATI_CSRF_TOKEN`).
- Productos y comisiones: `https://api.7casa.com/api/v3/products/?page=1&page_size=400`, consultado internamente para relacionar los artículos de cada orden con su comisión individual. No se muestra como catálogo en la interfaz.
- Transporte: endpoint compartido `transport_shipments_history`.
- Órdenes de mercado: `orders_history` con paginación por cursor; cada orden se amplía con `orders_detail&id=...` para leer `items`. El endpoint de productos `/api/v3/products/` se recorre internamente para buscar la comisión por nombre/ID y multiplicarla por la cantidad. El catálogo no se muestra en pantalla.
- El token nunca se guarda en el navegador ni se incluye en el bundle React.

## Funciones iniciales
- Dashboard con totales separados por área.
- Transporte Voypati y servicios manuales (mudanza, carga y otros).
- Registro manual de comisiones de referidos.
- Mercado: vista de órdenes sincronizadas cuando se configure la URL; registro manual de comisiones para cubrir casos no disponibles en API.
- Informes de transporte por semana lunes-domingo, exportación CSV e impresión/guardar como PDF.
- Persistencia local JSON para comenzar. Para producción se debe migrar a PostgreSQL, configurar HTTPS, cifrado de secretos, autenticación propia y despliegue backend seguro.

## Importante
El valor `commission` se toma de cada producto y se multiplica por la cantidad de unidades. No se aplica un porcentaje general. La sincronización informa cuántas órdenes leyó, páginas recorrió y detalles no pudo consultar. Los informes distinguen ingresos de mercado y transporte.


### Cálculo de comisiones de mercado

La URL `VOYPATI_PRODUCTS_URL` se consulta internamente durante la sincronización de órdenes. El catálogo no se muestra como una sección ni como una lista de productos. Sus valores `commission` se utilizan para relacionar los artículos incluidos en cada orden y calcular la comisión por línea (comisión del producto × cantidad), además del acumulado por orden. Si la respuesta de órdenes no incluye los artículos o no se puede relacionar un artículo con el catálogo, la comisión de esa orden queda marcada como pendiente; no se inventa ni se aplica un porcentaje general.