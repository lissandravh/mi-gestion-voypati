# Mi Gestión Voypati

Panel privado para gestionar órdenes de mercado, comisiones por producto, taxis, expresos, servicios manuales, referidos e informes semanales.

## Funciones
- Inicio de sesión con las credenciales de Voypati.
- Sesión cifrada en cookie HttpOnly; las contraseñas no se guardan.
- Sincronización de órdenes y detalles de mercado.
- Cálculo de comisión por producto/variante multiplicada por cantidad. Si no se identifica una línea, queda pendiente y no se inventa un importe.
- Sincronización de transporte, más registros manuales de mudanza, carga y otros servicios.
- Informe de lunes a domingo, total y referencia del 5 %, exportación CSV e impresión a PDF.

## Desarrollo local
Requisitos: Node.js 20+ y npm.

```bash
cp .env.example .env
npm install
npm run dev
```

Frontend: http://localhost:5173  
API: http://localhost:4000

En local, los datos se guardan en `server/data/gestion.json`. No se versiona.

## Despliegue en Vercel
Configuración:
- Root Directory: `./`
- Build Command: `npm run build`
- Output Directory: `client/dist`
- Install Command: `npm install`

Crea un almacén **Vercel Blob privado** y conéctalo al proyecto para que Vercel configure `BLOB_READ_WRITE_TOKEN`. Añade `APP_SESSION_SECRET` como secreto aleatorio (32 caracteres o más), y las tres URLs `VOYPATI_...` indicadas en `.env.example`. Configura `VOYPATI_CSRF_TOKEN` solo si Voypati lo exige; rota cualquier token compartido anteriormente.

No subas `.env`, contraseñas, tokens ni datos operativos al repositorio. El endpoint de productos se consulta únicamente para calcular comisiones; no se muestra el catálogo.

## Consideraciones
La integración depende de la estructura y disponibilidad de los endpoints de Voypati y de los permisos de la cuenta. En un futuro con múltiples usuarios o escrituras simultáneas desde distintas instancias, conviene migrar los datos a una base transaccional.
