# Recursos UPNA

Aplicación de escritorio multiplataforma para estudiantes de la **Universidad Pública de Navarra (UPNA)**, programada en **Rust + Tauri v2** (WebView2 en Windows, WKWebView en macOS y WebKitGTK en Linux).

Combina el acceso directo a los recursos de **MiAulario (WebDAV)** y un **cliente nativo de correo universitario (IMAP/SMTP)** en una interfaz ligera, sin dependencias de Node.js y con almacenamiento local cifrado.

> [!NOTE]
> **Asignaturas en inglés y euskera:** De momento, la aplicación solo funciona para asignaturas en **castellano**. Necesito a algún estudiante que curse asignaturas en **inglés** o **euskera** para hacer una consulta rápida sobre los enlaces WebDAV y poder añadir soporte completo. Si es tu caso y puedes echar una mano, escríbeme a [info@parroquio.com](mailto:info@parroquio.com).

### Consumo de memoria
Frente a los **938 MB** de un navegador tradicional, **Recursos UPNA** consume apenas **6,5 MB de RAM**, un ahorro de más del **99%** y unas 144 veces menos:

![Comparativa de consumo de RAM: Firefox (938,0 MB) vs Recursos UPNA (6,5 MB)](assets/ram-comparison.png)

---

## Características principales

### Archivos y MiAulario (WebDAV)
* **Acceso directo en tiempo real:** conexión WebDAV con autenticación básica sin depender del navegador ni sufrir caducidades de sesión.
* **Catálogo completo integrado en SQLite:** incluye **3.501 asignaturas y 95 titulaciones** (Grados, Dobles Grados y Másteres) precargadas automáticamente.
* **Detección automática del curso académico:** resuelve el curso vigente y permite organizar tus asignaturas activas en la barra lateral.
* **Visor integrado y apertura nativa:**
  * Vista previa integrada para **PDF, imágenes, vídeo, audio y archivos de texto/código**.
  * Apertura directa de documentos de **Microsoft Office** (`.docx`, `.xlsx`, `.pptx`, etc.) con la aplicación predeterminada del sistema, usando una caché temporal con límite automático de **500 MB** (elimina primero los archivos más antiguos).
* **Descargas flexibles:** descarga individual de archivos o descarga recursiva de carpetas completas, además de búsqueda y ordenación por nombre, tipo, tamaño o fecha.

### Cliente de Correo Universitario (IMAP / SMTP)
* **Implementación nativa en Rust:**
  * **Recepción (IMAP):** `imap.unavarra.es:993` sobre SSL/TLS (`async-imap` + `tokio-rustls`).
  * **Envío (SMTP):** `smtp.unavarra.es:587` sobre STARTTLS (`lettre`), con copia automática en la carpeta *Enviados*.
  * Reutiliza automáticamente el usuario y contraseña de tu sesión de MiAulario.
* **Interfaz de tres paneles:** carpetas (Bandeja de entrada, Enviados, Borradores, Spam, Papelera y carpetas personalizadas), listado con búsqueda y filtro de no leídos, y visor de mensajes.
* **Lectura segura y adjuntos:** parseo MIME completo (`mail-parser`), renderizado de correos HTML en `<iframe>` con `sandbox` (bloqueo de scripts/XSS), soporte de imágenes embebidas (`cid:`) y descarga de adjuntos.
* **Gestión y redacción:** redactar correos con múltiples destinatarios (`Para`, `CC`) y adjuntos, responder, responder a todos, reenviar, marcar como leído/no leído, destacar y eliminar.
* **Identidad personalizable en Ajustes:** configura tu **Nombre**, **Apellidos** y dominio (`@e.unavarra.es` o `@unavarra.es`) con vista previa en vivo del remitente.
* **Caché local y avisos:** carpetas y mensajes cacheados en SQLite para carga instantánea, con comprobación periódica en segundo plano, contador de no leídos en la barra lateral y **notificaciones nativas del sistema**.

