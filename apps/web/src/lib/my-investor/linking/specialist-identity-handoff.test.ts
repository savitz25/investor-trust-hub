import assert from "node:assert/strict";
import { createHash, createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "vitest";

import {
  ASK_MY_TRUSTHUB_URL,
  HANDOFF_ERROR_COPY,
  handoffErrorCopy,
} from "./handoff-error-copy";
import { completeProductionSpecialistConsume } from "./specialist-identity-complete";
import {
  ASK_HANDOFF_ORIGIN,
  ASK_MINT_URL,
  HANDOFF_NONCE_COOKIE,
  arriveSpecialistHandoff,
  beginSpecialistHandoff,
  handoffNonceHash,
} from "./specialist-identity-handoff";
import {
  PRODUCTION_ASK_ISSUER,
  PRODUCTION_INVESTOR_AUDIENCE,
  redeemProductionSpecialistAssertion,
  type ProductionConsumePorts,
} from "./specialist-identity-production";
import type { ConsumeSessionIssuePorts } from "./specialist-identity-session";

const NOW = 1_700_000_000_000;
const COOKIE = "cookie-value";
const INVESTOR_USER = "11111111-1111-4111-8111-111111111111";
const AUTH_COOKIE_NAME = "sb-ghjhcxfirxnszfnymdxb-auth-token";

function pair() {
  const generated = generateKeyPairSync("ed25519");
  return {
    privatePkcs8: generated.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    publicSpki: generated.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}

function nonceHash(cookie: string): string {
  return createHash("sha256").update(cookie).digest("hex");
}

function signed(publicSpki: string, privatePkcs8: string, overrides: Record<string, unknown> = {}) {
  const claims = {
    aud: PRODUCTION_INVESTOR_AUDIENCE,
    centralExp: NOW + 60 * 60 * 1000,
    contract: "mth-specialist-identity/1",
    email: "person@example.com",
    emailVerified: true,
    exp: NOW + 60_000,
    iat: NOW,
    iss: PRODUCTION_ASK_ISSUER,
    jti: "jti-real",
    keyId: "mth-specialist-identity/1",
    nonceHash: nonceHash(COOKIE),
    purpose: "investor.workspace:continue",
    sub: "ask-subject",
    unlink: false,
    ...overrides,
  };
  const body = JSON.stringify(claims);
  const key = createPrivateKey({
    key: Buffer.from(privatePkcs8, "base64"),
    format: "der",
    type: "pkcs8",
  });
  return {
    assertion: body,
    signature: sign(null, Buffer.from(body), key).toString("base64"),
    nonceCookie: COOKIE,
  };
}

function ports(seed?: {
  tombstone?: "clear" | "replay" | "error";
  link?: "clear" | "absent" | "revoked" | "error";
  email?: "absent" | "exists" | "error";
  provision?: "ready" | "revoked" | "email_exists" | "error";
}): ProductionConsumePorts & { seen: string[]; provisionCalls: number; emailCalls: number } {
  const seen: string[] = [];
  let provisionCalls = 0;
  let emailCalls = 0;
  let linked = seed?.link !== "absent";
  return {
    seen,
    get provisionCalls() {
      return provisionCalls;
    },
    get emailCalls() {
      return emailCalls;
    },
    async tombstoneDecision() {
      return seed?.tombstone ?? "clear";
    },
    async linkRevocation() {
      if (seed?.link === "revoked" || seed?.link === "error") return seed.link;
      return linked ? "clear" : "absent";
    },
    async matchingInvestorAccount() {
      emailCalls += 1;
      return seed?.email ?? "absent";
    },
    async provisionFirstAccount() {
      provisionCalls += 1;
      const outcome = seed?.provision ?? "ready";
      if (outcome === "ready") linked = true;
      return outcome;
    },
    async consumeJti(_askSub: string, jti: string) {
      if (seen.includes(jti)) return "replay";
      seen.push(jti);
      return "new";
    },
  };
}

function enabled(publicSpki: string) {
  return {
    INVESTOR_SPECIALIST_HANDOFF_ENABLED: "true",
    MTH_SPECIALIST_IDENTITY_VERIFY_KEY: publicSpki,
  };
}

function sessionPorts(): ConsumeSessionIssuePorts {
  return {
    async loadActiveLink() {
      return {
        ok: true,
        link: {
          investorUserId: INVESTOR_USER,
          sessionGeneration: 0,
          appMetadata: { session_generation: 0 },
        },
      };
    },
    async writeAppMetadata() {
      return "ok";
    },
    async mintAndVerify(input) {
      return {
        ok: true,
        cookies: [{ name: AUTH_COOKIE_NAME, value: "signed-jwt" }],
        userId: input.investorUserId,
        sessionGeneration: input.sessionGeneration,
      };
    },
  };
}

function nonceCleared(cookies: Array<{ name: string; value: string; options?: Record<string, unknown> }>) {
  const cleared = cookies.find((cookie) => cookie.name === HANDOFF_NONCE_COOKIE);
  assert.equal(cleared?.value, "");
  assert.equal(cleared?.options?.maxAge, 0);
  assert.equal(cleared?.options?.path, "/");
  assert.equal(cleared?.options?.httpOnly, true);
  assert.equal(cleared?.options?.secure, true);
  assert.equal(cleared?.options?.sameSite, "none");
  assert.equal(cleared?.options?.domain, undefined);
}

function arriveRequest(input: {
  assertion: string;
  signature: string;
  nonce: string;
  cookie?: string | null;
  origin?: string | null;
}) {
  const body = new URLSearchParams({
    assertion: input.assertion,
    signature: input.signature,
    nonce: input.nonce,
  });
  const headers = new Headers({
    "content-type": "application/x-www-form-urlencoded",
  });
  if (input.origin !== null) headers.set("origin", input.origin ?? ASK_HANDOFF_ORIGIN);
  if (input.cookie) headers.set("cookie", `${HANDOFF_NONCE_COOKIE}=${input.cookie}`);
  return new Request("https://www.investortrusthub.com/api/specialist-identity/arrive", {
    method: "POST",
    headers,
    body,
  });
}

test("begin refuses a disabled flag and otherwise sets a hashed nonce cookie", () => {
  const disabled = beginSpecialistHandoff({
    requestUrl: "https://www.investortrusthub.com/api/specialist-identity/begin?return=ask",
    env: {},
    nonce: "should-not-be-used",
  });
  assert.equal(disabled.status, 303);
  assert.match(disabled.location, /\/my-investor-trust-hub\/handoff-error\?reason=linking_disabled/);
  assert.equal(disabled.cookies.length, 0);
  assert.equal(disabled.headers["Cache-Control"], "no-store");
  assert.equal(disabled.headers["Referrer-Policy"], "no-referrer");

  const keys = pair();
  const nonce = "handoff-nonce-value-for-begin-test-0001";
  const started = beginSpecialistHandoff({
    requestUrl: "https://www.investortrusthub.com/api/specialist-identity/begin?return=ask",
    env: { INVESTOR_SPECIALIST_HANDOFF_ENABLED: "true", MTH_SPECIALIST_IDENTITY_VERIFY_KEY: keys.publicSpki },
    nonce,
  });
  assert.equal(started.status, 303);
  const mint = new URL(started.location);
  assert.equal(`${mint.origin}${mint.pathname}`, ASK_MINT_URL);
  assert.equal(mint.searchParams.get("hub"), "investor");
  assert.equal(mint.searchParams.get("nonce"), nonce);
  assert.equal(started.cookies.length, 1);
  assert.equal(started.cookies[0]?.name, HANDOFF_NONCE_COOKIE);
  assert.equal(started.cookies[0]?.value, handoffNonceHash(nonce));
  assert.notEqual(started.cookies[0]?.value, nonce);
  assert.equal(started.cookies[0]?.options?.httpOnly, true);
  assert.equal(started.cookies[0]?.options?.secure, true);
  assert.equal(started.cookies[0]?.options?.sameSite, "none");
  assert.equal(started.cookies[0]?.options?.path, "/");
  assert.equal(started.cookies[0]?.options?.maxAge, 120);
  assert.equal(started.cookies[0]?.options?.domain, undefined);
  assert.equal(started.headers["Cache-Control"], "no-store");
  assert.equal(started.headers["Referrer-Policy"], "no-referrer");
  const generated = beginSpecialistHandoff({
    requestUrl: "https://www.investortrusthub.com/api/specialist-identity/begin?return=ask",
    env: { INVESTOR_SPECIALIST_HANDOFF_ENABLED: "true", MTH_SPECIALIST_IDENTITY_VERIFY_KEY: keys.publicSpki },
  });
  const generatedNonce = new URL(generated.location).searchParams.get("nonce") ?? "";
  assert.equal(Buffer.from(generatedNonce, "base64url").length, 32);
  assert.equal(generated.cookies[0]?.value, handoffNonceHash(generatedNonce));
});

test("begin refuses a missing, empty, or invalid verify key without setting the nonce cookie", () => {
  const requestUrl = "https://www.investortrusthub.com/api/specialist-identity/begin?return=ask";
  for (const env of [
    { INVESTOR_SPECIALIST_HANDOFF_ENABLED: "true" },
    { INVESTOR_SPECIALIST_HANDOFF_ENABLED: "true", MTH_SPECIALIST_IDENTITY_VERIFY_KEY: "" },
    { INVESTOR_SPECIALIST_HANDOFF_ENABLED: "true", MTH_SPECIALIST_IDENTITY_VERIFY_KEY: "   " },
    { INVESTOR_SPECIALIST_HANDOFF_ENABLED: "true", MTH_SPECIALIST_IDENTITY_VERIFY_KEY: "not-a-key" },
  ]) {
    const refused = beginSpecialistHandoff({
      requestUrl,
      env,
      nonce: "should-not-be-used",
    });
    assert.equal(refused.status, 303);
    assert.match(refused.location, /\/my-investor-trust-hub\/handoff-error\?reason=linking_unconfigured/);
    assert.equal(refused.cookies.length, 0);
    assert.equal(refused.headers["Cache-Control"], "no-store");
    assert.equal(refused.headers["Referrer-Policy"], "no-referrer");
  }
});

test("arrive success sets a session and redirects to /my-investor-trust-hub", async () => {
  const keys = pair();
  const env = enabled(keys.publicSpki);
  const assertion = signed(keys.publicSpki, keys.privatePkcs8, {
    jti: "jti-arrive-ok",
    nonceHash: handoffNonceHash(COOKIE),
  });
  const result = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: assertion.assertion,
      signature: assertion.signature,
      nonce: COOKIE,
      cookie: handoffNonceHash(COOKIE),
    }),
    env,
    consumePorts: ports(),
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(result.status, 303);
  assert.equal(new URL(result.location).pathname, "/my-investor-trust-hub");
  assert.equal(result.reason, null);
  nonceCleared(result.cookies);
  assert.equal(
    result.cookies.some((cookie) => cookie.name === AUTH_COOKIE_NAME && cookie.value === "signed-jwt"),
    true,
  );
  assert.equal(result.headers["Cache-Control"], "no-store");
  assert.equal(result.headers["Referrer-Policy"], "no-referrer");
});

