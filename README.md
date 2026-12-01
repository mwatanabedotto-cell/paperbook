# Paperbook

Guía para quien usa la app: [`ayuda.html`](ayuda.html) · política de privacidad: [`privacidad.html`](privacidad.html) — publicada en <https://mwatanabedotto-cell.github.io/paperbook/ayuda.html>.

Visor de documentos para tablet y computadora: guarda PDF, páginas web e imágenes, escribe encima
como en un lienzo y sincroniza todo con tu Google Drive. Es una aplicación web instalable (PWA),
sin servidor propio y sin paso de compilación.

## Qué hace

- **Biblioteca**: PDF, imágenes, páginas web guardadas y lienzos en blanco. Búsqueda, filtros por tipo y carpetas.
- **Lectura en voz alta**: lee PDF, páginas web y notas desde donde estás mirando, resalta la frase,
  pasa de página sola y elige la voz según el idioma (español, portugués, inglés). Usa las voces del sistema.
- **Etiquetas**: varias por documento, con filtro en la biblioteca; se sincronizan con los demás dispositivos.
- **Edición en grupo**: compartir un documento, o crear un grupo de estudio de hasta 4 personas.
  Los trazos llegan al instante a las demás pantallas, se ve el trazo en curso y quién está en el
  documento. Se entra con un código de 6 cifras que alguien del grupo acepta.
- **Glosario**: con la herramienta «Seleccionar texto» se selecciona un término de un PDF o página web
  y se le añade una definición; aparece cada vez que se selecciona ese término en cualquier documento,
  y los términos definidos quedan subrayados. Viaja con la sincronización de tus dispositivos.
- **PDF escaneados**: reconocimiento de texto (OCR) en el propio dispositivo con Tesseract, en español,
  portugués o inglés. Las páginas reconocidas se pueden seleccionar, buscar, escuchar y definir.
- **Marcadores**: marcar páginas con nombre, saltar a ellas y ver el índice propio del PDF. Se guardan con
  las anotaciones, así que se sincronizan y, en documentos compartidos, los ve todo el grupo.
- **Búsqueda**: el buscador de la biblioteca encuentra palabras dentro de los PDF y páginas web (sin
  distinguir acentos ni mayúsculas) y abre el documento en la primera coincidencia. Dentro del visor,
  la lupa o Ctrl+F resalta y recorre los resultados. Los PDF escaneados (solo imagen) no tienen texto que buscar.
- **Lienzo sobre cualquier documento**: bolígrafo (sensible a la presión del lápiz), resaltador, borrador,
  línea, flecha, rectángulo, elipse y texto. Colores, grosor, deshacer/rehacer y zoom.
- **Lienzos en blanco**: papel liso, rayado, cuadriculado o de puntos; páginas ilimitadas.
- **Lápiz y dedo**: al detectar un lápiz, el lápiz dibuja y el dedo desplaza. Con el dedo dibujando,
  dos dedos mueven y hacen zoom. Se cambia en el menú «⋯» del visor.
- **Sin conexión**: los documentos se guardan en el dispositivo (IndexedDB) y la app funciona offline.
- **Google Drive**: documentos y anotaciones se guardan en la carpeta «Paperbook» de tu Drive. Las
  anotaciones hechas en dos dispositivos a la vez se fusionan trazo a trazo, sin perder ninguna.
- **Recuerda** la última página leída de cada documento.
- **Exporta** una página con sus anotaciones como imagen PNG.

## Publicarla (GitHub Pages)

Google solo permite iniciar sesión desde una dirección `https://`, así que la app debe estar publicada:

1. En GitHub: **Settings → Pages → Build and deployment → Deploy from a branch**.
2. Elige la rama que contiene estos archivos y la carpeta `/ (root)`. Guarda.
3. En un par de minutos estará en `https://mwatanabedotto-cell.github.io/paperbook/`.
   (En repositorios privados, Pages requiere un plan de pago de GitHub.)
