# Recursos UPNA

Aplicación gratuita y multiplataforma (**Windows, macOS, Linux y Android**) para estudiantes de la **Universidad Pública de Navarra (UPNA)**.

Reúne tu **horario de clases, asignaturas, apuntes, MiSitio, anuncios, tareas, correo interno, citas y correo universitario** en un solo lugar, disponible en **Castellano, Euskera e Inglés**, sin depender del navegador ni volver a iniciar sesión cada vez.

> *Proyecto independiente y no oficial, desarrollado por y para estudiantes, sin vinculación con la UPNA.*

---

## ¿Qué puedes hacer con Recursos UPNA?

* **Tu horario y aulas al instante (SIGMA):** consulta tus clases en **vista diaria** (saltando automáticamente los fines de semana de viernes a lunes) o **semanal**, con un **desplegable de calendario mensual** para moverte rápidamente a cualquier semana o día. Muestra de forma limpia únicamente la asignatura y el aula, funciona con caché offline y te permite **ocultar clases** pulsando sobre ellas (solo la de ese día o todas las de esa asignatura en ese día y franja horaria, con opción de restaurarlas cuando quieras). En **Android** es la pestaña inicial por defecto al abrir la app.
* **Tus apuntes siempre a mano:** accede a los archivos de todas tus asignaturas del curso actual y a tu espacio personal **MiSitio**. Puedes ver PDFs (con visor integrado que permite seleccionar texto y recordar la última página leída), imágenes, vídeos, audios o código sin salir de la app, abrir archivos de Word, Excel o PowerPoint directamente en tu equipo y descargar archivos sueltos o carpetas completas.
* **Organízalo a tu gusto:** reordena tus asignaturas arrastrándolas, oculta las que no necesites ver y elige en escritorio qué sección quieres abrir por defecto.
* **Anuncios, tareas, correo interno y citas:** consulta los avisos, entregas y mensajes internos de todas tus asignaturas en un único sitio, recibe **recordatorios automáticos cuando queden menos de 24 horas** para entregar una tarea y accede a las citas de tus asignaturas.
* **Correo universitario integrado:** lee, responde, organiza y envía correos de tu cuenta de la UPNA sin configurar nada; funciona automáticamente con el mismo usuario y contraseña de MiAulario.
* **Notificaciones a tu medida:** activa o desactiva por separado los avisos de nuevos anuncios, tareas, recordatorios, correo interno, correo universitario y descargas.
* **Súper ligera:** en ordenador consume apenas **6,5 MB de RAM** frente a los **938 MB** de un navegador tradicional (más de un 99 % menos de memoria).

![Comparativa de consumo de RAM: Firefox (938,0 MB) vs Recursos UPNA (6,5 MB)](assets/ram-comparison.png)

---

## Descarga e instalación