test("arrive refuses missing cookie, nonce mismatch, origin, expiry, replay, audience, revoked, disabled, and proof_required", async () => {
  const keys = pair();
  const env = enabled(keys.publicSpki);
  const base = signed(keys.publicSpki, keys.privatePkcs8, {
    jti: "jti-arrive-base",
    nonceHash: handoffNonceHash(COOKIE),
  });

  const missingCookie = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: base.assertion,
      signature: base.signature,
      nonce: COOKIE,
    }),
    env,
    consumePorts: ports(),
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(missingCookie.reason, "cookie_missing");
  assert.match(missingCookie.location, /reason=cookie_missing/);
  nonceCleared(missingCookie.cookies);
  assert.equal(missingCookie.cookies.some((cookie) => cookie.name.startsWith("sb-")), false);

  const cookieMismatch = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: base.assertion,
      signature: base.signature,
      nonce: COOKIE,
      cookie: handoffNonceHash("other-nonce"),
    }),
    env,
    consumePorts: ports(),
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(cookieMismatch.reason, "cookie_mismatch");
  nonceCleared(cookieMismatch.cookies);

  const assertionMismatch = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: signed(keys.publicSpki, keys.privatePkcs8, {
        jti: "jti-arrive-nonce",
        nonceHash: handoffNonceHash("different-nonce"),
      }).assertion,
      signature: signed(keys.publicSpki, keys.privatePkcs8, {
        jti: "jti-arrive-nonce",
        nonceHash: handoffNonceHash("different-nonce"),
      }).signature,
      nonce: COOKIE,
      cookie: handoffNonceHash(COOKIE),
    }),
    env,
    consumePorts: ports(),
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(assertionMismatch.reason, "browser_mismatch");
  nonceCleared(assertionMismatch.cookies);

  const wrongOrigin = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: base.assertion,
      signature: base.signature,
      nonce: COOKIE,
      cookie: handoffNonceHash(COOKIE),
      origin: "https://evil.example",
    }),
    env,
    consumePorts: ports(),
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(wrongOrigin.reason, "origin_rejected");
  nonceCleared(wrongOrigin.cookies);

  const nullOrigin = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: base.assertion,
      signature: base.signature,
      nonce: COOKIE,
      cookie: handoffNonceHash(COOKIE),
      origin: "null",
    }),
    env,
    consumePorts: ports(),
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(nullOrigin.reason, "origin_rejected");
  nonceCleared(nullOrigin.cookies);

  const missingOrigin = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: base.assertion,
      signature: base.signature,
      nonce: COOKIE,
      cookie: handoffNonceHash(COOKIE),
      origin: null,
    }),
    env,
    consumePorts: ports(),
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(missingOrigin.reason, "origin_rejected");
  nonceCleared(missingOrigin.cookies);

  const expiredAssertion = signed(keys.publicSpki, keys.privatePkcs8, {
    jti: "jti-arrive-expired",
    nonceHash: handoffNonceHash(COOKIE),
    exp: NOW - 120_000,
    iat: NOW - 180_000,
    centralExp: NOW - 60_000,
  });
  const expired = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: expiredAssertion.assertion,
      signature: expiredAssertion.signature,
      nonce: COOKIE,
      cookie: handoffNonceHash(COOKIE),
    }),
    env,
    consumePorts: ports(),
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(expired.reason, "expired");
  nonceCleared(expired.cookies);

  const replayStore = ports();
  const replayAssertion = signed(keys.publicSpki, keys.privatePkcs8, {
    jti: "jti-arrive-replay",
    nonceHash: handoffNonceHash(COOKIE),
  });
  const first = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: replayAssertion.assertion,
      signature: replayAssertion.signature,
      nonce: COOKIE,
      cookie: handoffNonceHash(COOKIE),
    }),
    env,
    consumePorts: replayStore,
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(first.reason, null);
  const replay = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: replayAssertion.assertion,
      signature: replayAssertion.signature,
      nonce: COOKIE,
      cookie: handoffNonceHash(COOKIE),
    }),
    env,
    consumePorts: replayStore,
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(replay.reason, "replayed");
  nonceCleared(replay.cookies);

  const badSignature = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: base.assertion,
      signature: `${base.signature.slice(0, -2)}aa`,
      nonce: COOKIE,
      cookie: handoffNonceHash(COOKIE),
    }),
    env,
    consumePorts: ports(),
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(badSignature.reason, "signature_rejected");
  nonceCleared(badSignature.cookies);

  const wrongAudienceAssertion = signed(keys.publicSpki, keys.privatePkcs8, {
    jti: "jti-arrive-aud",
    nonceHash: handoffNonceHash(COOKIE),
    aud: "https://www.movetrusthub.com",
  });
  const wrongAudience = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: wrongAudienceAssertion.assertion,
      signature: wrongAudienceAssertion.signature,
      nonce: COOKIE,
      cookie: handoffNonceHash(COOKIE),
    }),
    env,
    consumePorts: ports(),
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(wrongAudience.reason, "audience_rejected");
  nonceCleared(wrongAudience.cookies);

  const revokedAssertion = signed(keys.publicSpki, keys.privatePkcs8, {
    jti: "jti-arrive-revoked",
    nonceHash: handoffNonceHash(COOKIE),
    sub: "revoked-subject",
  });
  const revoked = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: revokedAssertion.assertion,
      signature: revokedAssertion.signature,
      nonce: COOKIE,
      cookie: handoffNonceHash(COOKIE),
    }),
    env,
    consumePorts: ports({ link: "revoked" }),
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(revoked.reason, "revoked");
  nonceCleared(revoked.cookies);

  const disabled = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: base.assertion,
      signature: base.signature,
      nonce: COOKIE,
      cookie: handoffNonceHash(COOKIE),
    }),
    env: { MTH_SPECIALIST_IDENTITY_VERIFY_KEY: keys.publicSpki },
    consumePorts: ports(),
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(disabled.reason, "linking_disabled");
  nonceCleared(disabled.cookies);

  const proofStore = ports({ link: "absent", email: "exists" });
  const proofAssertion = signed(keys.publicSpki, keys.privatePkcs8, {
    jti: "jti-arrive-proof",
    nonceHash: handoffNonceHash(COOKIE),
    sub: "ask-email-arrive",
    email: "taken@example.com",
  });
  const proof = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: proofAssertion.assertion,
      signature: proofAssertion.signature,
      nonce: COOKIE,
      cookie: handoffNonceHash(COOKIE),
    }),
    env,
    consumePorts: proofStore,
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(proof.reason, "proof_required");
  nonceCleared(proof.cookies);
  assert.equal(proofStore.provisionCalls, 0);
  assert.deepEqual(proofStore.seen, []);
  assert.equal(proof.cookies.some((cookie) => cookie.name.startsWith("sb-")), false);

  const conflictStore = ports({ link: "absent", email: "absent", provision: "email_exists" });
  const conflictAssertion = signed(keys.publicSpki, keys.privatePkcs8, {
    jti: "jti-arrive-conflict",
    nonceHash: handoffNonceHash(COOKIE),
    sub: "ask-email-conflict",
    email: "taken@example.com",
  });
  const conflict = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: conflictAssertion.assertion,
      signature: conflictAssertion.signature,
      nonce: COOKIE,
      cookie: handoffNonceHash(COOKIE),
    }),
    env,
    consumePorts: conflictStore,
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(conflict.reason, "proof_required");
  nonceCleared(conflict.cookies);
  assert.equal(conflictStore.provisionCalls, 1);
  assert.deepEqual(conflictStore.seen, []);
  assert.equal(conflict.cookies.some((cookie) => cookie.name.startsWith("sb-")), false);
});

