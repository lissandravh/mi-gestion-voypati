# Despliegue de prueba en Northflank

Esta rama conserva la aplicación React + Express y la lógica de negocio. El contenedor compila React y Express sirve el frontend y la API desde el mismo origen.

## Configuración del servicio

- Repositorio: `lissandravh/mi-gestion-voypati`
- Rama: `hosting-northflank`
- Build: Dockerfile en la raíz del repositorio
- Puerto HTTP: `8080`
- Instancias: **1** mientras se use el archivo JSON local
- Health check: `/api/health`

## Volumen persistente obligatorio

Crear un volumen y montarlo exactamente en:

```
/app/server/data
```

El almacenamiento actual guarda el estado en `server/data/gestion.json`. Sin este volumen, los datos pueden perderse al reiniciar o reemplazar el contenedor. No escalar a varias instancias con este almacenamiento JSON local.

## Variables de entorno

Configurar como secretos o variables de runtime en Northflank:

- `APP_SESSION_SECRET`: cadena aleatoria de al menos 32 caracteres.
- `VOYPATI_CSRF_TOKEN`: token CSRF vigente de Voypati.
- `VOYPATI_MARKET_ORDERS_URL`: `https://voypati.com/api/proxy?target=orders_history&limit=400`
- `VOYPATI_PRODUCTS_URL`: `https://api.7casa.com/api/v3/products/?page=1&page_size=400`
- `VOYPATI_TRANSPORT_URL`: `https://voypati.com/api/proxy?target=transport_shipments_history&page_size=2000`
- `NODE_ENV`: `production`
- `PORT`: `8080`

No configurar `BLOB_READ_WRITE_TOKEN` en esta prueba: el almacenamiento se realizará en el volumen persistente de Northflank.

## Verificación inicial

1. Abrir la URL pública del servicio y comprobar que carga Mi Gestión Voypati.
2. Abrir `/api/health` y confirmar que responde `{"ok":true,...}`.
3. Iniciar sesión en Voypati.
4. Probar sincronización de Mercado y Taxi/Express, y crear/editar un registro manual.
5. Reiniciar el servicio y comprobar que los registros siguen presentes.

## Importante

Este despliegue es independiente de Vercel. No cambiar ni eliminar proyectos, variables, dominios o despliegues de Vercel. La rama no debe fusionarse a `main` hasta completar las pruebas y revisar los resultados.

El almacenamiento JSON existente no ofrece bloqueo entre múltiples instancias; mantener una sola instancia y realizar copias de seguridad del volumen.
