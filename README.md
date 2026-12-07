# Recursos UPNA

Aplicación multiplataforma (**Windows, macOS, Linux y Android**) para los estudiantes de la **Universidad Pública de Navarra (UPNA)**, impulsada por un **motor compartido en Rust** (`core/`), con interfaz de escritorio en **Tauri v2** y app móvil nativa en **Flutter**.

Combina el acceso directo a los recursos de **MiAulario (WebDAV)** y un **cliente nativo de correo universitario (IMAP/SMTP)** en una interfaz ligera, multi-idioma (**Castellano, Euskera e Inglés**), sin dependencias de Node.js y con almacenamiento local cifrado.

> [!NOTE]
> **Asignaturas en inglés y euskera:** De momento, el catálogo precargado de enlaces WebDAV solo cubre asignaturas en **castellano**. Si cursas asignaturas en **inglés** o **euskera** y quieres ayudar a añadir soporte completo, escríbeme a [info@parroquio.com](mailto:info@parroquio.com).

### Consumo de memoria (escritorio)
Frente a los **938 MB** de un navegador tradicional, **Recursos UPNA** consume apenas **6,5 MB de RAM**, un ahorro de más del **99%** y unas 144 veces menos:

![Comparativa de consumo de RAM: Firefox (938,0 MB) vs Recursos UPNA (6,5 MB)](assets/ram-comparison.png)

---

## Características principales

### Multi-idioma y experiencia unificada
* **Soporte completo en Castellano, Euskera e Inglés:** interfaz, menús contextuales, correo, catálogo, ajustes, bandeja del sistema y notificaciones nativas.
* **Selector de idioma en el primer inicio** (pantalla de login) y cambio en vivo desde Ajustes.
* **Guardado automático en Ajustes:** todos los cambios se guardan al instante sin botón de guardar.
* **Comprobación de contraseña al iniciar:** verifica la conexión con MiAulario al abrir la app y solicita la nueva contraseña automáticamente si la has cambiado.

### Archivos y MiAulario (WebDAV)
* **Acceso directo en tiempo real:** conexión WebDAV con autenticación básica sin depender del navegador ni sufrir caducidades de sesión.
* **Catálogo completo integrado en SQLite:** incluye **3.501 asignaturas y 95 titulaciones** (Grados, Dobles Grados y Másteres) precargadas automáticamente.
* **Detección automática del curso académico:** resuelve el curso vigente y permite organizar tus asignaturas activas.
* **Visor integrado y apertura nativa:**
  * Vista previa integrada para **PDF, imágenes (con zoom/pan), vídeo, audio y archivos de texto/código**.
  * Apertura directa de documentos de **Microsoft Office** (`.docx`, `.xlsx`, `.pptx`, etc.) con la aplicación predeterminada del sistema, usando una caché temporal con límite automático de **500 MB** (elimina primero los archivos más antiguos).
* **Descargas flexibles:** descarga individual de archivos o descarga recursiva de carpetas completas, además de búsqueda y ordenación por nombre, tipo, tamaño o fecha.

### Cliente de Correo Universitario (IMAP / SMTP)
* **Implementación nativa en Rust:**
  * **Recepción (IMAP):** `imap.unavarra.es:993` sobre SSL/TLS (`async-imap` + `tokio-rustls`).
  * **Envío (SMTP):** `smtp.unavarra.es:587` sobre STARTTLS (`lettre`), con copia automática en la carpeta *Enviados*.
  * Reutiliza automáticamente el usuario y contraseña de tu sesión de MiAulario.
* **Detección automática de dominio:** asigna `@e.unavarra.es` para cuentas de estudiante (`apellido.123456`) y `@unavarra.es` para profesorado/personal.
* **Gestión completa:** carpetas (Bandeja de entrada, Enviados, Borradores, Spam, Papelera y carpetas personalizadas con creación/renombrado/borrado), búsqueda, filtro de no leídos, selección múltiple, redactar con adjuntos, **firma automática**, responder, responder a todos, reenviar, destacar y eliminar.
* **Lectura segura:** parseo MIME completo (`mail-parser`), renderizado HTML aislado sin ejecución de scripts, imágenes embebidas (`cid:`) y descarga de adjuntos.
* **Caché local y avisos:** carpetas y mensajes cacheados en SQLite para carga instantánea, comprobación periódica en segundo plano (`Workmanager` en Android) y **notificaciones nativas del sistema**.

### Seguridad, escritorio y actualizaciones
* **Cifrado local:** credenciales cifradas con **AES-256-GCM** (con llavero nativo `keyring` en escritorio y clave privada en Android).
* **TLS puro en Rust:** todas las conexiones HTTPS, IMAP y SMTP usan `rustls` (sin dependencias de OpenSSL del sistema).
* **Auto-actualizador silencioso (escritorio):** descarga nuevas versiones de GitHub en segundo plano, muestra aviso superior con acceso directo y aplica la actualización al cerrar o al reiniciar el equipo.
* **Integración nativa:** tema automático claro/oscuro sincronizado con el sistema operativo, minimizado a la bandeja del sistema, arranque con el equipo (con opción de iniciar en segundo plano) e instancia única.

---

## Descarga e instalación

