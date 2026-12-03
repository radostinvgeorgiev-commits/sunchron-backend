import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";

process.env.NODE_ENV = "test";
const { default: app } = await import("../server.js");

test("public responses include the required security headers", async () => {
  const response = await request(app).get("/health");

  assert.equal(response.status, 200);
  assert.equal(response.headers["x-powered-by"], undefined);
  assert.equal(response.headers["x-content-type-options"], "nosniff");
  assert.equal(response.headers["x-frame-options"], "DENY");
  assert.equal(
    response.headers["strict-transport-security"],
    "max-age=31536000; includeSubDomains",
  );
  assert.equal(
    response.headers["referrer-policy"],
    "strict-origin-when-cross-origin",
  );
  assert.equal(response.headers["cross-origin-opener-policy"], "same-origin");
  assert.equal(response.headers["cross-origin-resource-policy"], "same-origin");
  assert.match(
    response.headers["permissions-policy"],
    /camera=\(self\).*microphone=\(self\).*payment=\(\)/,
  );

  const csp = response.headers["content-security-policy"];
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.doesNotMatch(csp, /jsdelivr/);
  assert.match(
    csp,
    /style-src 'self' 'unsafe-inline'(;|$)/,
  );
  assert.match(csp, /font-src 'self' data:(;|$)/);
  assert.match(csp, /connect-src 'self'/);
});

test("private unauthorized responses keep the same security boundary", async () => {
  const response = await request(app).get("/memory");

  assert.equal(response.status, 401);
  assert.equal(response.headers["x-frame-options"], "DENY");
  assert.match(
    response.headers["content-security-policy"],
    /frame-ancestors 'none'/,
  );
});

test("only the split browser gateway may frame external HTTPS sites", async () => {
  const [gateway, home, privateRoute] = await Promise.all([
    request(app).get("/web-panel.html"),
    request(app).get("/"),
    request(app).get("/memory"),
  ]);
  assert.equal(gateway.status, 200);
  assert.equal(gateway.headers["x-frame-options"], "SAMEORIGIN");
  assert.match(gateway.headers["content-security-policy"], /frame-src 'self' https:;/);
  assert.match(gateway.headers["content-security-policy"], /frame-ancestors 'self';/);
  assert.match(gateway.text, /sandbox="allow-scripts"/);
  assert.doesNotMatch(gateway.text, /allow-same-origin|allow-top-navigation/);
  assert.equal(home.headers["x-frame-options"], "SAMEORIGIN");
  assert.doesNotMatch(home.headers["content-security-policy"], /frame-src 'self' https:;/);
  assert.equal(privateRoute.headers["x-frame-options"], "DENY");
  assert.match(privateRoute.headers["content-security-policy"], /frame-ancestors 'none';/);
});

test("worldwide TV networking is isolated to the same-origin player document", async () => {
  const [player, home, privateRoute] = await Promise.all([
    request(app).get("/tv-player.html"), request(app).get("/"), request(app).get("/memory"),
  ]);
  assert.equal(player.status, 200);
  assert.equal(player.headers["x-frame-options"], "SAMEORIGIN");
  assert.match(player.headers["content-security-policy"], /frame-ancestors 'self';/u);
  assert.match(player.headers["content-security-policy"], /connect-src https:;/u);
  assert.match(player.headers["content-security-policy"], /media-src blob: https:;/u);
  assert.doesNotMatch(player.headers["content-security-policy"], /script-src[^;]*https:/u);
  for (const response of [home, privateRoute]) assert.doesNotMatch(response.headers["content-security-policy"], /connect-src https:;/u);
});
