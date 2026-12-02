import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  getMcpAuthorizationServerMetadata,
  getMcpProtectedResourceMetadata,
  resolvePublicMcpUrl,
} from "../src/services/mcpOAuthService.js";

function read(relativePath) {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

test("public legal pages keep novariumai.com as canonical domain", () => {
  for (const [file, canonicalPath] of [
    ["../public/privacy.html", "/privacy"],
    ["../public/terms.html", "/terms"],
    ["../public/cookies.html", "/cookies"],
    ["../public/data-deletion.html", "/data-deletion"],
  ]) {
    const html = read(file);
    assert.match(
      html,
      new RegExp(
        `<link\\s+rel="canonical"\\s+href="https://novariumai\\.com${canonicalPath}"`,
        "u",
      ),
    );
    assert.doesNotMatch(html, /cloudaicore\.com/u);
  }
});

test("OAuth metadata and acceptance docs point to novariumai.com", () => {
  const acceptance = read("../docs/CURRENT_PRODUCT_ACCEPTANCE.md");
  assert.match(acceptance, /Canonical site:\s*`https:\/\/novariumai\.com`/u);

  const protectedMetadata = getMcpProtectedResourceMetadata(
    {},
    { host: "novariumai.com" },
  );
  assert.match(protectedMetadata.resource, /^https:\/\/novariumai\.com\/mcp/u);

  const oauthMetadata = getMcpAuthorizationServerMetadata({});
  assert.equal(oauthMetadata.issuer, "https://novariumai.com");
  assert.equal(oauthMetadata.authorization_endpoint, "https://novariumai.com/oauth/authorize");
  assert.equal(oauthMetadata.token_endpoint, "https://novariumai.com/oauth/token");
  assert.equal(resolvePublicMcpUrl({}), "https://novariumai.com/mcp");
});