### Seguridad y experiencia de escritorio
* **Cifrado local:** credenciales cifradas con **AES-256-GCM** y clave protegida en el llavero del sistema operativo (`keyring`).
* **TLS puro en Rust:** todas las conexiones HTTPS, IMAP y SMTP usan `rustls` (sin dependencias de OpenSSL del sistema).
* **Integración nativa:** tema automático claro/oscuro sincronizado con el sistema operativo, iconos vectoriales SVG, minimizado a la bandeja del sistema, arranque con el equipo (con opción de iniciar en segundo plano) e instancia única.

---

## Descarga e instalación

Los instaladores precompilados se publican en la sección de [**Releases**](https://github.com/parroquio/recursos-upna/releases):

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
* Dependencias de sistema de [Tauri v2](https://v2.tauri.app/start/prerequisites/) (en Linux: `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`, `patchelf`).

### Comandos útiles

```bash
# Ejecutar tests unitarios
cd src-tauri
cargo test

# Compilar binario release para tu sistema operativo
cargo build --release
```

### Releases automáticas (GitHub Actions)
El workflow [`.github/workflows/release.yml`](.github/workflows/release.yml) compila automáticamente los instaladores de **Windows (NSIS)**, **macOS (Universal)** y **Linux** al publicar un tag `v*` (por ejemplo, `v1.0.0`) y crea un borrador de Release en GitHub.

---

## Estructura del proyecto

```text
├── .github/
│   └── workflows/
│       └── release.yml        # CI/CD multiplataforma (Windows, macOS y Linux)
├── ui/                        # Frontend vanilla (HTML, CSS y JS con iconos SVG)
│   ├── assets/                # Logotipos claro/oscuro
│   ├── index.html
│   ├── styles.css
│   └── app.js
└── src-tauri/                 # Backend en Rust + Tauri v2
    ├── src/
    │   ├── main.rs            # Punto de entrada
    │   ├── lib.rs             # Comandos Tauri, bandeja, notificaciones y ciclo de vida
    │   ├── webdav.rs          # Cliente WebDAV (listado, vista previa y descargas)
    │   ├── mail.rs            # Cliente IMAP (SSL) y SMTP (STARTTLS) + parser MIME
    │   ├── db.rs              # Persistencia SQLite (ajustes, catálogo y caché de correo)
    │   └── crypto.rs          # Cifrado AES-256-GCM y llavero del sistema
    ├── icons/                 # Iconos de la aplicación
    ├── schema.sql             # Esquema SQLite
    ├── seed_subjects.json     # Catálogo de asignaturas UPNA precargado
    ├── Cargo.toml             # Dependencias Rust
    └── tauri.conf.json        # Configuración de Tauri y empaquetado
```

---

## Stack tecnológico

* **Core y UI:** Tauri v2, Rust, HTML5, CSS3, JavaScript vanilla
* **Red y protocolos:** `reqwest` (WebDAV), `async-imap` + `tokio-rustls` (IMAP), `lettre` (SMTP), `mail-parser` (MIME)
* **Datos y seguridad:** `rusqlite` (SQLite embebido), `aes-gcm`, `keyring`

---

## Aviso legal y descargo de responsabilidad

**Recursos UPNA** es una aplicación **no oficial**, desarrollada de forma independiente **por y para estudiantes**.

* **Sin vinculación institucional:** Este proyecto no está afiliado, patrocinado, respaldado ni mantenido por la **Universidad Pública de Navarra (UPNA)**.
* **Soporte y mantenimiento:** El desarrollo, mantenimiento, actualizaciones y soporte técnico de la aplicación dependen exclusivamente de su comunidad y autores en este repositorio, **en ningún caso de la UPNA** ni de sus servicios informáticos.
* **Uso de marcas:** Cualquier mención a *UPNA*, *MiAulario* o nombres de titulaciones y asignaturas tiene carácter meramente descriptivo e informativo para facilitar el acceso a los recursos académicos por parte del alumnado.

---

## Licencia

Este proyecto se distribuye bajo la licencia **GNU General Public License v3.0 (GPLv3)**. Consulta el archivo [`LICENSE`](LICENSE) para más detalles.