test("arrive origin override is ignored in production and consume JSON redeem stays unchanged", async () => {
  const keys = pair();
  const env = enabled(keys.publicSpki);
  const assertion = signed(keys.publicSpki, keys.privatePkcs8, {
    jti: "jti-consume-unchanged",
    nonceHash: handoffNonceHash(COOKIE),
  });
  const consumed = await redeemProductionSpecialistAssertion(assertion, env, ports(), NOW);
  assert.equal(consumed.status, 200);
  assert.equal(consumed.body.ok, true);
  assert.equal(consumed.body.redeemed, true);
  assert.equal(consumed.body.askSub, "ask-subject");

  const blocked = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: assertion.assertion,
      signature: assertion.signature,
      nonce: COOKIE,
      cookie: handoffNonceHash(COOKIE),
      origin: "https://preview.example",
    }),
    env: {
      ...env,
      NODE_ENV: "production",
      INVESTOR_SPECIALIST_HANDOFF_TEST_ORIGIN: "https://preview.example",
    },
    consumePorts: ports(),
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(blocked.reason, "origin_rejected");
  nonceCleared(blocked.cookies);

  const allowed = await arriveSpecialistHandoff({
    request: arriveRequest({
      assertion: signed(keys.publicSpki, keys.privatePkcs8, {
        jti: "jti-origin-override",
        nonceHash: handoffNonceHash(COOKIE),
      }).assertion,
      signature: signed(keys.publicSpki, keys.privatePkcs8, {
        jti: "jti-origin-override",
        nonceHash: handoffNonceHash(COOKIE),
      }).signature,
      nonce: COOKIE,
      cookie: handoffNonceHash(COOKIE),
      origin: "https://preview.example",
    }),
    env: {
      ...env,
      NODE_ENV: "test",
      INVESTOR_SPECIALIST_HANDOFF_TEST_ORIGIN: "https://preview.example",
    },
    consumePorts: ports(),
    sessionPorts: sessionPorts(),
    nowMs: NOW,
  });
  assert.equal(allowed.reason, null);

  const consumeRoute = readFileSync(new URL("../../../app/api/specialist-identity/consume/route.ts", import.meta.url), "utf8");
  const beginRoute = readFileSync(new URL("../../../app/api/specialist-identity/begin/route.ts", import.meta.url), "utf8");
  const arriveRoute = readFileSync(new URL("../../../app/api/specialist-identity/arrive/route.ts", import.meta.url), "utf8");
  const errorPage = readFileSync(new URL("../../../app/my-investor-trust-hub/handoff-error/page.tsx", import.meta.url), "utf8");
  assert.equal(consumeRoute.includes("request.json()"), true);
  assert.equal(consumeRoute.includes("NextResponse.json"), true);
  assert.equal(beginRoute.includes("beginSpecialistHandoff"), true);
  assert.equal(arriveRoute.includes("arriveSpecialistHandoff"), true);
  assert.equal(errorPage.includes("ASK_MY_TRUSTHUB_URL"), true);
  assert.equal(errorPage.includes("/my-investor-trust-hub"), true);
  assert.equal(errorPage.includes("Open My TrustHub on Ask Trust Hub"), true);
  assert.equal(errorPage.includes("Sign in to Investor Trust Hub"), true);
  const middleware = readFileSync(new URL("../../../middleware.ts", import.meta.url), "utf8");
  assert.match(middleware, /api\/specialist-identity\(\?:\/\|\$\)/);
  const nextConfig = readFileSync(new URL("../../../../next.config.ts", import.meta.url), "utf8");
  assert.equal(nextConfig.includes("/api/specialist-identity/:path*"), true);
  assert.equal(nextConfig.includes("no-referrer"), true);
});

