//! OAuth 2.0 authorization-code flow with PKCE for a desktop app.
//!
//! The sign-in page opens in the user's normal browser; Google/Microsoft
//! redirect back to a temporary loopback address on this computer
//! (`http://127.0.0.1:<port>`). arkDrop never sees the user's password.
//! PKCE protects the exchange; Google's desktop client secret is entered
//! by the owner once and kept in Windows Credential Manager.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};

/// A PKCE pair: keep `verifier` private, send `challenge` with the
/// authorization request, then prove possession at the token endpoint.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PkcePair {
    pub verifier: String,
    pub challenge: String,
}

/// S256 challenge for a verifier: base64url(SHA-256(verifier)).
pub fn challenge_for(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

/// Build a verifier from caller-supplied entropy bytes (43-128 chars).
/// The caller is responsible for real randomness from the operating
/// system; this function only shapes and validates the material.
pub fn pkce_from_entropy(entropy: &[u8]) -> Result<PkcePair, String> {
    if entropy.len() < 32 {
        return Err("PKCE needs at least 32 bytes of entropy.".into());
    }
    let verifier = URL_SAFE_NO_PAD.encode(&entropy[..48.min(entropy.len())]);
    if verifier.len() < 43 || verifier.len() > 128 {
        return Err("PKCE verifier length out of range.".into());
    }
    Ok(PkcePair {
        challenge: challenge_for(&verifier),
        verifier,
    })
}

/// Percent-encode a query value (RFC 3986 unreserved set stays as-is).
pub fn url_encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// The browser URL that starts sign-in for a provider.
pub fn authorization_url(
    endpoint: &str,
    client_id: &str,
    redirect_uri: &str,
    scopes: &[&str],
    challenge: &str,
    state: &str,
) -> String {
    format!(
        "{endpoint}?response_type=code&client_id={}&redirect_uri={}&scope={}\
         &code_challenge={}&code_challenge_method=S256&state={}",
        url_encode(client_id),
        url_encode(redirect_uri),
        url_encode(&scopes.join(" ")),
        url_encode(challenge),
        url_encode(state),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    // RFC 7636 appendix B test vector.
    #[test]
    fn pkce_matches_rfc7636_vector() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(
            challenge_for(verifier),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn pkce_from_entropy_shapes_a_valid_pair() {
        let entropy = [7u8; 64];
        let pair = pkce_from_entropy(&entropy).unwrap();
        assert!((43..=128).contains(&pair.verifier.len()));
        assert_eq!(pair.challenge, challenge_for(&pair.verifier));
        assert!(pkce_from_entropy(&[1u8; 8]).is_err());
    }

    #[test]
    fn authorization_url_is_encoded() {
        let url = authorization_url(
            "https://accounts.google.com/o/oauth2/v2/auth",
            "client id",
            "http://127.0.0.1:8765/",
            &["openid", "email"],
            "abc",
            "xyz",
        );
        assert!(url.contains("client_id=client%20id"));
        assert!(url.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A8765%2F"));
        assert!(url.contains("scope=openid%20email"));
        assert!(url.contains("code_challenge_method=S256"));
    }
}
