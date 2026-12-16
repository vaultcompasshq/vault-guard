---
"@vaultcompass/vault-guard": patch
"@vaultcompass/vault-guard-core": patch
"@vaultcompass/vault-guard-mcp": patch
"@vaultcompass/vault-guard-telemetry": patch
---

Security (issue 299): an EC private key written with explicit curve parameters (`openssl ecparam -genkey -param_enc explicit`), folded narrower than 40 columns, was declined as documentation and never reported, with no placeholder marker in it. The curve's public constants (the P-256 prime is `ffffffff00000001...`) repeat in the base64, so the body failed the second path's 6-gram variety test (and on some P-521 and secp256k1 keys at 16 to 18 columns its mixed-line test). Those two tests are now waived for a body that is a complete EC key (SEC1 `EC PRIVATE KEY`, or PKCS8 `PRIVATE KEY` with id-ecPublicKey) whose parameters are an X9.62 `ECParameters` SEQUENCE and whose private scalar is not filler. At 8 and 9 columns a line of only `/` (the base64 of `ff` bytes) was also peeled as a comment leader, losing those characters; such a line is now kept as base64. Tested on P-256, secp256k1, P-384 and P-521, SEC1 and PKCS8, at every width from 8 to 39 with a footer, 14 to 39 without, and an uneven fold.