Los instaladores y el APK se publican en la sección de [**Releases**](https://github.com/parroquio/recursos-upna/releases):

* **Android:** archivo `.apk` (`Recursos-UPNA_<version>_android.apk`). Activa «Instalar aplicaciones de orígenes desconocidos» la primera vez que lo instales.
* **Windows:** instalador NSIS (`.exe`). *Al no estar firmado con certificado comercial, Windows SmartScreen puede mostrar un aviso la primera vez: pulsa «Más información» → «Ejecutar de todas formas».*
* **macOS:** imagen de disco universal (`.dmg`, compatible con Apple Silicon e Intel).
* **Linux:**
  * Debian / Ubuntu / Mint: paquete `.deb`
  * Fedora / RHEL / openSUSE: paquete `.rpm`
  * Arch Linux / cualquier distribución: `.AppImage` (`chmod +x Recursos*.AppImage && ./Recursos*.AppImage`)

---

## Desarrollo y compilación local

### Requisitos
* [Rust](https://www.rust-lang.org/) (toolchain estable)
* **Escritorio:** dependencias de sistema de [Tauri v2](https://v2.tauri.app/start/prerequisites/) (en Linux: `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`, `patchelf`).
* **Android:** [Flutter](https://flutter.dev/), Android SDK + NDK, `cargo-ndk` y los targets `aarch64-linux-android` / `armv7-linux-androideabi`.

### Comandos útiles

```bash
# Tests del motor compartido y escritorio
cd core && cargo test
cd ../src-tauri && cargo test

# Compilar app de escritorio
cd src-tauri && cargo build --release

# Compilar librerías Rust y APK de Android
cd mobile/rust
cargo ndk -t arm64-v8a -t armeabi-v7a -o ../android/app/src/main/jniLibs build --release
cd ..
flutter pub get
flutter build apk --release
```

### Releases automáticas (GitHub Actions)
El workflow [`.github/workflows/release.yml`](.github/workflows/release.yml) compila automáticamente los instaladores de **Windows (NSIS)**, **macOS (Universal)**, **Linux** y **Android (APK)** al publicar un tag `v*` y crea un borrador de Release en GitHub.

Para firmar el APK de Android con tu keystore permanente en GitHub Actions, configura estos *Repository Secrets*: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` y `ANDROID_KEY_PASSWORD`.

---

## Estructura del proyecto

```text
├── .github/
│   └── workflows/
│       └── release.yml        # CI/CD multiplataforma (Windows, macOS, Linux y Android)
├── core/                      # Motor Rust compartido entre escritorio y Android
│   ├── src/
│   │   ├── lib.rs             # Re-exportación de módulos
│   │   ├── webdav.rs          # Cliente WebDAV (listado, auth check, vista previa y descargas)
│   │   ├── mail.rs            # Cliente IMAP (SSL) y SMTP (STARTTLS) + parser MIME
│   │   ├── db.rs              # Persistencia SQLite (ajustes, catálogo y caché de correo)
│   │   └── crypto.rs          # Cifrado AES-256-GCM (keyring en escritorio / clave privada en Android)
│   ├── schema.sql             # Esquema SQLite
│   └── seed_subjects.json     # Catálogo de 3.501 asignaturas UPNA precargado
├── ui/                        # Frontend de escritorio (HTML, CSS, JS vanilla + i18n ES/EU/EN)
│   ├── assets/                # Logotipos claro/oscuro
│   ├── index.html
│   ├── styles.css
│   ├── i18n.js
│   └── app.js
├── src-tauri/                 # App de escritorio (Tauri v2, bandeja, notificaciones y auto-updater)
└── mobile/                    # App Android (Flutter + puente FFI a Rust)
    ├── rust/                  # Crate cdylib C-ABI (librecursos_upna_mobile.so)
    ├── lib/                   # Interfaz Flutter (Archivos, Asignaturas, Correo, Ajustes, i18n)
    └── android/               # Proyecto Gradle Android
```

---

## Stack tecnológico

* **Motor compartido:** Rust (`reqwest`, `async-imap`, `tokio-rustls`, `rustls`, `lettre`, `mail-parser`, `rusqlite`, `aes-gcm`)
* **Escritorio:** Tauri v2, HTML5, CSS3, JavaScript vanilla, `keyring`
* **Móvil (Android):** Flutter (Dart), `dart:ffi`, `webview_flutter`, `workmanager`, `flutter_local_notifications`

---

## Aviso legal y descargo de responsabilidad

**Recursos UPNA** es una aplicación **no oficial**, desarrollada de forma independiente **por y para estudiantes**.

* **Sin vinculación institucional:** Este proyecto no está afiliado, patrocinado, respaldado ni mantenido por la **Universidad Pública de Navarra (UPNA)**.
* **Soporte y mantenimiento:** El desarrollo, mantenimiento, actualizaciones y soporte técnico de la aplicación dependen exclusivamente de su comunidad y autores en este repositorio, **en ningún caso de la UPNA** ni de sus servicios informáticos.
* **Uso de marcas:** Cualquier mención a *UPNA*, *MiAulario*, *MiSitio* o nombres de titulaciones y asignaturas tiene carácter meramente descriptivo e informativo para facilitar el acceso a los recursos académicos por parte del alumnado.

---

## Licencia

Este proyecto se distribuye bajo la licencia **GNU General Public License v3.0 (GPLv3)**. Consulta el archivo [`LICENSE`](LICENSE) para más detalles.