function setCookieHeaders(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  const single = response.headers.get("set-cookie");
  return single ? [single] : [];
}

function assertNonceSetCookie(header: string, value: string, maxAge: number) {
  assert.match(header, new RegExp(`^${HANDOFF_NONCE_COOKIE}=${value}(?:;|$)`));
  assert.match(header, /(?:^|; )Path=\/(?:;|$)/);
  assert.match(header, /(?:^|; )HttpOnly(?:;|$)/);
  assert.match(header, /(?:^|; )Secure(?:;|$)/);
  assert.match(header, /(?:^|; )SameSite=None(?:;|$)/i);
  assert.match(header, new RegExp(`(?:^|; )Max-Age=${maxAge}(?:;|$)`));
  assert.equal(/Domain=/i.test(header), false);
  assert.equal(/SameSite=Lax/i.test(header), false);
}

test("begin and arrive routes emit exact nonce Set-Cookie attributes including the clearing cookie", async () => {
  const previousFlag = process.env.INVESTOR_SPECIALIST_HANDOFF_ENABLED;
  const previousKey = process.env.MTH_SPECIALIST_IDENTITY_VERIFY_KEY;
  process.env.INVESTOR_SPECIALIST_HANDOFF_ENABLED = "true";
  process.env.MTH_SPECIALIST_IDENTITY_VERIFY_KEY = pair().publicSpki;
  try {
    const { GET } = await import("../../../app/api/specialist-identity/begin/route");
    const begin = await GET(new Request("https://www.investortrusthub.com/api/specialist-identity/begin?return=ask"));
    assert.equal(begin.status, 303);
    const nonce = new URL(begin.headers.get("location") ?? "").searchParams.get("nonce") ?? "";
    const beginCookies = setCookieHeaders(begin);
    assert.equal(beginCookies.length, 1);
    assertNonceSetCookie(beginCookies[0] ?? "", handoffNonceHash(nonce), 120);

    const { POST } = await import("../../../app/api/specialist-identity/arrive/route");
    const arrive = await POST(
      new Request("https://www.investortrusthub.com/api/specialist-identity/arrive", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "assertion=x&nonce=y&signature=z",
      }),
    );
    assert.equal(arrive.status, 303);
    assert.match(arrive.headers.get("location") ?? "", /reason=origin_rejected/);
    const clearCookies = setCookieHeaders(arrive).filter((header) => header.startsWith(`${HANDOFF_NONCE_COOKIE}=`));
    assert.equal(clearCookies.length, 1);
    assertNonceSetCookie(clearCookies[0] ?? "", "", 0);
  } finally {
    if (previousFlag === undefined) delete process.env.INVESTOR_SPECIALIST_HANDOFF_ENABLED;
    else process.env.INVESTOR_SPECIALIST_HANDOFF_ENABLED = previousFlag;
    if (previousKey === undefined) delete process.env.MTH_SPECIALIST_IDENTITY_VERIFY_KEY;
    else process.env.MTH_SPECIALIST_IDENTITY_VERIFY_KEY = previousKey;
  }
});

