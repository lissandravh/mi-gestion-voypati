# Despliegue en Netlify

Esta rama adapta la aplicación React + Express a Netlify:
- Frontend compilado desde `client/` hacia `client/dist`.
- API Express servida mediante Netlify Functions.
- Persistencia mediante Netlify Blobs (store `mi-gestion-voypati-data`).
- La rama `main` y los proyectos Vercel no se modifican.

## Configuración del sitio
- Base directory: raíz del repositorio.
- Branch to deploy: `hosting-netlify`.
- Build command: `npm install && npm run build`.
- Publish directory: `client/dist`.
- Functions directory: `netlify/functions`.
- Node.js: 22.

## Variables de entorno
Configurar en Netlify, para Production y Deploy Previews según corresponda:
- `APP_SESSION_SECRET`: secreto aleatorio de al menos 32 caracteres.
- `VOYPATI_CSRF_TOKEN`: token CSRF vigente obtenido de una sesión autorizada de Voypati.
- `VOYPATI_MARKET_ORDERS_URL=https://voypati.com/api/proxy?target=orders_history&limit=400`
- `VOYPATI_PRODUCTS_URL=https://api.7casa.com/api/v3/products/?page=1&page_size=400`
- `VOYPATI_TRANSPORT_URL=https://voypati.com/api/proxy?target=transport_shipments_history&page_size=2000`

No necesitas `BLOB_STORE_ID`, `BLOB_WEBHOOK_PUBLIC_KEY` ni `BLOB_READ_WRITE_TOKEN`. Si `BLOB_DATA_BOOTSTRAP_GZIP` contiene una copia válida de los datos que quieres importar, puedes configurarla temporalmente para el primer arranque: se utiliza solo cuando el almacén Netlify todavía no existe. No la elimines hasta confirmar que los datos aparecen correctamente; después puedes quitarla.

## Persistencia y concurrencia
Netlify Blobs persiste el JSON entre despliegues. Las escrituras usan ETag condicional y las peticiones se serializan dentro de cada instancia para detectar conflictos entre instancias, en vez de sobrescribir silenciosamente datos concurrentes. Si una escritura devuelve conflicto, se debe reintentar la operación. Para un uso multiusuario/intensivo, migrar el estado a una base de datos transaccional.
