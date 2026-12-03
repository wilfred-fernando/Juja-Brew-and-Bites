"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import AuthTurnstile, { isTurnstileEnabled } from "@/components/AuthTurnstile";
import CustomerApkUpdatePrompt from "@/components/CustomerApkUpdatePrompt";
import PasswordField from "@/components/PasswordField";
import { getSupabaseClient } from "@/lib/supabase/client";
import { getStableSession } from "@/lib/supabase/session";
import { normalizeCustomerEmail, customerSignupOutcome, customerAuthError } from "@/lib/supabase/customerAuth";

const supabase = getSupabaseClient();

const LOGO =
  "https://media.base44.com/images/public/69f505cc3d136c1f10ee80e0/9dedf6c22_SIGNAGElightwithkoreanletters3.png";

function customerReturnPath() {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).get("returnTo") === "/gift-certificates"
    ? "/gift-certificates" : "/customer";
}

function customerLoginRedirectUrl() {
  return "https://customer.jujabrewandbites.com/auth/callback";
}

function isEmailConfirmed(user) {
  return Boolean(
    user?.email_confirmed_at ||
      user?.confirmed_at ||
      user?.user_metadata?.email_verified ||
      user?.app_metadata?.email_verified
  );
}

export default function Login() {
  const pathname = usePathname();

  const [mode, setMode] = useState("signin");
  const [form, setForm] = useState({ firstName: "", lastName: "", email: "", birthday: "", contactNumber: "", password: "" });
  const [privacyAccepted, setPrivacyAccepted] = useState(false);
  const [confirmPassword, setConfirmPassword] = useState("");
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const isAdminPortal =
    pathname.includes("/admin") || pathname.includes("/pos");

  // ✅ SESSION CHECK (FIXED)
  useEffect(() => {
    const checkSession = async () => {
      try {
        const { session } = await getStableSession(supabase);

        if (session) {
          
    if (window.location.pathname !== "/customer") {
        window.location.replace(customerReturnPath());
      }
      return;

        }
      } catch (e) {
        console.error("Session check error:", e);
      }

      // ✅ ALWAYS STOP LOADING
      setLoading(false);
    };

    checkSession();
  }, [isAdminPortal]);

  // ✅ LOGIN HANDLER (FIXED)
  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setSuccess("");

    const token = captchaToken.trim();

    if (isTurnstileEnabled() && !token) {
      setError("Please complete the security check.");
      return;
    }

    setLoading(true);

      try {
        const email = normalizeCustomerEmail(form.email);
        if (mode === "signup") {
        const firstName = form.firstName.trim();
        const lastName = form.lastName.trim();
        const fullName = [firstName, lastName].filter(Boolean).join(" ");
        const contactNumber = form.contactNumber.trim();
        const contactDigits = contactNumber.replace(/\D/g, "");
        if (!firstName || !lastName || !form.birthday || !contactNumber) {
          throw new Error("First name, last name, birthday, and contact number are required.");
        }
        if (contactDigits.length < 10 || contactDigits.length > 12) {
          throw new Error("Please enter a valid contact number.");
        }
        if (!privacyAccepted) {
          throw new Error("Please review and accept the Data Privacy consent before creating your account.");
        }
        if (form.password.length < 8) throw new Error("Password must be at least 8 characters.");
        if (form.password !== confirmPassword) throw new Error("Passwords do not match. Please enter the same password in both fields.");

        const { data: signupData, error: authError } = await supabase.auth.signUp({
          email,
          password: form.password,
          options: {
            captchaToken: token,
            data: {
              first_name: firstName,
              last_name: lastName,
              full_name: fullName,
              birthday: form.birthday,
              contact_number: contactNumber,
              privacy_consent: true,
              privacy_consent_version: "2026-08-20",
              privacy_consent_at: new Date().toISOString(),
            },
            emailRedirectTo: customerLoginRedirectUrl(),
          },
        });

        if (authError) throw authError;

        const outcome = customerSignupOutcome(signupData);
        if (outcome === "signed-in") {
          window.location.replace(customerReturnPath());
          return;
        }
        setSuccess(outcome === "existing-or-hidden"
          ? "If this email is already registered, sign in with your original password or use Forgot password. Signing up again does not change it. Otherwise, check your inbox for a verification email."
          : "Check your inbox and spam folder for the verification email. After confirming, sign in with the password you just created. If this email already has an account, signing up again does not change its password.");
        setMode("signin");
        setForm({ firstName: "", lastName: "", email, birthday: "", contactNumber: "", password: "" });
        setConfirmPassword("");
        setPrivacyAccepted(false);
        setCaptchaToken("");
        setCaptchaResetKey((key) => key + 1);
        setLoading(false);
        return;
      }

      const { data, error: authError } = await supabase.auth.signInWithPassword({
        email,
        password: form.password,
        options: { captchaToken: token },
      });

      if (authError) throw authError;

      const { data: freshUserData } = await supabase.auth.getUser();
      const signedInUser = freshUserData?.user || data?.user;

      if (!isEmailConfirmed(signedInUser)) {
        await supabase.auth.signOut();
        throw new Error("Please verify your email before signing in.");
      }

      // ✅ FORCE FULL RELOAD (IMPORTANT)
      if (isAdminPortal) {
        window.location.replace("/admin/pos");
      } else {
        window.location.replace(customerReturnPath());
      }
    } catch (err) {
      setError(customerAuthError(err));
      setCaptchaToken("");
      setCaptchaResetKey((key) => key + 1);
      setLoading(false);
    }
  };

  // ✅ LOADING SCREEN
  if (loading) {
    return (
      <div className="juja-page-bg min-h-screen flex items-center justify-center bg-[#FFF5F7]">
        <CustomerApkUpdatePrompt />
        <div className="animate-spin rounded-full h-10 w-10 border-2 border-slate-200 border-t-[#FC687D]" />
      </div>
    );
  }

  return (
    <div className="juja-page-bg min-h-screen flex flex-col bg-[#FFF5F7]">
      <CustomerApkUpdatePrompt />
      {/* HEADER */}
      <div className="px-6 py-8 flex items-center justify-between max-w-7xl mx-auto w-full">
        <Link href="/">
          <img
            src={LOGO}
            alt="Juja"
            className="h-14 md:h-16 object-contain"
          />
        </Link>

        <Link
          href="https://www.jujabrewandbites.com"
          className="text-[11px] tracking-wider text-slate-500 bg-white px-5 py-2.5 rounded-full border border-slate-200 hover:text-[#FC687D]"
        >
          ← Back to Website
        </Link>
      </div>

      {/* FORM */}
      <div className="flex-1 flex items-center justify-center px-4">
        <div className="w-full max-w-md">

          {/* TITLE */}
          <div className="text-center mb-6">
            <div className="inline-flex items-center gap-2 mb-4 px-4 py-1.5 rounded-full text-[10px] font-normal uppercase tracking-[0.25em] bg-rose-50 text-[#FC687D] border border-rose-100">
              <span className="w-1.5 h-1.5 rounded-full bg-[#FC687D] animate-pulse" />
              {isAdminPortal ? "Admin Access" : "Customer Portal"}
            </div>

            <h1 className="text-2xl font-bold text-slate-800">{mode === "signup" ? "Create Account" : "Welcome Back"}</h1>
          </div>

          {/* CARD */}
          <div data-customer-auth-card className="bg-white rounded-2xl p-6 border border-slate-100">

            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === "signup" && (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      First Name
                    </label>

                    <input
                      type="text"
                      required
                      value={form.firstName}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, firstName: e.target.value }))
                      }
                      className="w-full p-4 bg-slate-50 border border-slate-100 rounded-2xl outline-none focus:border-sky-500/30 transition-all text-slate-700"
                      placeholder="First name"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Last Name
                    </label>

                    <input
                      type="text"
                      required
                      value={form.lastName}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, lastName: e.target.value }))
                      }
                      className="w-full p-4 bg-slate-50 border border-slate-100 rounded-2xl outline-none focus:border-sky-500/30 transition-all text-slate-700"
                      placeholder="Last name"
                    />
                  </div>
                </>
              )}

              {/* EMAIL */}
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Email
                </label>

                <input
                  type="email"
                  required
                  value={form.email}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, email: e.target.value }))
                  }
                  className="w-full p-4 bg-slate-50 border border-slate-100 rounded-2xl outline-none focus:border-sky-500/30 transition-all text-slate-700"
                  placeholder="Email"
                />
              </div>

              {mode === "signup" && (
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Birthday
                  </label>

                  <input
                    type="date"
                    required
                    value={form.birthday}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, birthday: e.target.value }))
                    }
                    className="w-full p-4 bg-slate-50 border border-slate-100 rounded-2xl outline-none focus:border-sky-500/30 transition-all text-slate-700"
                  />
                </div>
              )}

              {mode === "signup" && (
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Contact Number
                  </label>

                  <input
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    required
                    value={form.contactNumber}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, contactNumber: e.target.value }))
                    }
                    className="w-full p-4 bg-slate-50 border border-slate-100 rounded-2xl outline-none focus:border-sky-500/30 transition-all text-slate-700"
                    placeholder="09XX XXX XXXX"
                  />
                </div>
              )}

              {/* PASSWORD */}
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Password
                </label>

                <PasswordField
                  value={form.password}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, password: e.target.value }))
                  }
                  className="w-full p-4 bg-slate-50 border border-slate-100 rounded-2xl outline-none focus:border-sky-500/30 transition-all text-slate-700"
                  placeholder="Password"
                  autoComplete={mode === "signup" ? "new-password" : "current-password"}
                />
              </div>

              {mode === "signup" && (
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Confirm Password</label>
                  <PasswordField
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    autoComplete="new-password"
                    placeholder="Enter your password again"
                    className="w-full p-4 bg-slate-50 border border-slate-100 rounded-2xl outline-none focus:border-sky-500/30 transition-all text-slate-700"
                  />
                  <p className="mt-2 text-xs text-slate-500">Use at least 8 characters. You will use this password to sign in.</p>
                </div>
              )}

              {mode === "signin" && (
                <div className="text-right">
                  <Link
                    href={`/customer/reset-password?email=${encodeURIComponent(normalizeCustomerEmail(form.email))}`}
                    className="text-xs font-bold text-[#FC687D] hover:text-rose-500"
                  >
                    Forgot password?
                  </Link>
                </div>
              )}

              {/* ERROR */}
              {error && (
                <div className="text-xs text-red-500 bg-red-50 border border-red-100 p-3 rounded-xl">
                  {error}
                </div>
              )}

              {success && (
                <div className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-100 p-3 rounded-xl">
                  {success}
                </div>
              )}

              <AuthTurnstile
                resetKey={captchaResetKey}
                onTokenChange={setCaptchaToken}
              />

              {mode === "signup" && (
                <label className="flex items-start gap-3 rounded-2xl border border-slate-100 bg-slate-50 p-4 text-xs leading-relaxed text-slate-600">
                  <input
                    type="checkbox"
                    required
                    checked={privacyAccepted}
                    onChange={(e) => setPrivacyAccepted(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[#FC687D]"
                  />
                  <span>
                    I have read and agree to JUJA&apos;s{" "}
                    <a
                      href="https://www.jujabrewandbites.com/privacy-policy"
                      target="_blank"
                      rel="noreferrer"
                      className="font-bold text-[#FC687D] underline"
                    >
                      Data Privacy Policy
                    </a>
                    , including the collection and use of my account, birthday, and contact information for customer and loyalty services.
                  </span>
                </label>
              )}

              {/* BUTTON */}
              <button
                type="submit"
                disabled={loading || (isTurnstileEnabled() && !captchaToken)}
                className="w-full py-3 bg-[#FC687D] text-white rounded-xl text-sm hover:bg-rose-500 transition"
              >
                {mode === "signup" ? "Sign Up" : "Sign In"}
              </button>

              <button
                type="button"
                onClick={() => {
                  setError("");
                  setSuccess("");
                  setCaptchaToken("");
                  setCaptchaResetKey((key) => key + 1);
                  setPrivacyAccepted(false);
                  setMode((m) => (m === "signup" ? "signin" : "signup"));
                }}
                className="w-full py-2 text-xs font-bold text-[#FC687D]"
              >
                {mode === "signup" ? "Already have an account? Sign in" : "No account yet? Sign up"}
              </button>

            </form>
          </div>

        </div>
      </div>
    </div>
  );
}

