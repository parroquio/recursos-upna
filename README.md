# Recursos UPNA

Cliente WebDAV de escritorio programado en **Rust + Tauri v2** (WebView2 en Windows, WKWebView en macOS y WebKitGTK en Linux) con interfaz moderna, base de datos SQLite cifrada y catálogo completo de asignaturas integrado.

## Características principales

- **WebDAV MiAulario**: Conexión directa mediante la plantilla `https://miaulario.unavarra.es/dav/[AÑO]_0_[CÓDIGO]_[IDIOMA]` con autenticación básica y año académico configurable.
- **Catálogo integrado en SQLite**: Incluye las **3.501 asignaturas y 95 titulaciones** (Grados, Dobles Grados y Másteres) precargadas automáticamente.
- **Visor integrado y apertura nativa**:
  - Vista previa integrada para **PDF, imágenes, vídeo, audio y texto/código**.
  - Apertura directa de documentos de **Microsoft Office** (`.docx`, `.xlsx`, `.pptx`, etc.) en la aplicación predeterminada del sistema, usando una caché temporal con límite automático de **500 MB** (elimina primero el archivo más antiguo).
  - Descarga individual de archivos y descarga recursiva de carpetas.
- **Seguridad y experiencia de escritorio**:
  - Contraseña cifrada localmente con **AES-256-GCM** (clave protegida en el llavero del sistema cuando está disponible).
  - Tema automático según el sistema (claro/oscuro) con barra de título sincronizada.
  - Conservación de sesión, arranque con el equipo, minimizar a la bandeja al cerrar y notificaciones nativas.

## Estructura del proyecto

```text
├── ui/                  # Frontend (HTML, CSS y JS sin dependencias Node)
└── src-tauri/           # Backend en Rust + Tauri v2
    ├── src/             # Lógica WebDAV, SQLite, cifrado y ventana/bandeja
    ├── icons/           # Iconos de la aplicación
    ├── schema.sql       # Esquema SQLite
    ├── seed_subjects.json # Catálogo de asignaturas precargado
    ├── Cargo.toml       # Dependencias Rust
    └── tauri.conf.json  # Configuración de Tauri
```

## Requisitos y ejecución (Windows)

Necesitas tener instalado **Rust** (`rustup`). No requiere Node.js ni npm.

```powershell
cd src-tauri
cargo run
```

## Compilar para producción

```powershell
cd src-tauri
cargo build --release
```

El ejecutable final se genera en `src-tauri/target/release/recursos-upna.exe`.

Para generar instaladores nativos (`.msi` / `.exe` en Windows, `.dmg` en macOS, `.AppImage` / `.deb` en Linux):

```powershell
cargo install tauri-cli
cargo tauri build
```