test("handoff error copy restarts cookie and expiry failures from Ask and hides internal terms", () => {
  const restartReasons = ["cookie_missing", "cookie_mismatch", "expired", "browser_mismatch"];
  for (const reason of restartReasons) {
    const copy = handoffErrorCopy(reason);
    assert.match(copy.body, /Start again from Ask Trust Hub's My TrustHub menu/);
    assert.equal(copy.body.includes("Start again from Investor"), false);
    assert.equal(/nonce|cookie|assertion|signature/i.test(`${copy.title} ${copy.body}`), false);
  }
  for (const [reason, copy] of Object.entries(HANDOFF_ERROR_COPY)) {
    assert.equal(/nonce|cookie/i.test(`${copy.title} ${copy.body}`), false, reason);
    assert.equal(/assertion|signature/i.test(`${copy.title} ${copy.body}`), false, reason);
  }
  const fallback = handoffErrorCopy("unknown");
  assert.equal(fallback.title, "Ask sign-in did not finish");
  assert.equal(/nonce|cookie|assertion|signature/i.test(`${fallback.title} ${fallback.body}`), false);
  for (const reason of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
    const copy = handoffErrorCopy(reason);
    assert.equal(copy.title, fallback.title, reason);
    assert.equal(copy.body, fallback.body, reason);
    assert.equal(typeof copy.title, "string", reason);
    assert.equal(typeof copy.body, "string", reason);
    assert.equal(copy.title.length > 0, true, reason);
    assert.equal(copy.body.length > 0, true, reason);
  }
  assert.equal(ASK_MY_TRUSTHUB_URL, "https://www.asktrusthub.com/my");
  const page = readFileSync(new URL("../../../app/my-investor-trust-hub/handoff-error/page.tsx", import.meta.url), "utf8");
  const askLink = page.indexOf("ASK_MY_TRUSTHUB_URL");
  const investorLink = page.indexOf("Sign in to Investor Trust Hub");
  assert.equal(askLink >= 0 && investorLink > askLink, true);
  assert.equal(page.includes("Open My TrustHub on Ask Trust Hub"), true);
});

test("arrive success attaches the consume session cookies and clears the nonce cookie", async () => {
  const generated = generateKeyPairSync("ed25519");
  const privatePkcs8 = generated.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  const publicSpki = generated.publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const now = 1_700_000_000_000;
  const nonce = "cookie-value";
  const claims = {
    aud: PRODUCTION_INVESTOR_AUDIENCE,
    centralExp: now + 60 * 60 * 1000,
    contract: "mth-specialist-identity/1",
    email: "person@example.com",
    emailVerified: true,
    exp: now + 60_000,
    iat: now,
    iss: PRODUCTION_ASK_ISSUER,
    jti: "jti-arrive-session",
    keyId: "mth-specialist-identity/1",
    nonceHash: createHash("sha256").update(nonce).digest("hex"),
    purpose: "investor.workspace:continue",
    sub: "ask-subject",
    unlink: false,
  };
  const assertion = JSON.stringify(claims);
  const key = createPrivateKey({ key: Buffer.from(privatePkcs8, "base64"), format: "der", type: "pkcs8" });
  const signature = sign(null, Buffer.from(assertion), key).toString("base64");
  const body = new URLSearchParams({ assertion, signature, nonce });
  const request = new Request("https://www.investortrusthub.com/api/specialist-identity/arrive", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: ASK_HANDOFF_ORIGIN,
      cookie: `${HANDOFF_NONCE_COOKIE}=${handoffNonceHash(nonce)}; ${AUTH_COOKIE_NAME}=account-a`,
    },
    body,
  });
  const consumePorts = {
    async tombstoneDecision() {
      return "clear" as const;
    },
    async linkRevocation() {
      return "clear" as const;
    },
    async matchingInvestorAccount() {
      return "absent" as const;
    },
    async provisionFirstAccount() {
      return "ready" as const;
    },
    async consumeJti() {
      return "new" as const;
    },
  };
  const arrived = await arriveSpecialistHandoff({
    request,
    env: {
      INVESTOR_SPECIALIST_HANDOFF_ENABLED: "true",
      MTH_SPECIALIST_IDENTITY_VERIFY_KEY: publicSpki,
    },
    consumePorts,
    sessionPorts: sessionPorts(),
    nowMs: now,
  });
  assert.equal(arrived.reason, null);
  assert.equal(new URL(arrived.location).pathname, "/my-investor-trust-hub");
  assert.equal(arrived.cookies.some((cookie) => cookie.name === AUTH_COOKIE_NAME && cookie.value === "signed-jwt"), true);
  const cleared = arrived.cookies.find((cookie) => cookie.name === HANDOFF_NONCE_COOKIE);
  assert.equal(cleared?.options?.maxAge, 0);

  const completed = await completeProductionSpecialistConsume({
    body: { assertion, signature, nonceCookie: nonce },
    env: {
      INVESTOR_SPECIALIST_HANDOFF_ENABLED: "true",
      MTH_SPECIALIST_IDENTITY_VERIFY_KEY: publicSpki,
    },
    cookieHeader: `${AUTH_COOKIE_NAME}=account-a`,
    consumePorts: {
      ...consumePorts,
      async consumeJti() {
        return "new" as const;
      },
    },
    sessionPorts: sessionPorts(),
    nowMs: now,
  });
  assert.equal(completed.status, 200);
  assert.equal(completed.body.ok, true);
  assert.equal(completed.cookies.some((cookie) => cookie.name === AUTH_COOKIE_NAME), true);

  const failed = await arriveSpecialistHandoff({
    request: new Request("https://www.investortrusthub.com/api/specialist-identity/arrive", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: ASK_HANDOFF_ORIGIN,
      },
      body: new URLSearchParams({ assertion, signature, nonce }),
    }),
    env: {
      INVESTOR_SPECIALIST_HANDOFF_ENABLED: "true",
      MTH_SPECIALIST_IDENTITY_VERIFY_KEY: publicSpki,
    },
    consumePorts,
    sessionPorts: sessionPorts(),
    nowMs: now,
  });
  assert.equal(failed.reason, "cookie_missing");
  assert.equal(failed.cookies.some((cookie) => cookie.name === AUTH_COOKIE_NAME), false);
  assert.equal(failed.cookies.find((cookie) => cookie.name === HANDOFF_NONCE_COOKIE)?.options?.maxAge, 0);

  const arriveRoute = readFileSync(new URL("../../../app/api/specialist-identity/arrive/route.ts", import.meta.url), "utf8");
  assert.equal(arriveRoute.includes("arriveSpecialistHandoff"), true);
  assert.equal(arriveRoute.includes("NextResponse.redirect"), true);
});

