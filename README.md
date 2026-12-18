# Mi Gestión Voypati

Panel privado para gestionar órdenes de mercado, comisiones por producto, taxis, expresos, servicios manuales, referidos e informes semanales.

## Funciones
- Inicio de sesión con las credenciales de Voypati.
- Sesión cifrada en cookie HttpOnly; las contraseñas no se guardan.
- Sincronización de órdenes y detalles de mercado.
- Cálculo de comisión por producto/variante multiplicada por cantidad. Si no se identifica una línea, queda pendiente y no se inventa un importe.
- Sincronización de transporte, más registros manuales de mudanza, carga y otros servicios.
- Informe de lunes a domingo, total y referencia del 5 %, exportación CSV e impresión a PDF.

## Almacenamiento de transportes manuales

Los transportes manuales se guardan en un **GitHub Gist privado**, dentro del archivo `manual-transport.json`. El Gist conserva los registros separados por usuario de Voypati. Los informes combinan esos registros manuales con los transportes sincronizados desde Voypati.

- El Gist contiene únicamente transportes introducidos manualmente.
- Los transportes sincronizados, mercado, referidos y productos no se escriben en el Gist.
- La aplicación consulta el Gist en cada petición autenticada para que los cambios hechos desde GitHub u otro ordenador se reflejen en la aplicación.
- En local, si no se configuran `GITHUB_GIST_ID` y `GITHUB_TOKEN`, se mantiene el almacenamiento local en `server/data/gestion.json`.

### Configuración del Gist

1. Crea un **Gist secreto** en https://gist.github.com/ con el nombre exacto `manual-transport.json`.
2. El contenido debe ser JSON válido. Ejemplo:

```json
{
  "version": 1,
  "accounts": {
    "tu_usuario_voypati": {
      "manualTransport": []
    }
  }
}
```

3. Copia el identificador del Gist desde su URL. Es el segmento final de la dirección.
4. Crea un Personal Access Token de GitHub con permiso para Gists (`gist`). No lo guardes en el repositorio ni lo compartas en el chat.
5. Configura estas variables como secretos tanto en el hosting como en el archivo `.env` local:
   - `GITHUB_GIST_ID`: identificador del Gist.
   - `GITHUB_TOKEN`: token personal con permiso `gist`.
6. Mantén el mismo Gist ID y token en los equipos que deban compartir los transportes manuales.

Al editar el JSON manualmente, conserva la estructura, las comillas y las comas del formato JSON. No edites el archivo mientras se está guardando un transporte desde la aplicación.

## Desarrollo local

Requisitos: Node.js 20+ y npm.

```bash
cp .env.example .env
npm install
npm run dev
```

Frontend: http://localhost:5173  
API: http://localhost:4000

## Despliegue

Configuración de Vercel:
- Root Directory: `./`
- Build Command: `npm run build`
- Output Directory: `client/dist`
- Install Command: `npm install`

Configura `APP_SESSION_SECRET`, `GITHUB_GIST_ID`, `GITHUB_TOKEN` y las variables `VOYPATI_...` indicadas en `.env.example`. Elimina del hosting las variables antiguas `BLOB_READ_WRITE_TOKEN`, `BLOB_DATA_PATH` y `BLOB_DATA_BOOTSTRAP_GZIP`: esta versión ya no utiliza Vercel Blob ni Supabase.

No subas `.env`, contraseñas, tokens ni datos operativos al repositorio. El endpoint de productos se consulta únicamente para calcular comisiones; no se muestra el catálogo.

## Consideraciones

La integración depende de la estructura y disponibilidad de los endpoints de Voypati y de los permisos de la cuenta. El Gist es un archivo JSON compartido, no una base de datos transaccional: evita editarlo simultáneamente desde varios sitios mientras la aplicación guarda cambios.
