import express from "express";
import { resolveRequestIdentity } from "../middleware/ownerAuth.js";
import {
  consentEndedPage,
  isPassingSignInFault,
  sendSignInBusy,
  wantsPage,
} from "../middleware/signInBusy.js";
import {
  createMcpAuthorizationCode,
  createMcpConsentToken,
  exchangeMcpToken,
  getMcpAuthorizationServerMetadata,
  getMcpProtectedResourceMetadata,
  GOOGLE_AGENT_CLIENT_IDS,
  isClaudeClientId,
  McpOAuthError,
  peekMcpConsentCallback,
  recordMcpAuthorizationRuntimeStatus,
  resolveMcpConsentRequest,
  validateMcpAuthorizationRequest,
} from "../services/mcpOAuthService.js";

const formParser = express.urlencoded({ extended: false, limit: "16kb" });
const passThrough = (_req, _res, next) => next();
const CHATGPT_OAUTH_CALLBACK_ORIGIN = "https://chatgpt.com";
const MCP_OAUTH_CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "base-uri 'none'",
  `form-action 'self' ${CHATGPT_OAUTH_CALLBACK_ORIGIN}`,
  "frame-ancestors 'none'",
  "style-src 'unsafe-inline'",
].join("; ");
const SCOPE_LABELS = Object.freeze({
  "synchron:chatgpt.ask": "AI отговори и собствен баланс в плъгина NovariumAI",
  "synchron:read":
    "Четене на разрешените данни, включително запазените ти разговори, и системни статуси",
  "synchron:agent.chat":
    "Разговор с NovariumAI в собствения профил, включително данни от свързания Google акаунт",
  "synchron:memory.write": "Потвърждавани промени в постоянната памет",
  "synchron:tasks.write": "Чернови, бележки и потвърждавани статуси на задачи",
  "synchron:github.write": "Потвърждавани промени в GitHub",
  "synchron:google.read":
    "Четене от свързаните Drive, Gmail, Calendar и Contacts",
  "synchron:google.write": "Чернови и потвърждавани Google промени",
  "synchron:audit.read": "Четене на безопасния журнал и последните грешки",
  "synchron:infrastructure.write": "Потвърждавани промени в инфраструктурата",
  "synchron:agent.result":
    "Връщане на резултат само по задача, която аватарът ти е възложил на Claude",
  "synchron:media.write": "Видеа: правене и качване в твоя Google Drive и YouTube",
});

function noStore(res) {
  res.set("Cache-Control", "no-store");
  res.set("Pragma", "no-cache");
}

function preserveOAuthPopupHandoff(res, request) {
  res.set("Cross-Origin-Opener-Policy", "unsafe-none");
  // The consent form posts to this origin, then redirects to ChatGPT's exact
  // validated OAuth callback. The global form-action 'self' policy blocks that
  // redirect before ChatGPT can exchange the authorization code.
  const callbackOrigin =
    request &&
    (GOOGLE_AGENT_CLIENT_IDS.includes(request.clientId) ||
      isClaudeClientId(request.clientId))
      ? new URL(request.redirectUri).origin
      : null;
  res.set(
    "Content-Security-Policy",
    callbackOrigin
      ? MCP_OAUTH_CONTENT_SECURITY_POLICY.replace(
          `form-action 'self' ${CHATGPT_OAUTH_CALLBACK_ORIGIN}`,
          `form-action 'self' ${CHATGPT_OAUTH_CALLBACK_ORIGIN} ${callbackOrigin}`,
        )
      : MCP_OAUTH_CONTENT_SECURITY_POLICY,
  );
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&#39;");
}

function oauthError(res, error) {
  noStore(res);
  const known = error instanceof McpOAuthError;
  return res.status(known ? error.status : 500).json({
    error: known ? error.code : "server_error",
    error_description: known
      ? error.description
      : "NovariumAI OAuth временно не е достъпен.",
  });
}

// The consent window, when "Разреши" or "Откажи" cannot go on: a page with
// what happened and how to start over. The window has no Back, and a bare
// JSON error there leaves the person with nothing to press.
function consentEnded(res, error) {
  noStore(res);
  const known = error instanceof McpOAuthError;
  return res
    .status(known ? error.status : 500)
    .type("html")
    .send(
      consentEndedPage(
        known ? error.description : "Свързването временно не е достъпно.",
      ),
    );
}

function consentPage(request, identity, consentToken) {
  const fields = {
    consent_token: consentToken,
  };
  const hidden = Object.entries(fields)
    .map(
      ([name, value]) =>
        `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`,
    )
    .join("");
  const rights = request.scopes
    .map(
      (scope) =>
        `<li>${escapeHtml(SCOPE_LABELS[scope] || scope)} <small>(${escapeHtml(scope)})</small></li>`,
    )
    .join("");
  const callbackHost = new URL(request.redirectUri).hostname;
  const clientName = escapeHtml(request.clientName || "ChatGPT");
  return `<!doctype html><html lang="bg"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>NovariumAI OAuth</title><style>body{font-family:system-ui;background:#08111f;color:#eef4ff;display:grid;place-items:center;min-height:100vh;margin:0}.card{max-width:520px;background:#111e31;padding:28px;border-radius:18px}button{font-size:18px;padding:12px 18px;border:0;border-radius:10px;margin-right:8px}.allow{background:#4f8cff;color:white}.deny{background:#26364d;color:white}</style></head><body><main class="card"><h1>Свързване на ${clientName} със NovariumAI</h1><p>Влязъл си като <strong>${escapeHtml(identity.displayName || identity.id)}</strong>.</p><p>Клиент: <strong>${clientName}</strong> · callback: <strong>${escapeHtml(callbackHost)}</strong></p><p>${clientName} иска следните права:</p><ul>${rights}</ul><p>Всяко действие за запис продължава да изисква отделно точно потвърждение.</p><p>Връзката може да се подновява, докато я използваш. Можеш да видиш правата и да спреш достъпа по всяко време от NovariumAI → Разрешения.</p><form method="post" action="/oauth/authorize">${hidden}<button class="allow" name="decision" value="allow" type="submit">Разреши</button><button class="deny" name="decision" value="deny" type="submit">Откажи</button></form></main></body></html>`;
}

