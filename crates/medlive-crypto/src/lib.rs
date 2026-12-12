//! Medlive's versioned application-level encryption primitives.
//!
//! This crate deliberately does not manage or persist master keys. Data keys
//! must be generated and wrapped by the independently operated KMS broker.
//! Only the plaintext data key is passed to these functions, for the shortest
//! possible time, by an authorised application client.

use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use zeroize::Zeroizing;

pub const ENVELOPE_VERSION: u8 = 1;
pub const ALGORITHM_AES_256_GCM: &str = "AES-256-GCM";
pub const DATA_KEY_BYTES: usize = 32;
pub const NONCE_BYTES: usize = 12;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum CryptoError {
    #[error("The data key must contain exactly 32 bytes.")]
    InvalidKey,
    #[error("The encrypted envelope is malformed or uses an unsupported version.")]
    InvalidEnvelope,
    #[error("A cryptographically secure random nonce could not be generated.")]
    RandomUnavailable,
    #[error("Encryption or authentication failed.")]
    AuthenticationFailed,
    #[error("The encrypted payload is not valid base64.")]
    InvalidEncoding,
}

/// Ciphertext envelope only. The plaintext DEK is never included here.
/// The wrapped DEK is stored separately and produced by the external KMS.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EncryptedEnvelope {
    pub version: u8,
    pub algorithm: String,
    pub nonce: String,
    pub ciphertext: String,
}

impl EncryptedEnvelope {
    pub fn from_parts(nonce: &[u8], ciphertext: &[u8]) -> Self {
        Self {
            version: ENVELOPE_VERSION,
            algorithm: ALGORITHM_AES_256_GCM.to_string(),
            nonce: BASE64.encode(nonce),
            ciphertext: BASE64.encode(ciphertext),
        }
    }

    fn decoded_parts(&self) -> Result<(Vec<u8>, Vec<u8>), CryptoError> {
        if self.version != ENVELOPE_VERSION || self.algorithm != ALGORITHM_AES_256_GCM {
            return Err(CryptoError::InvalidEnvelope);
        }
        let nonce = BASE64.decode(&self.nonce).map_err(|_| CryptoError::InvalidEncoding)?;
        let ciphertext = BASE64.decode(&self.ciphertext).map_err(|_| CryptoError::InvalidEncoding)?;
        if nonce.len() != NONCE_BYTES || ciphertext.len() < 16 {
            return Err(CryptoError::InvalidEnvelope);
        }
        Ok((nonce, ciphertext))
    }
}

/// Encrypt bytes using an independently KMS-generated 256-bit DEK.
///
/// The AAD must bind the ciphertext to its project, resource type, and
/// resource UUID. It is authenticated but not encrypted. Never reuse a nonce
/// with the same DEK.
pub fn encrypt_with_data_key(
    data_key: &[u8],
    plaintext: &[u8],
    aad: &[u8],
) -> Result<EncryptedEnvelope, CryptoError> {
    if data_key.len() != DATA_KEY_BYTES {
        return Err(CryptoError::InvalidKey);
    }

    let mut nonce = [0u8; NONCE_BYTES];
    getrandom::getrandom(&mut nonce).map_err(|_| CryptoError::RandomUnavailable)?;

    encrypt_with_nonce(data_key, &nonce, plaintext, aad)
}

/// Deterministic-nonce entry point for tests and carefully controlled
/// protocols. Production callers should use encrypt_with_data_key.
pub fn encrypt_with_nonce(
    data_key: &[u8],
    nonce: &[u8],
    plaintext: &[u8],
    aad: &[u8],
) -> Result<EncryptedEnvelope, CryptoError> {
    if data_key.len() != DATA_KEY_BYTES {
        return Err(CryptoError::InvalidKey);
    }
    if nonce.len() != NONCE_BYTES {
        return Err(CryptoError::InvalidEnvelope);
    }

    let cipher = Aes256Gcm::new_from_slice(data_key).map_err(|_| CryptoError::InvalidKey)?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(nonce), Payload { msg: plaintext, aad })
        .map_err(|_| CryptoError::AuthenticationFailed)?;

    Ok(EncryptedEnvelope::from_parts(nonce, &ciphertext))
}

/// Decrypt and authenticate bytes. AAD mismatches and tampering both fail
/// closed. Callers should zeroise plaintext buffers after use where practical.
pub fn decrypt_with_data_key(
    data_key: &[u8],
    envelope: &EncryptedEnvelope,
    aad: &[u8],
) -> Result<Zeroizing<Vec<u8>>, CryptoError> {
    if data_key.len() != DATA_KEY_BYTES {
        return Err(CryptoError::InvalidKey);
    }

    let (nonce, ciphertext) = envelope.decoded_parts()?;
    let cipher = Aes256Gcm::new_from_slice(data_key).map_err(|_| CryptoError::InvalidKey)?;
    let plaintext = cipher
        .decrypt(Nonce::from_slice(&nonce), Payload { msg: &ciphertext, aad })
        .map_err(|_| CryptoError::AuthenticationFailed)?;

    Ok(Zeroizing::new(plaintext))
}

/// Canonical additional authenticated data. Reuse the exact same values for
/// encryption and decryption. Do not put patient names, symptoms, or other PHI
/// into AAD because AAD is visible in application metadata.
pub fn resource_aad(project: &str, resource_type: &str, resource_id: &str) -> Vec<u8> {
    format!("medlive:v{ENVELOPE_VERSION}:{project}:{resource_type}:{resource_id}").into_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aes_gcm_round_trip_preserves_content() {
        let key = [7u8; DATA_KEY_BYTES];
        let aad = resource_aad("patient", "patient_health_record", "record-123");
        let original = b"private clinical record bytes";

        let encrypted = encrypt_with_data_key(&key, original, &aad).unwrap();
        assert_ne!(encrypted.ciphertext.as_bytes(), original);

        let decrypted = decrypt_with_data_key(&key, &encrypted, &aad).unwrap();
        assert_eq!(&decrypted[..], original);
    }

    #[test]
    fn ciphertext_cannot_be_moved_to_another_resource() {
        let key = [9u8; DATA_KEY_BYTES];
        let source_aad = resource_aad("patient", "patient_health_record", "record-123");
        let other_aad = resource_aad("patient", "patient_health_record", "record-456");
        let encrypted = encrypt_with_data_key(&key, b"clinical report", &source_aad).unwrap();

        assert_eq!(
            decrypt_with_data_key(&key, &encrypted, &other_aad).unwrap_err(),
            CryptoError::AuthenticationFailed
        );
    }

    #[test]
    fn tampered_ciphertext_is_rejected() {
        let key = [3u8; DATA_KEY_BYTES];
        let aad = resource_aad("doctor", "clinical_note", "note-123");
        let mut encrypted = encrypt_with_data_key(&key, b"clinical note", &aad).unwrap();
        let mut ciphertext = BASE64.decode(&encrypted.ciphertext).unwrap();
        ciphertext[0] ^= 0x40;
        encrypted.ciphertext = BASE64.encode(ciphertext);

        assert_eq!(
            decrypt_with_data_key(&key, &encrypted, &aad).unwrap_err(),
            CryptoError::AuthenticationFailed
        );
    }

    #[test]
    fn rejects_wrong_key_length() {
        assert_eq!(
            encrypt_with_data_key(&[1u8; 16], b"secret", b"aad").unwrap_err(),
            CryptoError::InvalidKey
        );
    }
}