4. En la tablet o computadora, abre esa dirección y pulsa **Instalar app** (arriba, junto a «Sincronizar»).
   En iPad/iPhone: Safari → Compartir → «Añadir a pantalla de inicio».

Instalada, se abre a pantalla completa con su propio icono, funciona sin conexión y, en computadora y
Android, aparece en «Abrir con» para los PDF y en «Compartir» desde el navegador.

Para probarla en local: `python3 -m http.server 8000` y abre `http://localhost:8000`.

## Instaladores (Android, Windows, Linux)

Página de descarga: [`descargar.html`](descargar.html) (publicada en
<https://mwatanabedotto-cell.github.io/paperbook/descargar.html> cuando Pages esté activo).

Cada cambio en el repositorio compila los instaladores y los publica en
<https://github.com/mwatanabedotto-cell/paperbook/releases/tag/descargas>:

| Sistema | Archivo | Notas |
| --- | --- | --- |
| Android | `Paperbook-Android.apk` | Al abrirlo, Android pedirá permitir «instalar apps desconocidas». |
| Windows | `Paperbook-Setup-Windows.exe` | Instalador. No está firmado: en el aviso de SmartScreen pulsa «Más información → Ejecutar de todas formas». También hay `Paperbook-Portable-Windows.exe`, que no se instala. |
| Linux | `Paperbook-linux-x86_64.AppImage` | `chmod +x` y doble clic. En Debian/Ubuntu también `Paperbook-linux-amd64.deb`. |

**Windows y Linux** llevan la app completa dentro: funcionan sin publicar nada y sin conexión.
Además guardan páginas web directamente, sin proxy.

**Android** es una «Trusted Web Activity»: abre la versión publicada en GitHub Pages a pantalla
completa usando Chrome, así que **primero hay que publicarla** (sección anterior). Tras la primera
apertura funciona sin conexión. Mientras el dominio no esté verificado, Chrome muestra una barra
fina con la dirección arriba; para quitarla, crea un repositorio público llamado
`mwatanabedotto-cell.github.io` con un archivo vacío `.nojekyll` y este `.well-known/assetlinks.json`:

```json
[{
  "relation": ["delegate_permission/common.handle_all_urls"],
  "target": {
    "namespace": "android_app",
    "package_name": "app.paperbook.twa",
    "sha256_cert_fingerprints": ["1E:55:C1:97:F1:9F:67:7A:66:30:97:F5:51:4D:66:E6:68:F3:4E:38:69:5D:5B:FA:6C:07:58:92:F8:48:18:8E"]
  }
}]
```

El APK se firma con la clave `android/app/paperbook.keystore`, incluida en el repositorio para que
las versiones nuevas se instalen encima de las anteriores. Vale para uso personal; para publicar en
una tienda, sustitúyela por una clave privada.

## Emparejar dispositivos con un código

La forma más sencilla de sincronizar, sin cuentas ni configuración:

1. En un dispositivo: **Sincronizar → Mostrar un código**.
2. En el otro: **Sincronizar → Tengo un código**, escribe las 6 cifras y pulsa **Conectar**.
3. De vuelta en el primero, pulsa **Aceptar**.

Desde entonces se sincronizan solos (documentos, anotaciones, cambios de nombre y borrados) cada vez
que los dos tienen Paperbook abierto a la vez. El emparejamiento se recuerda; se pueden añadir más
dispositivos con «Añadir otro dispositivo».

Cómo funciona y límites:

- Los datos viajan cifrados directamente de un dispositivo al otro (WebRTC). Un servidor público
  gratuito de PeerJS (`0.peerjs.com`) solo ayuda a que se encuentren; no recibe los documentos.
- **No hay copia en la nube**: si un dispositivo se pierde, queda lo que haya en los otros.
- Solo sincroniza con los dos abiertos a la vez. En algunas redes restrictivas (hospital,
  universidad) la conexión directa puede no establecerse.
- El código sirve una sola vez y solo mientras está en pantalla, y el primer dispositivo debe
  aceptar la conexión.

## Pasar todo con un archivo de copia

Botón **Sincronizar** → **Guardar copia**. Se genera un archivo `.paperbook` con tus documentos y
anotaciones; súbelo a tu Drive (o pásalo como quieras) y en el otro dispositivo pulsa
**Sincronizar → Cargar copia** y elígelo. Lo cargado se combina con lo que ya hay: no borra nada y
las anotaciones de ambos lados se conservan.

- **Copia completa**: incluye los PDF, imágenes y páginas. Úsala la primera vez.
- **Solo anotaciones y lienzos**: archivo pequeño para el día a día, cuando los documentos ya están en
  los dos dispositivos.

La sección siguiente explica la sincronización automática, que es más cómoda pero requiere crear una
credencial de Google una vez. Si pegas ese ID en `js/config.js`, en cada dispositivo bastará un toque.

## Sincronizar en la nube

En **Sincronizar** cada persona elige **Google Drive**, **Dropbox** u **OneDrive** e inicia sesión con su
propia cuenta. No hay servidor intermedio: cada dispositivo habla directamente con la nube de su dueño.
Cada documento son dos archivos en la carpeta de la app: el original (`.pdf`, `.html`, imagen) y
`Título [id].paperbook.json` con sus datos y anotaciones, que se fusionan trazo a trazo.

Para que un servicio aparezca disponible, **quien publica la app** debe registrarla una vez en ese
servicio y poner el identificador en [`js/config.js`](js/config.js). Ninguno de estos valores es secreto.
Mientras no estén, se pueden probar en **Sincronizar → Ajustes avanzados**. Dirección pública de la app
(la que se registra como origen o dirección de retorno): `https://mwatanabedotto-cell.github.io/paperbook/`.
Política de privacidad: `https://mwatanabedotto-cell.github.io/paperbook/privacidad.html`.

### Google Drive → `GOOGLE_CLIENT_ID`

1. En <https://console.cloud.google.com/> crea un proyecto «Paperbook».
2. **APIs y servicios → Biblioteca**: habilita **Google Drive API**.
3. **Google Auth Platform → Branding** (pantalla de consentimiento): nombre «Paperbook», correo de asistencia,
   página principal `https://mwatanabedotto-cell.github.io/paperbook/`, política de privacidad
   `https://mwatanabedotto-cell.github.io/paperbook/privacidad.html`, dominio autorizado `mwatanabedotto-cell.github.io`.
4. **Audiencia**: tipo **Externo**. **Acceso a los datos**: añade el permiso `.../auth/drive.file`.
5. **Clientes → Crear cliente → Aplicación web**. En **Orígenes autorizados de JavaScript** añade
   `https://mwatanabedotto-cell.github.io`. Copia el **ID de cliente** → `GOOGLE_CLIENT_ID`.
6. Para la app de escritorio: **Crear cliente → App de escritorio**. Copia ID y secreto →
   `GOOGLE_DESKTOP_CLIENT_ID` y `GOOGLE_DESKTOP_CLIENT_SECRET` (en apps de escritorio Google no considera
   secreto ese valor).
7. **Audiencia → Publicar app** para pasar de «Prueba» (máximo 100 usuarios que hay que añadir a mano)
   a «Producción». `drive.file` no es un permiso sensible, así que en principio no exige la revisión
   larga de Google; si la pide, sigue sus pasos.

En la versión web y en el APK, Google no da sesiones largas a apps sin servidor: tras una hora sin
reconectar, el botón muestra **Reconectar**. En la app de escritorio la sesión se renueva sola.

### Dropbox → `DROPBOX_APP_KEY`

1. En <https://www.dropbox.com/developers/apps> pulsa **Create app** → **Scoped access** → **App folder**.
   Nombre: «Paperbook» (si está ocupado, otro; será el nombre de la carpeta).
2. **Permissions**: marca `files.metadata.read`, `files.content.read` y `files.content.write` y pulsa **Submit**.
3. **Settings → OAuth 2**: en **Redirect URIs** añade `https://mwatanabedotto-cell.github.io/paperbook/`.
   **Allow public clients (Implicit Grant & PKCE)**: **Allow**.
4. Copia la **App key** → `DROPBOX_APP_KEY`.
5. En modo desarrollo la app admite hasta 500 usuarios; para más, **Apply for production** en la misma página.

### OneDrive → `ONEDRIVE_CLIENT_ID`

1. En <https://entra.microsoft.com> → **Aplicaciones → Registros de aplicaciones → Nuevo registro**.
   Nombre «Paperbook». Tipos de cuenta: **cuentas de cualquier directorio organizativo y cuentas
   personales de Microsoft**. URI de redirección: plataforma **Aplicación de página única (SPA)**,
   `https://mwatanabedotto-cell.github.io/paperbook/`. Si te pide un directorio (tenant), créalo; es gratuito.
2. **Permisos de API → Agregar → Microsoft Graph → Permisos delegados**: `Files.ReadWrite.AppFolder` y `offline_access`.
3. Copia el **Id. de aplicación (cliente)** → `ONEDRIVE_CLIENT_ID`.

Las cuentas de Microsoft renuevan la sesión de apps web durante un día; después, **Reconectar**.

## Guardar páginas web

«Añadir → Guardar página web» descarga la página, le quita los scripts e incrusta imágenes y estilos
para leerla sin conexión. Limitaciones:

- Los navegadores impiden descargar páginas de otros sitios, así que cuando la descarga directa falla
  se usa un proxy público (`api.allorigins.win` por defecto, configurable o desactivable en el diálogo
  de Drive/ajustes). Ese proxy ve la dirección de la página que guardas.
- Las páginas que requieren iniciar sesión o que se construyen con JavaScript no se capturan bien.
  Alternativa fiable: en el navegador, «Imprimir → Guardar como PDF», y sube el PDF.
- En Android, con la app instalada, puedes usar «Compartir → Paperbook» desde el navegador.

## Estructura

```
index.html, css/app.css     interfaz
js/app.js                   biblioteca, importación, navegación
js/viewer.js                visor y herramientas de dibujo
js/ink.js                   motor de tinta (dibujo y borrado de trazos)
js/store.js                 almacenamiento local y fusión de anotaciones
js/cloud.js                 sincronización en la nube (motor común)
js/clouds/                  conectores de Google Drive, Dropbox y OneDrive
js/oauth.js                 inicio de sesión con los servicios
js/web.js                   captura de páginas web
js/mesh.js                  conexión directa entre dispositivos (WebRTC) y sincronización
js/p2p.js                   emparejar tus propios dispositivos
js/spaces.js                documentos compartidos y grupos de estudio
js/backup.js                archivo de copia y fusión de documentos recibidos
js/search.js                índice de texto para la búsqueda
js/tts.js                   lectura en voz alta
js/glossary.js              glosario (definiciones), guardado y sincronizado como un documento oculto
js/defs.js                  selección de texto, ventanita de definición y marcas
sw.js                       funcionamiento sin conexión
vendor/pdfjs/               PDF.js 4.10 (Mozilla, licencia Apache 2.0)
vendor/tesseract/           Tesseract.js 5.1 y modelos spa/por/eng (licencia Apache 2.0)
js/ocr.js, js/ocrbar.js     reconocimiento de texto de PDF escaneados
js/bookmarks.js             marcadores e índice del PDF
desktop/                    app de escritorio (Electron) para Windows y Linux
android/                    proyecto del APK (Trusted Web Activity)
.github/workflows/build.yml compila y publica los instaladores
```
