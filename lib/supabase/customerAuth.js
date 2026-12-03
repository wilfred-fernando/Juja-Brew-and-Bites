import { getStableSession } from "./session.js";

export function normalizeCustomerEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export function customerSignupOutcome(data) {
  if (data?.session) return "signed-in";
  if (Array.isArray(data?.user?.identities) && data.user.identities.length === 0) {
    return "existing-or-hidden";
  }
  return "verification-required";
}

export function customerAuthError(error) {
  if (error?.code === "invalid_credentials" || /invalid login credentials/i.test(error?.message || "")) {
    return "Email or password is incorrect. If you registered with this email before, use your original password. Signing up again does not change it. Use Forgot password to set a new one.";
  }
  if (error?.code === "user_already_exists") {
    return "Use your existing account to sign in, or choose Forgot password to set a new password. Signing up again does not change your password.";
  }
  return error?.message || "Unable to sign in. Please try again.";
}

// createBrowserClient owns the automatic PKCE/implicit exchange. A second
// exchange consumes an already-used code and can hide a valid recovery session.
export async function customerRecoverySession(supabase, { code, tokenHash, type, error }) {
  if (error) throw new Error(error);
  if (tokenHash) {
    if (type !== "recovery") throw new Error("Please open a password reset link, not an email confirmation link.");
    const { error: verifyError } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "recovery" });
    if (verifyError) throw verifyError;
  }
  const result = await getStableSession(supabase, { attempts: code ? 12 : 1, delayMs: 250 });
  if (result.error) throw result.error;
  if (!result.session) {
    throw new Error("This reset link is expired or could not sign you in. Request a new link below. Open it in the same browser where you requested it.");
  }
  return result.session;
}
