import assert from "node:assert/strict";
import { normalizeCustomerEmail, customerSignupOutcome, customerAuthError, customerRecoverySession } from "../lib/supabase/customerAuth.js";

assert.equal(normalizeCustomerEmail("  Customer@Example.COM  "), "customer@example.com");
assert.equal(customerSignupOutcome({ user: { identities: [] }, session: null }), "existing-or-hidden");
assert.equal(customerSignupOutcome({ user: { identities: [{ provider: "email" }] }, session: null }), "verification-required");
assert.equal(customerSignupOutcome({ session: { user: { id: "customer" } } }), "signed-in");
assert.match(customerAuthError({ code: "invalid_credentials" }), /Signing up again does not change it/);
assert.match(customerAuthError({ code: "user_already_exists" }), /existing account/);
assert.equal(customerAuthError({ message: "Too many requests" }), "Too many requests");

const session = { user: { id: "recovery-customer" } };
let checks = 0;
const pkceClient = { auth: {
  getSession: async () => ({ data: { session: ++checks > 1 ? session : null }, error: null }),
  exchangeCodeForSession: () => assert.fail("The shared client must own the PKCE exchange"),
} };
assert.equal(await customerRecoverySession(pkceClient, { code: "single-use-code" }), session);
assert.equal(checks, 2);

const verified = [];
const otpClient = { auth: {
  verifyOtp: async input => { verified.push(input); return { error: null }; },
  getSession: async () => ({ data: { session }, error: null }),
} };
await customerRecoverySession(otpClient, { tokenHash: "recovery-hash", type: "recovery" });
assert.deepEqual(verified, [{ token_hash: "recovery-hash", type: "recovery" }]);
await assert.rejects(customerRecoverySession(otpClient, { tokenHash: "signup-hash", type: "signup" }), /password reset link/);
assert.equal(verified.length, 1);
await assert.rejects(customerRecoverySession(otpClient, { error: "Email link is invalid or has expired" }), /expired/);
const noSession = { auth: { getSession: async () => ({ data: { session: null }, error: null }) } };
await assert.rejects(customerRecoverySession(noSession, {}), /Request a new link/);
const verifyFailure = { auth: { verifyOtp: async () => ({ error: new Error("Expired recovery token") }) } };
await assert.rejects(customerRecoverySession(verifyFailure, { tokenHash: "old", type: "recovery" }), /Expired recovery token/);
console.log("PASS: email normalization, duplicate signup handling, sign-in guidance, automatic PKCE recovery, recovery-only OTP verification and expired links");