function loginRequiredPage() {
  return `<!doctype html><html lang="bg"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Вход в NovariumAI</title></head><body><main><h1>Нужен е вход в NovariumAI</h1><p>Отвори NovariumAI, влез в профила си, после се върни и обнови тази страница.</p><p><a href="/" target="_blank" rel="noopener">Отвори NovariumAI</a></p></main></body></html>`;
}

export function createMcpOAuthRouter({
  oauthRateLimiter = passThrough,
  resolveIdentity = resolveRequestIdentity,
  validateRequest = validateMcpAuthorizationRequest,
} = {}) {
  const router = express.Router();

  router.get("/.well-known/oauth-protected-resource", (req, res) => {
    noStore(res);
    res.json(
      getMcpProtectedResourceMetadata(process.env, { host: req.get("host") }),
    );
  });

  router.get("/.well-known/oauth-protected-resource/mcp", (req, res) => {
    noStore(res);
    res.json(
      getMcpProtectedResourceMetadata(process.env, { host: req.get("host") }),
    );
  });

  router.get("/.well-known/oauth-authorization-server", (_req, res) => {
    noStore(res);
    res.json(getMcpAuthorizationServerMetadata());
  });

  router.get("/oauth/authorize", oauthRateLimiter, async (req, res) => {
    preserveOAuthPopupHandoff(res);
    try {
      const request = await validateRequest(req.query);
      preserveOAuthPopupHandoff(res, request);
      const identity = await resolveIdentity(req, res);
      noStore(res);
      if (!identity)
        return res.status(401).type("html").send(loginRequiredPage());
      const consentToken = createMcpConsentToken(request, identity);
      return res
        .type("html")
        .send(consentPage(request, identity, consentToken));
    } catch (error) {
      // The connector opens this page in a window with no Reload, so the
      // busy page links to the same request.
      if (isPassingSignInFault(error)) {
        const at = req.originalUrl.indexOf("?");
        return sendSignInBusy(res, `/oauth/authorize${at >= 0 ? req.originalUrl.slice(at) : ""}`);
      }
      return oauthError(res, error);
    }
  });

  router.post(
    "/oauth/authorize",
    oauthRateLimiter,
    formParser,
    async (req, res) => {
      preserveOAuthPopupHandoff(res);
      try {
        const identity = await resolveIdentity(req, res);
        if (!identity) {
          throw new McpOAuthError(
            "Нужен е вход в NovariumAI.",
            401,
            "access_denied",
          );
        }
        const request = resolveMcpConsentRequest(
          req.body?.consent_token,
          identity,
        );
        preserveOAuthPopupHandoff(res, request);
        const callback = new URL(request.redirectUri);
        if (req.body?.decision !== "allow") {
          recordMcpAuthorizationRuntimeStatus({
            authorization: "redirected",
            decision: "deny",
          });
          callback.searchParams.set("error", "access_denied");
          callback.searchParams.set("state", request.state);
          noStore(res);
          return res.redirect(callback.href);
        }
        const code = createMcpAuthorizationCode(request, identity);
        recordMcpAuthorizationRuntimeStatus({
          authorization: "redirected",
          decision: "allow",
        });
        callback.searchParams.set("code", code);
        callback.searchParams.set("state", request.state);
        noStore(res);
        return res.redirect(callback.href);
      } catch (error) {
        const passing = isPassingSignInFault(error);
        recordMcpAuthorizationRuntimeStatus({
          authorization: "failed",
          decision: req.body?.decision === "allow" ? "allow" : "deny",
          errorCode:
            error instanceof McpOAuthError
              ? error.code
              : passing
                ? "temporarily_unavailable"
                : "server_error",
        });
        if (passing) {
          // A button that sends the same choice once more: nothing was done
          // before the sign-in check failed, and the consent token stays
          // good for its 10 minutes. The form's page must allow the redirect
          // to the client's callback, which only the token names here. A
          // token that is not ours or has run out could never go through,
          // so that page says to start over instead.
          const consentToken = String(req.body?.consent_token || "");
          const callback = peekMcpConsentCallback(consentToken);
          if (!callback) return sendSignInBusy(res, "", { startOver: true });
          preserveOAuthPopupHandoff(res, callback);
          return sendSignInBusy(res, "", {
            resend: {
              action: "/oauth/authorize",
              fields: {
                consent_token: consentToken,
                decision: req.body?.decision === "allow" ? "allow" : "deny",
              },
            },
          });
        }
        if (wantsPage(req)) return consentEnded(res, error);
        return oauthError(res, error);
      }
    },
  );

  router.post(
    "/oauth/token",
    oauthRateLimiter,
    formParser,
    async (req, res) => {
      try {
        const token = await exchangeMcpToken(req.body || {});
        noStore(res);
        return res.json(token);
      } catch (error) {
        return oauthError(res, error);
      }
    },
  );

  return router;
}
