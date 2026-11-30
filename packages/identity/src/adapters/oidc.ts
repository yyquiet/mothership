import { jwt, oidcProvider } from "better-auth/plugins";
import type { OIDCMetadata } from "better-auth/plugins/oidc-provider";
import type { IdentityOidcConfig } from "../types";

/** Validates the fixed Web callback without including secret material in errors. */
export function validateOidcConfig(config: IdentityOidcConfig) {
  let callback: URL;
  try { callback = new URL(config.redirectURI); } catch { throw new Error("Invalid identity OIDC configuration"); }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(callback.hostname) || callback.hostname.endsWith(".local");
  if (!config.clientId.trim() || config.clientId.length > 128 || config.clientSecret.length < 32 ||
    callback.username || callback.password || callback.search || callback.hash ||
    callback.pathname !== "/api/v1/auth/oidc/callback" || (callback.protocol !== "https:" && !(callback.protocol === "http:" && local))) {
    throw new Error("Invalid identity OIDC configuration");
  }
}

/** Uses the installed standard provider for PKCE, one-use codes and RS256 ID tokens. */
export function createOidcPlugins(baseURL: string, config: IdentityOidcConfig) {
  validateOidcConfig(config);
  const issuer = baseURL.replace(/\/+$/, "") + "/api/auth";
  // 1.6.11 types this discovery array as a fixed tuple; remove this bridge when its type accepts subsets.
  const tokenMethods = ["client_secret_post"] as unknown as OIDCMetadata["token_endpoint_auth_methods_supported"];
  return [jwt({ disableSettingJwtHeader: true, jwt: { issuer }, jwks: { keyPairConfig: { alg: "RS256", modulusLength: 2048 } } }),
    oidcProvider({ loginPage: "/", allowDynamicClientRegistration: false, requirePKCE: true, allowPlainCodeChallengeMethod: false,
      codeExpiresIn: 60, accessTokenExpiresIn: 60, refreshTokenExpiresIn: 60, useJWTPlugin: true,
      __skipDeprecationWarning: true,
      trustedClients: [{ clientId: config.clientId, clientSecret: config.clientSecret, name: "WeKnora", type: "web",
        redirectUrls: [config.redirectURI], skipConsent: true, disabled: false, metadata: {} }],
      metadata: { issuer, scopes_supported: ["openid", "profile", "email"], grant_types_supported: ["authorization_code"],
        token_endpoint_auth_methods_supported: tokenMethods,
        id_token_signing_alg_values_supported: ["RS256"], registration_endpoint: undefined, end_session_endpoint: undefined },
    })];
}
