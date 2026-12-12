"use client";

import { FormEvent, useEffect, useState, useTransition, useRef } from "react";

type Step = "register" | "verify" | "payment" | "complete";

import { apiBase as API_BASE_URL, getPlans, savings, type PublicPlan } from "@/lib/plans";

const checkoutKey = "narlit.checkout";
const initialForm = {
  full_name: "",
  email: "",
  phone: "",
  password: "",
  password_confirmation: "",
  subscription_plan: "",
};

function intervalLabel(interval: string): string {
  const i = interval.toLowerCase();
  if (i.includes("year")) return "yr";
  if (i.includes("month")) return "mo";
  if (i.includes("week")) return "wk";
  if (i.includes("day")) return "day";
  return interval;
}

function formatPlanPrice(plan: PublicPlan): string {
  return `$${plan.display_price} / ${intervalLabel(plan.billing_interval)}`;
}

export default function SignupPage() {
  const [step, setStep] = useState<Step>("register");
  const [form, setForm] = useState(initialForm);
  const [plans, setPlans] = useState<PublicPlan[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [otp, setOtp] = useState("");
  const [otpExpiresAt, setOtpExpiresAt] = useState("");
  const [emailVerifiedAt, setEmailVerifiedAt] = useState("");
  const [publicId, setPublicId] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [isPending, startTransition] = useTransition();

  const [retry, setRetry] = useState(0);
  const [checkoutToken, setCheckoutToken] = useState("");
  const [returning, setReturning] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const previousStep = useRef(step);
  useEffect(() => {
    if (previousStep.current !== step) {
      previousStep.current = step;
      card.current?.querySelector<HTMLElement>("form input, .su-form button")?.focus();
    }
  }, [step]);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(location.search);
    const resume = params.get("resume") === "1";
    getPlans(AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])).catch(() => []).then(list => {
      if (controller.signal.aborted) return;
      setPlans(list);
      setPlansLoading(false);
      let saved: { email: string; token: string; expires: number; verified: string; plan: string } | null = null;
      try { if (resume) saved = JSON.parse(sessionStorage.getItem(checkoutKey) || "null"); } catch { /* storage unavailable */ }
      const requested = saved?.plan || params.get("plan");
      const selected = list.find(p => p.key === requested) || (!requested ? list[0] : undefined);
      setForm(f => ({ ...f, email: saved?.email || f.email, subscription_plan: selected?.key || "" }));
      if (requested && !selected && list.length) setErrorMessage("That plan is unavailable. Please choose another.");
      if (resume) {
        setReturning(true);
        if (saved?.token && saved.expires > Date.now() && selected) {
          setCheckoutToken(saved.token);
          setEmailVerifiedAt(saved.verified);
          setStep("payment");
        }
      }
    });
    return () => controller.abort();
  }, [retry]);

  function saveCheckout(token: string, verified: string) {
    try {
      sessionStorage.setItem(checkoutKey, JSON.stringify({
        token, email: form.email, verified, plan: form.subscription_plan, expires: Date.now() + 110 * 60000,
      }));
    } catch { /* The password-based resume form remains available. */ }
  }

  const selectedPlan = plans.find((p) => p.key === form.subscription_plan);

  function field(key: keyof typeof initialForm) {
    return (value: string) => setForm((f) => ({ ...f, [key]: value }));
  }

  function reset() {
    setErrorMessage("");
    setStatusMessage("");
  }

  async function handleRegister(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedPlan) return;
    if (returning) { void handlePayment(); return; }
    reset();
    startTransition(async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/auth/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(form),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(readError(data));
        setStatusMessage(data.message);
        setOtpExpiresAt(data.data.otp_expires_at);
        setPublicId(data.data.user.public_id);
        setStep("verify");
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Something went wrong.");
      }
    });
  }

  async function handleVerify(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    reset();
    startTransition(async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/auth/verify-otp`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: form.email, otp }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(readError(data));
        setStatusMessage(data.message);
        setEmailVerifiedAt(data.data.user.email_verified_at);
        setCheckoutToken(data.data.checkout_token);
        saveCheckout(data.data.checkout_token, data.data.user.email_verified_at);
        setForm(f => ({ ...f, password: "", password_confirmation: "" }));
        setStep("payment");
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Something went wrong.");
      }
    });
  }

  async function handlePayment() {
    if (!selectedPlan) return;
    reset();
    startTransition(async () => {
      try {
        const current = await getPlans();
        const match = current.find(p => p.key === selectedPlan.key);
        if (!match || Number(match.display_price) !== Number(selectedPlan.display_price) || match.billing_interval !== selectedPlan.billing_interval) {
          setPlans(current);
          if (!match) {
            setStep("register");
            setReturning(true);
            setCheckoutToken("");
            setForm(f => ({ ...f, subscription_plan: "" }));
          }
          throw new Error("The available plans changed. Review your selection before continuing.");
        }
        const res = await fetch(`${API_BASE_URL}/billing/checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            email: form.email,
            subscription_plan: form.subscription_plan,
            expected_price: selectedPlan.display_price,
            checkout_token: checkoutToken || undefined,
            password: checkoutToken ? undefined : form.password,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(readError(data));
        setStatusMessage(data.message);
        if (data.data.checkout_url) {
          if (!checkoutToken) saveCheckout("", "");
          window.location.href = data.data.checkout_url;
          return;
        }
        if (!data.data.is_active) throw new Error("Payment is still pending.");
        sessionStorage.removeItem(checkoutKey);
        setStep("complete");
        setTimeout(() => { window.location.href = "/login"; }, 2000);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Something went wrong.");
      }
    });
  }

  async function handleResendOtp() {
    reset();
    startTransition(async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/auth/resend-otp`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: form.email }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(readError(data));
        setStatusMessage(data.message);
        setOtpExpiresAt(data.data.otp_expires_at);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Something went wrong.");
      }
    });
  }

  const steps: { key: Step; label: string }[] = [
    { key: "register", label: "Account" },
    { key: "verify", label: "Verify" },
    { key: "payment", label: "Payment" },
    { key: "complete", label: "Done" },
  ];

  const stepIndex = steps.findIndex((s) => s.key === step);

  return (
    <main className="su-shell" suppressHydrationWarning>
      <div className="narlit-backdrop narlit-backdrop-one" suppressHydrationWarning />
      <div className="narlit-backdrop narlit-backdrop-two" suppressHydrationWarning />

      <div ref={card} className="su-card" suppressHydrationWarning>
        {/* Brand */}
        <div className="su-brand" suppressHydrationWarning>
          <img src="/logo.png" alt="NarLit" className="su-logo" />
          <div suppressHydrationWarning>
            <h1 className="su-title">
              <span style={{ color: "var(--orange)" }}>NAR</span>
              <span style={{ color: "var(--teal)" }}>LIT</span>
            </h1>
            <p className="narlit-eyebrow" style={{ marginTop: 4 }}>{returning ? "Resume checkout" : "Create account"}</p>
          </div>
        </div>

        {/* Steps */}
        <div className="su-steps" suppressHydrationWarning>
          {steps.map((s, i) => (
            <div
              key={s.key}
              suppressHydrationWarning
              className={`su-step ${i === stepIndex ? "su-step-active" : ""} ${i < stepIndex ? "su-step-done" : ""}`}
            >
              {/* Plain dot on desktop; numbered circle (✓ once done) on phones. */}
              <span className="su-step-dot">
                {i < stepIndex ? (
                  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3.5 8.5l3 3 6-7" />
                  </svg>
                ) : (
                  i + 1
                )}
              </span>
              <span className="su-step-label">{s.label}</span>
            </div>
          ))}
        </div>

        {/* Feedback */}
        {statusMessage && <p className="narlit-feedback narlit-feedback-success">{statusMessage}</p>}
        {errorMessage && <p role="alert" className="narlit-feedback narlit-feedback-error">{errorMessage}</p>}

        {/* Step: Register */}
        {step === "register" && (
          <form className="su-form" onSubmit={handleRegister}>
            <div className="su-grid" suppressHydrationWarning>
              {!returning && <Field label="Full name" value={form.full_name} onChange={field("full_name")} required />}
              <Field label="Email" type="email" value={form.email} onChange={field("email")} required />
              {!returning && <Field label="Phone" value={form.phone} onChange={field("phone")} required />}
              <Field label="Password" type="password" value={form.password} onChange={field("password")} required />
              {!returning && <Field label="Confirm password" type="password" value={form.password_confirmation} onChange={field("password_confirmation")} required />}
            </div>

            <div className="su-plans" suppressHydrationWarning>
              {plansLoading ? (
                <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>Loading plans…</p>
              ) : plans.length === 0 ? (
                <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>Plans are unavailable. <button type="button" className="hm-pager-btn" onClick={() => { setPlansLoading(true); setRetry(n => n + 1); }}>Try again</button></p>
              ) : (
                plans.map((plan) => (
                  <PlanOption
                    key={plan.key}
                    title={plan.name}
                    price={formatPlanPrice(plan)}
                    note={savings(plan, plans)}
                    active={form.subscription_plan === plan.key}
                    onClick={() => field("subscription_plan")(plan.key)}
                  />
                ))
              )}
            </div>

            <button className="narlit-button narlit-button-primary" disabled={isPending || plansLoading || !selectedPlan}>
              {isPending ? "Please wait…" : returning ? "Open Stripe checkout" : "Continue"}
            </button>

            <p className="su-footer">
              <a className="su-link" href={returning ? "/signup" : "/signup?resume=1"}>{returning ? "Create a new account" : "Resume checkout or resubscribe"}</a><br />
              Already have an account? <a href="/login" className="su-link">Sign in</a>
            </p>
          </form>
        )}

        {/* Step: Verify */}
        {step === "verify" && (
          <form className="su-form" onSubmit={handleVerify}>
            <div className="su-info-box">
              <Row label="Account ID" value={publicId} />
              <Row label="Email" value={form.email} />
              <Row label="OTP expires" value={formatDate(otpExpiresAt)} />
            </div>

            <Field
              label="Verification code"
              value={otp}
              onChange={setOtp}
              inputMode="numeric"
              placeholder="6-digit code"
            />

            <div className="su-actions">
              <button className="narlit-button narlit-button-primary" disabled={isPending}>
                {isPending ? "Verifying…" : "Verify email"}
              </button>
              <button
                type="button"
                className="narlit-button narlit-button-secondary"
                disabled={isPending}
                onClick={handleResendOtp}
              >
                Resend OTP
              </button>
            </div>
          </form>
        )}

        {/* Step: Payment */}
        {step === "payment" && (
          <div className="su-form">
            <div className="su-info-box">
              <Row label="Email" value={form.email} />
              <Row label="Verified at" value={formatDate(emailVerifiedAt)} />
              <Row label="Plan" value={selectedPlan ? selectedPlan.name + " — " + formatPlanPrice(selectedPlan) : form.subscription_plan} />
            </div>

            {errorMessage && <a className="su-link" href="/signup?resume=1" onClick={() => sessionStorage.removeItem(checkoutKey)}>Resume with password</a>}
            <button
              className="narlit-button narlit-button-primary"
              disabled={isPending || !selectedPlan}
              onClick={handlePayment}
            >
              {isPending ? "Preparing…" : "Open Stripe checkout"}
            </button>
          </div>
        )}

        {/* Step: Complete */}
        {step === "complete" && (
          <div className="su-complete">
            <span className="su-badge">Account activated</span>
            <h2>You&apos;re all set.</h2>
            <p>Your account is verified and your membership is active.</p>
          </div>
        )}
      </div>
    </main>
  );
}

function Field({
  label,
  value,
  onChange,
  type = "text",
  inputMode,
  placeholder,
  required,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  inputMode?: React.InputHTMLAttributes<HTMLInputElement>["inputMode"];
  placeholder?: string;
  required?: boolean;
}) {
  return (
    <label className="narlit-field">
      <span>{label}</span>
      <input
        type={type}
        value={value}
        inputMode={inputMode}
        placeholder={placeholder}
        required={required}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

function PlanOption({
  title,
  price,
  note,
  active,
  onClick,
}: {
  title: string;
  price: string;
  note?: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick} className={`su-plan ${active ? "su-plan-active" : ""}`}>
      <span className="su-plan-title">{title}</span>
      <span className="su-plan-price">{price}</span>
      {note && <span className="su-plan-note">{note}</span>}
    </button>
  );
}

function Row({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="su-row">
      <span className="su-row-label">{label}</span>
      <span className={highlight ? "su-row-highlight" : "su-row-value"}>{value}</span>
    </div>
  );
}

function readError(payload: Record<string, unknown>) {
  if (typeof payload.message === "string") return payload.message;
  const errors = payload.errors as Record<string, string[]> | undefined;
  if (errors) return Object.values(errors).flat().join(" ");
  return "Something went wrong.";
}

function formatDate(value: string) {
  if (!value) return "—";
  const d = new Date(value);
  if (isNaN(d.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(d);
}