test("consume JSON route keeps the original success body, error codes, and response shape", async () => {
  const previous = {
    flag: process.env.INVESTOR_SPECIALIST_HANDOFF_ENABLED,
    key: process.env.MTH_SPECIALIST_IDENTITY_VERIFY_KEY,
    vercel: process.env.VERCEL_ENV,
    synthetic: process.env.MTH_SPECIALIST_IDENTITY_SYNTHETIC,
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    serverUrl: process.env.SUPABASE_URL,
    service: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
  const generated = generateKeyPairSync("ed25519");
  const privatePkcs8 = generated.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  const publicSpki = generated.publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const now = Date.now();
  const nonce = "cookie-value";
  const claims = {
    aud: PRODUCTION_INVESTOR_AUDIENCE,
    centralExp: now + 60 * 60 * 1000,
    contract: "mth-specialist-identity/1",
    email: "person@example.com",
    emailVerified: true,
    exp: now + 60_000,
    iat: now,
    iss: PRODUCTION_ASK_ISSUER,
    jti: "jti-consume-json",
    keyId: "mth-specialist-identity/1",
    nonceHash: createHash("sha256").update(nonce).digest("hex"),
    purpose: "investor.workspace:continue",
    sub: "ask-subject",
    unlink: false,
  };
  const assertion = JSON.stringify(claims);
  const key = createPrivateKey({ key: Buffer.from(privatePkcs8, "base64"), format: "der", type: "pkcs8" });
  const signature = sign(null, Buffer.from(assertion), key).toString("base64");
  const consumePorts = {
    async tombstoneDecision() {
      return "clear" as const;
    },
    async linkRevocation() {
      return "clear" as const;
    },
    async matchingInvestorAccount() {
      return "absent" as const;
    },
    async provisionFirstAccount() {
      return "ready" as const;
    },
    async consumeJti() {
      return "new" as const;
    },
  };

  try {
    delete process.env.MTH_SPECIALIST_IDENTITY_SYNTHETIC;
    process.env.VERCEL_ENV = "preview";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://ghjhcxfirxnszfnymdxb.supabase.co";
    process.env.SUPABASE_URL = "https://ghjhcxfirxnszfnymdxb.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
    delete process.env.INVESTOR_SPECIALIST_HANDOFF_ENABLED;
    delete process.env.MTH_SPECIALIST_IDENTITY_VERIFY_KEY;
    const { POST } = await import("../../../app/api/specialist-identity/consume/route");

    const disabled = await POST(
      new Request("https://www.investortrusthub.com/api/specialist-identity/consume", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ assertion, signature, nonceCookie: nonce }),
      }),
    );
    assert.equal(disabled.status, 404);
    assert.equal(disabled.headers.get("content-type")?.includes("application/json"), true);
    assert.equal(disabled.headers.get("cache-control"), "no-store");
    assert.deepEqual(await disabled.json(), { ok: false, reason: "linking_disabled" });

    process.env.INVESTOR_SPECIALIST_HANDOFF_ENABLED = "true";
    const missingKey = await POST(
      new Request("https://www.investortrusthub.com/api/specialist-identity/consume", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ assertion, signature, nonceCookie: nonce }),
      }),
    );
    assert.equal(missingKey.status, 503);
    assert.deepEqual(await missingKey.json(), { ok: false, reason: "linking_unconfigured" });

    process.env.MTH_SPECIALIST_IDENTITY_VERIFY_KEY = "not-a-key";
    const invalidKey = await POST(
      new Request("https://www.investortrusthub.com/api/specialist-identity/consume", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ assertion, signature, nonceCookie: nonce }),
      }),
    );
    assert.equal(invalidKey.status, 503);
    assert.deepEqual(await invalidKey.json(), { ok: false, reason: "linking_unconfigured" });

    process.env.MTH_SPECIALIST_IDENTITY_VERIFY_KEY = publicSpki;
    const rejected = await POST(
      new Request("https://www.investortrusthub.com/api/specialist-identity/consume", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    assert.equal(rejected.status, 400);
    assert.deepEqual(await rejected.json(), { ok: false, reason: "claims_rejected" });

    const env = {
      INVESTOR_SPECIALIST_HANDOFF_ENABLED: "true",
      MTH_SPECIALIST_IDENTITY_VERIFY_KEY: publicSpki,
    };
    const success = await completeProductionSpecialistConsume({
      body: { assertion, signature, nonceCookie: nonce },
      env,
      cookieHeader: null,
      consumePorts,
      sessionPorts: sessionPorts(),
      nowMs: now,
    });
    assert.equal(success.status, 200);
    assert.equal(success.body.ok, true);
    assert.equal(success.body.redeemed, true);
    assert.equal(success.body.askSub, "ask-subject");
    assert.equal(success.body.jti, "jti-consume-json");
    assert.equal(success.body.accountOutcome, "linked");
    assert.equal(typeof success.body.sessionExpiresAt, "number");
    assert.equal(typeof success.body.investorAccessExpiresAt, "number");
    assert.equal(success.cookies.some((cookie) => cookie.name === AUTH_COOKIE_NAME), true);

    const expiredBody = JSON.stringify({
      ...claims,
      jti: "jti-consume-expired",
      exp: now - 120_000,
      iat: now - 180_000,
      centralExp: now - 60_000,
    });
    const expired = await completeProductionSpecialistConsume({
      body: {
        assertion: expiredBody,
        signature: sign(null, Buffer.from(expiredBody), key).toString("base64"),
        nonceCookie: nonce,
      },
      env,
      cookieHeader: null,
      consumePorts,
      sessionPorts: sessionPorts(),
      nowMs: now,
    });
    assert.equal(expired.status, 403);
    assert.deepEqual(expired.body, { ok: false, reason: "expired" });
    assert.deepEqual(expired.cookies, []);

    const replay = await completeProductionSpecialistConsume({
      body: { assertion, signature, nonceCookie: nonce },
      env,
      cookieHeader: null,
      consumePorts: {
        ...consumePorts,
        async consumeJti() {
          return "replay" as const;
        },
      },
      sessionPorts: sessionPorts(),
      nowMs: now,
    });
    assert.equal(replay.status, 401);
    assert.deepEqual(replay.body, { ok: false, reason: "replayed" });

    const revoked = await completeProductionSpecialistConsume({
      body: { assertion, signature, nonceCookie: nonce },
      env,
      cookieHeader: null,
      consumePorts: {
        ...consumePorts,
        async linkRevocation() {
          return "revoked" as const;
        },
      },
      sessionPorts: sessionPorts(),
      nowMs: now,
    });
    assert.equal(revoked.status, 401);
    assert.deepEqual(revoked.body, { ok: false, reason: "revoked" });

    const proof = await completeProductionSpecialistConsume({
      body: { assertion, signature, nonceCookie: nonce },
      env,
      cookieHeader: null,
      consumePorts: {
        ...consumePorts,
        async linkRevocation() {
          return "absent" as const;
        },
        async matchingInvestorAccount() {
          return "exists" as const;
        },
      },
      sessionPorts: sessionPorts(),
      nowMs: now,
    });
    assert.equal(proof.status, 403);
    assert.equal(proof.body.reason, "proof_required");
    assert.equal(proof.body.accountOutcome, "proof_screen");
    assert.equal(proof.body.createsConsumerAccount, false);
    assert.equal(proof.body.emailLookup, "refused");
    assert.deepEqual(proof.cookies, []);

    const route = readFileSync(new URL("../../../app/api/specialist-identity/consume/route.ts", import.meta.url), "utf8");
    assert.equal(route.includes("request.json()"), true);
    assert.equal(route.includes("NextResponse.json"), true);
    assert.equal(route.includes("completeProductionSpecialistConsume"), true);
    assert.match(route, /return json\(completed\.body, completed\.status\)/);
    assert.match(route, /const response = json\(completed\.body, 200\)/);
  } finally {
    if (previous.flag === undefined) delete process.env.INVESTOR_SPECIALIST_HANDOFF_ENABLED;
    else process.env.INVESTOR_SPECIALIST_HANDOFF_ENABLED = previous.flag;
    if (previous.key === undefined) delete process.env.MTH_SPECIALIST_IDENTITY_VERIFY_KEY;
    else process.env.MTH_SPECIALIST_IDENTITY_VERIFY_KEY = previous.key;
    if (previous.vercel === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previous.vercel;
    if (previous.synthetic === undefined) delete process.env.MTH_SPECIALIST_IDENTITY_SYNTHETIC;
    else process.env.MTH_SPECIALIST_IDENTITY_SYNTHETIC = previous.synthetic;
    if (previous.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = previous.url;
    if (previous.serverUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = previous.serverUrl;
    if (previous.service === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = previous.service;
  }
});
