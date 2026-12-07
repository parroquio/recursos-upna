use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::RngCore;
use std::fs;
use std::path::Path;

#[cfg(not(target_os = "android"))]
const KEYRING_SERVICE: &str = "com.recursosupna.app";
#[cfg(not(target_os = "android"))]
const KEYRING_USER: &str = "db-master-key";

/// Retrieves or creates a 32-byte master key.
/// Uses the OS credential store (Windows Credential Manager, macOS Keychain,
/// Linux Secret Service) with a local keyfile fallback for headless/Android environments.
fn get_or_create_master_key(app_data_dir: &Path) -> Result<[u8; 32], String> {
    #[cfg(not(target_os = "android"))]
    if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER) {
        if let Ok(encoded) = entry.get_password() {
            if let Ok(bytes) = B64.decode(encoded.trim()) {
                if bytes.len() == 32 {
                    let mut key = [0u8; 32];
                    key.copy_from_slice(&bytes);
                    return Ok(key);
                }
            }
        }

        let mut key = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut key);
        if entry.set_password(&B64.encode(key)).is_ok() {
            return Ok(key);
        }
    }

    // Fallback: local keyfile in app data directory
    let key_path = app_data_dir.join(".master.key");
    if key_path.exists() {
        let encoded = fs::read_to_string(&key_path)
            .map_err(|e| format!("Error leyendo clave local: {e}"))?;
        let bytes = B64
            .decode(encoded.trim())
            .map_err(|e| format!("Error decodificando clave local: {e}"))?;
        if bytes.len() == 32 {
            let mut key = [0u8; 32];
            key.copy_from_slice(&bytes);
            return Ok(key);
        }
    }

    let mut key = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut key);
    fs::write(&key_path, B64.encode(key))
        .map_err(|e| format!("Error guardando clave local: {e}"))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600));
    }

    Ok(key)
}

/// Encrypts a UTF-8 secret into `[12-byte nonce || ciphertext + tag]`.
pub fn encrypt_secret(app_data_dir: &Path, plaintext: &str) -> Result<Vec<u8>, String> {
    let key = get_or_create_master_key(app_data_dir)?;
    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|e| format!("Error inicializando cifrado: {e}"))?;

    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);

    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|e| format!("Error cifrando contraseña: {e}"))?;

    let mut out = Vec::with_capacity(12 + ciphertext.len());
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

/// Decrypts `[12-byte nonce || ciphertext + tag]` back into UTF-8.
pub fn decrypt_secret(app_data_dir: &Path, blob: &[u8]) -> Result<String, String> {
    if blob.len() < 13 {
        return Err("Datos cifrados inválidos".to_string());
    }
    let key = get_or_create_master_key(app_data_dir)?;
    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|e| format!("Error inicializando descifrado: {e}"))?;

    let nonce = Nonce::from_slice(&blob[..12]);
    let plaintext = cipher
        .decrypt(nonce, &blob[12..])
        .map_err(|_| "No se pudo descifrar la contraseña guardada".to_string())?;

    String::from_utf8(plaintext).map_err(|e| format!("Contraseña no válida (UTF-8): {e}"))
}