Descarga la última versión para tu dispositivo desde la página de [**Releases**](https://github.com/parroquio/recursos-upna/releases):

### Android
1. Descarga el archivo `.apk` (`Recursos-UPNA_<version>_android.apk`).
2. Ábrelo en tu móvil para instalarlo. La primera vez tendrás que permitir **«Instalar aplicaciones de orígenes desconocidos»**.
3. La propia app te avisará cuando haya actualizaciones disponibles.

### Windows
1. Descarga y ejecuta el instalador `.exe`.
2. *Aviso de Windows SmartScreen:* al ser una app de código abierto sin certificado comercial, la primera vez Windows puede mostrar una pantalla azul de advertencia. Pulsa **«Más información» → «Ejecutar de todas formas»**.

### macOS (Apple Silicon e Intel)
1. Descarga la imagen universal `.dmg`, ábrela y arrastra **Recursos UPNA** a la carpeta **Aplicaciones**.
2. *Primer inicio:* al no estar notarizada con certificado de Apple Developer, la primera vez deberás ir a **Ajustes del Sistema → Privacidad y seguridad** y pulsar **«Abrir igualmente»**.
3. Si macOS muestra el mensaje de que la app *«está dañada»* (habitual en Mac con chip M1/M2/M3/M4/M5/M6), abre **Terminal** y ejecuta:
   ```bash
   xattr -cr "/Applications/Recursos UPNA.app"
   ```

### Linux
* **Debian / Ubuntu / Linux Mint:** descarga e instala el paquete `.deb`.
* **Fedora / Red Hat / openSUSE:** descarga e instala el paquete `.rpm`.
* **Arch Linux / CachyOS / Kali Linux / cualquier otra distribución:** descarga el `.AppImage`, dale permisos de ejecución y ábrelo:
  ```bash
  chmod +x Recursos*.AppImage && ./Recursos*.AppImage
  ```

### Primer inicio
Al abrir la aplicación por primera vez, elige tu idioma (**Castellano, Euskera o Inglés**) e inicia sesión con tu **usuario y contraseña de MiAulario**. Tus asignaturas y tu correo universitario se configurarán automáticamente. Si más adelante cambias tu contraseña de la UPNA, la app lo detectará al abrirse y te pedirá la nueva.

---

<br>

---

# Documentación técnica

Esta sección describe en detalle la arquitectura, protocolos, esquema de base de datos, seguridad, stack y proceso de compilación del proyecto.

* [Arquitectura general](#arquitectura-general)
* [Estructura del proyecto](#estructura-del-proyecto)
* [Protocolos, APIs e integraciones](#protocolos-apis-e-integraciones)
* [Persistencia local y caché (SQLite)](#persistencia-local-y-caché-sqlite)
* [Seguridad y cifrado](#seguridad-y-cifrado)
* [Integración de sistema, segundo plano y actualizaciones](#integración-de-sistema-segundo-plano-y-actualizaciones)
* [Stack tecnológico](#stack-tecnológico)
* [Desarrollo, tests y compilación local](#desarrollo-tests-y-compilación-local)
* [CI/CD y Releases automáticas](#cicd-y-releases-automáticas)
* [Aviso legal y licencia](#aviso-legal-y-licencia)

---

## Arquitectura general

**Recursos UPNA** sigue una arquitectura de **núcleo compartido en Rust** (`core/`) consumido por dos clientes nativos distintos, eliminando la duplicación de lógica de red, cifrado y persistencia:

```text
┌───────────────────────────────────┐   ┌───────────────────────────────────┐
│   Escritorio (Win / macOS / Linux)│   │           Móvil (Android)         │
│   Frontend: HTML5/CSS3/JS vanilla │   │       Interfaz: Flutter (Dart)    │
│   Runtime: Tauri v2 (sin Node.js) │   │   Puente: dart:ffi -> C-ABI (.so) │
└─────────────────┬─────────────────┘   └─────────────────┬─────────────────┘
                  │  dependencia Cargo directa            │  mobile/rust (cdylib)
                  ▼                                       ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                   Motor compartido en Rust (core/)                        │
│ WebDAV · API Sakai · SIGMA (SAML2/PDS) · IMAP/SMTP · SQLite · AES-256-GCM │
└───────────────────────────────────────────────────────────────────────────┘
```

* **Sin Node.js ni bundlers en escritorio:** el frontend (`ui/`) es HTML5, CSS3 y JavaScript vanilla puro servido por Tauri v2 sobre el WebView nativo del sistema operativo.
* **Puente FFI en Android:** el crate `mobile/rust` compila `core/` como librería dinámica C-ABI (`librecursos_upna_mobile.so`) para `arm64-v8a` y `armeabi-v7a`, invocada desde Dart mediante `dart:ffi`.

---

## Estructura del proyecto

```text
├── .github/
│   └── workflows/
│       └── release.yml          # CI/CD multiplataforma (Windows, macOS, Linux y Android)
├── assets/                      # Recursos gráficos de documentación (comparativa de RAM)
├── core/                        # Motor Rust compartido (recursos-upna-core)
│   ├── Cargo.toml
│   ├── schema.sql               # Esquema SQLite completo (tablas e índices)
│   └── src/
│       ├── lib.rs               # Re-exportación de módulos públicos
│       ├── webdav.rs            # Cliente WebDAV (PROPFIND, GET, PUT, MKCOL, MOVE, DELETE)
│       ├── sites.rs             # Sincronización de asignaturas (course_asig) y Citas (pages.json)
│       ├── announcements.rs     # Cliente REST de Anuncios y gestión de sesión JSESSIONID/Sakai
│       ├── assignments.rs       # Cliente REST de Tareas, estado de entregas y entityURL
│       ├── internal_mail.rs     # Cliente de Correo interno de MiAulario (Sakai msgcntr)
│       ├── schedule.rs          # Cliente de Horarios SIGMA (SAML2 SSO -> Portal -> cosmos -> PDS)
│       ├── mail.rs              # Cliente IMAP (SSL) + SMTP (STARTTLS) y parseo MIME
│       ├── db.rs                # Capa de persistencia SQLite y caché offline
│       └── crypto.rs            # Cifrado AES-256-GCM (keyring en escritorio / clave en Android)
├── ui/                          # Frontend de escritorio (sin Node.js)
│   ├── assets/                  # Logotipos claro/oscuro
│   ├── vendor/pdfjs/            # Visor PDF integrado (PDF.js)
│   ├── index.html
│   ├── styles.css
│   ├── i18n.js                  # Traducciones ES / EU / EN
│   └── app.js                   # Lógica de interfaz e invocación de comandos Tauri
├── src-tauri/                   # Aplicación de escritorio (Tauri v2)
│   ├── Cargo.toml
│   └── src/
│       ├── main.rs              # Punto de entrada binario
│       ├── lib.rs               # Comandos Tauri, bandeja del sistema, notificaciones y estado
│       └── updater.rs           # Auto-actualizador contra GitHub Releases
└── mobile/                      # Aplicación Android (Flutter + Rust FFI)
    ├── pubspec.yaml
    ├── rust/
    │   └── src/lib.rs           # Bindings C-ABI (librecursos_upna_mobile.so)
    ├── lib/
    │   ├── main.dart
    │   ├── i18n/                # Traducciones ES / EU / EN
    │   ├── models/              # Modelos de datos Dart
    │   ├── screens/             # Horario (inicio), Asignaturas, MiSitio, Anuncios, Tareas, Correo interno, Correo, Ajustes
    │   ├── services/            # Puente FFI, notificaciones, Workmanager y actualizador APK
    │   └── state/               # Gestión de estado
    └── android/                 # Proyecto Gradle Android
```

---

## Protocolos, APIs e integraciones

### 1. API REST de Sakai (MiAulario)
* **Sesión y verificación de credenciales:** al iniciar la app se comprueba la autenticación contra MiAulario para detectar cambios de contraseña y solicitar re-autenticación automáticamente. Las vistas que requieren navegación directa (entregas de tareas o citas) reutilizan una sesión autenticada mediante cookie `JSESSIONID` en un WebView integrado.
* **Asignaturas (`sites.rs`):**
  * Endpoint: `/direct/site.json?_limit=200`.
  * Filtra las asignaturas matriculadas del curso actual (`course_asig`) extrayendo su nombre oficial (`shortDescription`) y `site_id` exacto (por ejemplo `2026_0_240106_1`), independientemente del idioma de impartición (castellano, euskera o inglés).
  * Conserva el orden personalizado del usuario (`sort_order`, Drag & Drop) y el estado de visibilidad (`is_hidden`) entre sincronizaciones.
* **Anuncios (`announcements.rs`):**
  * Endpoints: `/direct/announcement/user.json` (global) y `/direct/announcement/site/{siteId}.json` (por asignatura).
  * Control local de leídos/no leídos, descarga de adjuntos y resolución automática del nombre de la asignatura a partir del `site_id`.
* **Tareas y entregas (`assignments.rs`):**
  * Endpoints: `/direct/assignment/my.json` (global) y `/direct/assignment/site/{siteId}.json` (por asignatura).
  * Filtrado por estado (**Todas, Abiertas, Entregadas, Cerradas**), acceso directo al formulario de entrega vía `entityURL` en WebView autenticado (`JSESSIONID`) y disparo de recordatorios automáticos cuando restan **< 24 horas** para el cierre de una tarea sin entregar (`due_soon_notified`).
* **Correo interno (`internal_mail.rs`):**
  * Integra la mensajería interna de Sakai (`msgcntr`) por asignatura, cacheando carpetas (`internal_mail_folders`) y mensajes (`internal_mail_messages`) con control de lectura local (`local_read`), resolución de imágenes embebidas de MiAulario y descarga de adjuntos.
* **Citas / Sign-up (`sites.rs`):**
  * Endpoint: `/direct/site/{siteId}/pages.json`.
  * Detecta la herramienta `sakai.signup` para habilitar el acceso autenticado a la página de citas en las asignaturas que dispongan de ella.

### 2. WebDAV (Recursos de asignaturas y MiSitio)
* **Conexión directa (`webdav.rs`):** autenticación HTTP Basic sobre HTTPS (`reqwest` + `rustls`), sin depender de cookies ni caducidades de sesión de navegador, con parseo XML de respuestas `PROPFIND` mediante `quick-xml`.
* **Operaciones soportadas:**
  * Listado recursivo y no recursivo, búsqueda local y ordenación por nombre, tipo, tamaño o fecha.
  * Descarga individual de archivos y descarga recursiva de carpetas completas.
  * Gestión completa en **MiSitio**: subida de archivos y carpetas, creación de directorios (`MKCOL`), renombrado (`MOVE`) y eliminación (`DELETE`).
* **Visor integrado y caché de apertura nativa:**
  * Previsualización integrada para **PDF (motor PDF.js embebido con zoom, pantalla completa, selección de texto y memoria de última página leída en `localStorage`), imágenes (con zoom y pan), vídeo, audio y archivos de texto/código**.
  * Apertura de documentos de **Microsoft Office** (`.docx`, `.xlsx`, `.pptx`, etc.) con la aplicación predeterminada del sistema operativo a través de una caché temporal con límite automático de **500 MB** (política de desalojo por antigüedad).

### 3. Correo Universitario (IMAP / SMTP)
* **Recepción (IMAP):** `imap.unavarra.es:993` sobre SSL/TLS implícito (`async-imap` + `tokio-rustls`).
* **Envío (SMTP):** `smtp.unavarra.es:587` sobre STARTTLS (`lettre`), anexando automáticamente copia del mensaje enviado en la carpeta *Enviados*.
* **Detección automática de dominio:** reutiliza las credenciales de MiAulario y resuelve automáticamente `@e.unavarra.es` para cuentas de estudiante (`apellido.123456`) y `@unavarra.es` para profesorado/personal.
* **Parseo y seguridad de lectura:** decodificación MIME completa con `mail-parser`, renderizado HTML aislado sin ejecución de scripts, resolución de imágenes embebidas (`cid:`) y descarga de adjuntos.
* **Funcionalidades de cliente:** gestión de carpetas del sistema (Bandeja de entrada, Enviados, Borradores, Spam, Papelera) y carpetas personalizadas (crear, renombrar, borrar), búsqueda, filtro de no leídos, selección múltiple, redacción con adjuntos, firma automática configurable, responder, responder a todos, reenviar, destacar (`\Flagged`) y eliminar.

### 4. Horario de clases — SIGMA (`schedule.rs`)
SIGMA no dispone de API pública documentada. Mediante ingeniería inversa de sus flujos HTTP, `core/src/schedule.rs` implementa el proceso completo de forma nativa en Rust sin WebView ni navegador embebido:

1. **Autenticación directa en `academicos.unavarra.es` (con respaldo SAML2):**
   * **Flujo principal (un único host):** accede directamente al formulario de identificación de SIGMA (`/cosmos/Controlador/?apl=Uninavs&idNav=inicio&...`), parsea la URL dinámica ofuscada del `<form name="formu">` y envía las credenciales UPNA (`idUsuario` y `password`) en una única sesión sobre `academicos.unavarra.es`. Esto evita la validación cruzada de IP entre `portal.unavarra.es` y `academicos.unavarra.es` (`sso-cg`), que fallaba en direcciones IPv4 bajo CG-NAT, por lo que fallaba en redes móviles.
   * **Respaldo SAML2:** si el formulario directo no estuviera disponible, dispone de un fallback automático vía `portal.unavarra.es` → `sso.unavarra.es` (HTTP-POST Binding) → `servicios-sigma`.
2. **Traspaso de sesión NAUS → `pds` (`cosmos` → `pds`):**
   * Desde la pantalla de aplicaciones de NAUS localiza el acceso **Publicación horaria** (`javascript:lanzarUrlNaus('?@...')`).
   * Parsea la redirección JS de SIGMA (`tmp += "/pds/control/PubliHoraAlum?idusuario=...&token=..."`) usando una **cookie jar consciente de ruta (`Path`)** para aislar correctamente los `JSESSIONID` independientes de `/cosmos` y `/pds`, respetando la limpieza `Delete_JSESSIONID()`.
3. **Inicialización del calendario y consulta JSON por semana:**
   * Parsea el formulario `#formu_Edi` (`planDocente`, `grupo`, todas las opciones de `#asignaturas` y el parámetro dinámico `rnd`) y ejecuta `POST /pds/control/PubliHoraAlumCalendario?rnd=...` con `trimestre=-2/-2` para inicializar la sesión de calendario en el servidor.
   * Recupera cada semana mediante `GET /pds/control/[Ajax]selecionarRangoHorarios?rnd=...&start=<unix>&end=<unix>` en ventanas de 5 días lectivos (`Lunes 00:00 UTC → Sábado 00:00 UTC`), reutilizando la sesión cacheada (TTL de 20 minutos) y reautenticando automáticamente si expira.
   * Decodifica respuestas en ISO-8859-1 (con fallback automático a UTF-8) y entidades HTML (`&Aacute;`, `&Iacute;`, `&middot;`, etc.), descartando el objeto final de metadatos (`mostrarMensaje`).
4. **Presentación, navegación y ocultación selectiva:**
   * **Vistas Diaria y Semanal** (mostrando únicamente `title` y `aula`), con cálculo de columnas para clases solapadas en la misma franja horaria, salto automático de fines de semana (viernes ↔ lunes) en modo Día y **desplegable de calendario mensual** para saltar directamente a cualquier semana o día.
   * **Reglas de ocultación persistentes:** al pulsar cualquier clase se puede crear una regla `single` (oculta solo esa ocurrencia por `event_key`) o `recurring` (oculta todas las sesiones que coincidan en `cod_asignatura`, día de la semana y franja `start_time`–`end_time`), gestionables y restaurables desde el panel de clases ocultas.

---

## Persistencia local y caché (SQLite)

Toda la configuración, metadatos y caché offline se almacenan en una base de datos **SQLite** embebida (`rusqlite` con feature `bundled`, `PRAGMA foreign_keys = ON`) definida en [`core/schema.sql`](core/schema.sql):

| Tabla | Propósito |
| :--- | :--- |
| `user_config` | Fila única (`id = 1`) con credenciales cifradas, año académico, idioma (`ui_language`), tema, vista inicial (`default_view`), preferencias de arranque/bandeja, banderas granulares de notificaciones (`notif_downloads`, `notif_mail`, `notif_announcements`, `notif_assignments`, `notif_due_soon`, `notif_internal_mail`), carpeta de descargas y firma de correo. |
| `languages` | Catálogo de códigos de idioma de asignaturas. |
| `subjects` | Asignaturas sincronizadas desde Sakai (`site_id`, `code`, `name`, `degree`, `year_level`, `sort_order`, `is_hidden`, `is_enrolled`). |
| `mail_accounts` | Parámetros de conexión IMAP/SMTP y credenciales cifradas. |
| `mail_folders` | Caché de carpetas IMAP con delimitador, atributos y contadores total/no leídos. |
| `mail_messages` | Caché local de cabeceras, cuerpo (`body_text` / `body_html`), estado (`is_seen`, `is_flagged`) y metadatos de adjuntos (`attachments_json`), indexado por `(folder, date_ts DESC, uid DESC)`. |
| `announcements` | Caché de anuncios de MiAulario con estado de lectura (`is_read`) y adjuntos, indexado por fecha y por `site_id`. |
| `assignments` | Caché de tareas con fechas (`open_time_ms`, `due_time_ms`, `close_time_ms`), estado de entrega, calificación, `web_url` y banderas de notificación (`is_seen`, `due_soon_notified`). |
| `internal_mail_folders` | Carpetas de Correo interno de MiAulario (`msgcntr`) cacheadas por asignatura (`site_id`, `type_uuid`, `topic_id`, contadores). |
| `internal_mail_messages` | Mensajes de Correo interno cacheados por asignatura y carpeta con cuerpo HTML, adjuntos y estado de lectura (`is_read`, `local_read`). |
| `schedule_events` | Caché semanal del horario de SIGMA (`event_key`, `week_start`, `date`, `day_of_week`, `start_time`, `end_time`, `title`, `aula`, `cod_asignatura`, `is_holiday`), indexado por `(week_start, date, start_time)`. |
| `schedule_hidden_rules` | Reglas de clases ocultas por el usuario: puntuales (`rule_type = 'single'`, por `event_key`) o recurrentes (`rule_type = 'recurring'`, por asignatura + día de la semana + franja horaria). |

Todos los cambios de preferencias se persisten de forma inmediata (guardado automático).

---

## Seguridad y cifrado

* **Cifrado en reposo (AES-256-GCM):** las contraseñas nunca se almacenan en texto plano en SQLite; se cifran en `core/src/crypto.rs` con `aes-gcm` y nonces aleatorios (`rand`).
  * **Escritorio:** la clave maestra se guarda en el llavero nativo del sistema operativo mediante `keyring` (*Windows Credential Manager*, *macOS Keychain* y *Secret Service* en Linux).
  * **Android:** clave privada almacenada en el almacenamiento privado de la aplicación.
* **TLS puro en Rust (`rustls`):** todas las conexiones HTTPS, IMAP y SMTP utilizan `rustls` + `webpki-roots` (anillo criptográfico `ring`), eliminando por completo la dependencia de OpenSSL del sistema y garantizando un comportamiento uniforme en Windows, macOS, Linux y Android.
* **Aislamiento de correo HTML:** los correos HTML se renderizan de forma aislada sin ejecución de JavaScript.

---

## Integración de sistema, segundo plano y actualizaciones

### Escritorio (Tauri v2)
* **Ciclo de vida e instancia única:** `tauri-plugin-single-instance` evita múltiples instancias simultáneas; soporte para minimizado a la bandeja del sistema (`tray-icon`) y arranque automático con el SO (`tauri-plugin-autostart`) con opción de iniciar minimizado en segundo plano.
* **Notificaciones nativas clicables:** implementadas con APIs nativas WinRT (`windows` crate: `UI_Notifications` / `Data_Xml_Dom`) en Windows y `notify-rust` en macOS y Linux.
* **Tema automático:** sincronización con el modo claro/oscuro del sistema operativo o selección manual.
* **Auto-actualizador (`src-tauri/src/updater.rs`):** consulta GitHub Releases, descarga nuevas versiones en segundo plano y aplica la actualización al cerrar o reiniciar la aplicación.

### Móvil (Android / Flutter)
* **Sincronización en segundo plano:** ejecución periódica mediante `workmanager` con acceso directo a los ajustes del sistema para desactivar optimizaciones de batería restrictivas.
* **Notificaciones nativas:** avisos locales mediante `flutter_local_notifications` con control granular por categoría.
* **Auto-actualizador APK:** comprueba nuevas releases en GitHub al abrir o reanudar la app y lanza la instalación del APK descargado (`open_filex`).

### Internacionalización (i18n)
* Traducción completa en **Castellano (`es`), Euskera (`eu`) e Inglés (`en`)** para interfaz, menús contextuales, horario, correo, correo interno, anuncios, tareas, citas, ajustes, bandeja del sistema y notificaciones, con selector en la pantalla de login y cambio en caliente desde Ajustes.

---

## Stack tecnológico

| Capa | Tecnologías y librerías principales |
| :--- | :--- |
| **Motor compartido (`core/`)** | Rust (edition 2021), `tokio`, `reqwest` (`rustls-tls`), `quick-xml`, `async-imap`, `tokio-rustls`, `rustls`, `webpki-roots`, `lettre`, `mail-parser`, `rusqlite` (`bundled`), `aes-gcm`, `serde`, `chrono`, `mime_guess`, `percent-encoding` |
| **Escritorio (`src-tauri/` + `ui/`)** | Tauri v2 (`tray-icon`, `autostart`, `notification`, `opener`, `dialog`, `single-instance`), `keyring`, `windows` (WinRT en Windows), `notify-rust` (macOS/Linux), HTML5, CSS3, JavaScript vanilla, PDF.js |
| **Móvil (`mobile/`)** | Flutter (Dart >= 3.4), `dart:ffi`, `ffi`, `webview_flutter`, `workmanager`, `flutter_local_notifications`, `path_provider`, `shared_preferences`, `open_filex`, `file_picker`, `url_launcher`, `http`, `intl` |

---

## Desarrollo, tests y compilación local

### Requisitos previos
* [Rust](https://www.rust-lang.org/) (toolchain estable).
* **Escritorio:** requisitos de sistema de [Tauri v2](https://v2.tauri.app/start/prerequisites/). En Linux (Debian/Ubuntu):
  ```bash
  sudo apt install libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf
  ```
* **Android:** [Flutter](https://flutter.dev/), Android SDK + NDK, [`cargo-ndk`](https://github.com/bbqsrc/cargo-ndk) y los targets de Rust:
  ```bash
  rustup target add aarch64-linux-android armv7-linux-androideabi
  ```

### Tests y compilación

```bash
# 1. Ejecutar tests del motor compartido, escritorio y puente móvil
cd core && cargo test
cd ../src-tauri && cargo test
cd ../mobile/rust && cargo test

# 2. Compilar aplicación de escritorio en modo release
cd src-tauri && cargo build --release

# 3. Compilar librerías nativas Rust (.so) y APK de Android
cd mobile/rust
cargo ndk -t arm64-v8a -t armeabi-v7a -o ../android/app/src/main/jniLibs build --release
cd ..
flutter pub get
flutter build apk --release
```

---

## CI/CD y Releases automáticas

El workflow [`.github/workflows/release.yml`](.github/workflows/release.yml) se dispara automáticamente al publicar un tag con formato `v*` (por ejemplo `v5.0.0`), compila en paralelo los artefactos para **Windows (NSIS `.exe`)**, **macOS (Universal `.dmg`)**, **Linux (`.deb`, `.rpm`, `.AppImage`)** y **Android (`.apk`)**, y genera un borrador de Release en GitHub.

Para firmar el APK de Android con un keystore permanente en GitHub Actions, define los siguientes *Repository Secrets*:
* `ANDROID_KEYSTORE_BASE64`
* `ANDROID_KEYSTORE_PASSWORD`
* `ANDROID_KEY_ALIAS`
* `ANDROID_KEY_PASSWORD`

---

## Aviso legal y licencia

### Descargo de responsabilidad
**Recursos UPNA** es una aplicación **no oficial**, desarrollada de forma independiente **por y para estudiantes**.

* **Sin vinculación institucional:** este proyecto no está afiliado, patrocinado, respaldado ni mantenido por la **Universidad Pública de Navarra (UPNA)**.
* **Soporte y mantenimiento:** el desarrollo, mantenimiento, actualizaciones y soporte técnico dependen exclusivamente de su comunidad y autores en este repositorio, **en ningún caso de la UPNA** ni de sus servicios informáticos.
* **Uso de marcas:** cualquier mención a *UPNA*, *MiAulario*, *MiSitio*, *SIGMA* o nombres de titulaciones y asignaturas tiene carácter meramente descriptivo e informativo para facilitar el acceso a los recursos académicos por parte del alumnado.
* **Acceso legítimo e interoperabilidad:** la aplicación actúa únicamente como cliente alternativo (de forma equivalente a un navegador web o cliente de correo), comunicándose con los servicios mediante los flujos HTTP, WebDAV, IMAP/SMTP y SAML2 estándar. Cada usuario accede exclusivamente a sus propios datos académicos utilizando sus credenciales legítimas de la UPNA, sin eludir controles de seguridad ni acceder a información de terceros.

### Licencia
Este proyecto se distribuye bajo la licencia **GNU General Public License v3.0 (GPLv3)**. Consulta el archivo [`LICENSE`](LICENSE) para más detalles.
