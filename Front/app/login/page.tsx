"use client";

import { FormEvent, useState, useTransition } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowLeft, ArrowRight, BookOpen, Building2, CircleAlert, Eye, EyeOff, LockKeyhole, Mail, Smartphone } from "lucide-react";
import { Brand } from "@/components/PublicNav";
import BlurText from "@/components/BlurText";
import s from "./login.module.css";
import { saveToken, saveAdminToken, saveRole, clearRole, cacheUser } from "@/lib/auth";

const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://127.0.0.1:8000/api/v1";

type Step = "login" | "mfa";

const AUTH_PATHS = ["/login", "/signup", "/forgot-password"];

// The `next` query param set by middleware. Only same-origin paths are accepted,
// so a crafted link can't bounce the user to another site after login.
function getNextPath(): string | null {
  const next = new URLSearchParams(window.location.search).get("next");
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) {
    return null;
  }
  if (AUTH_PATHS.some((p) => next === p || next.startsWith(p + "/"))) {
    return null;
  }
  return next;
}

// Works out the account type, stores the matching cookies and redirects —
// shared by the password step and the phone-MFA step.
async function completeLogin(token: string) {
  const authHeaders = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  const next = getNextPath();

  const adminCheck = await fetch(`${API_BASE_URL}/admin/organizations?per_page=1`, { headers: authHeaders });
  if (adminCheck.ok) {
    saveAdminToken(token);
    window.location.replace(next?.startsWith("/admin") ? next : "/admin/dashboard");
    return;
  }

  const orgCheck = await fetch(`${API_BASE_URL}/organization/dashboard`, { headers: authHeaders });
  saveToken(token);
  if (orgCheck.ok) {
    saveRole("organization");
    // Pre-populate the profile cache so the next page's avatar renders
    // correct initials on first paint, not the generic "OR" fallback.
    try {
      const orgPayload = await orgCheck.json();
      const org = orgPayload?.data?.dashboard?.organization;
      if (org) {
        cacheUser({
          full_name: org.organization_name,
          email: org.email,
          role_name: "organization",
        });
      }
    } catch { /* cache is best-effort */ }
  } else {
    clearRole();
    // Same pre-cache for member users.
    try {
      const meRes = await fetch(`${API_BASE_URL}/auth/me`, { headers: authHeaders });
      if (meRes.ok) {
        const mePayload = await meRes.json();
        const u = mePayload?.data?.user ?? mePayload?.data;
        if (u) {
          cacheUser({
            full_name: u.full_name,
            email: u.email,
            role_name: u.role_name ?? "user",
          });
        }
      }
    } catch { /* cache is best-effort */ }
  }

  const landing = orgCheck.ok ? "/organization/dashboard" : "/dashboard";
  window.location.replace(next && !next.startsWith("/admin") ? next : landing);
}

export default function LoginPage() {
  const [step, setStep] = useState<Step>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [mfaCode, setMfaCode] = useState("");
  const [mfaExpiresAt, setMfaExpiresAt] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [isPending, startTransition] = useTransition();

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setStatus("");

    startTransition(async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ email, password }),
        });

        const payload = await response.json();

        if (!response.ok) {
          throw new Error(
            payload?.message ||
              Object.values(payload?.errors ?? {}).flat().join(" ") ||
              "Login failed."
          );
        }

        if (payload?.data?.next_step === "phone_mfa_required") {
          setMfaExpiresAt(payload.data.phone_mfa_expires_at ?? "");
          setStatus("A verification code was sent to your phone.");
          setShowPassword(false);
          setPassword("");
          setStep("mfa");
          return;
        }

        if (!payload?.data?.token) throw new Error("No session was returned. Please sign in again.");
        await completeLogin(payload.data.token);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong.");
      }
    });
  }

  function handleMfa(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setStatus("");

    startTransition(async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/auth/verify-phone-mfa`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ email, code: mfaCode }),
        });

        const payload = await response.json();

        if (!response.ok) {
          throw new Error(
            payload?.message ||
              Object.values(payload?.errors ?? {}).flat().join(" ") ||
              "Verification failed."
          );
        }

        if (!payload?.data?.token) {
          throw new Error("Verification succeeded but no session was returned. Please sign in again.");
        }
        await completeLogin(payload.data.token);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong.");
      }
    });
  }

  async function handleResendMfa() {
    setError("");
    setStatus("");
    startTransition(async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/auth/resend-phone-mfa`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ email }),
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload?.message || "Failed to resend.");
        setMfaExpiresAt(payload.data?.phone_mfa_expires_at ?? "");
        setMfaCode("");
        setStatus("A new code was sent to your phone.");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong.");
      }
    });
  }

  return (
    <main className={s.page}>
      <header className={s.header}>
        <Brand />
        <Link className={s.back} href="/"><ArrowLeft size={16} aria-hidden />Back to home</Link>
      </header>

      <div className={s.art}>
        <Image src="/narlit-dusk.webp" alt="A reader overlooking the sea as a lighthouse lights up at dusk"
          fill sizes="(max-width: 820px) 100vw, 50vw" loading="eager" />
      </div>

      <section className={s.body} aria-labelledby="sign-in-title">
        <h1 id="sign-in-title">{step === "login"
          ? <BlurText text="Welcome back" effect="drift" delay={70} distance={8} stepDuration={0.22} />
          : "Check your phone"}</h1>
        <p className={s.intro}>{step === "login" ? "Sign in to your NarLit account." : "Enter the six-digit code for " + email + "."}</p>

        {error && <p role="alert" className={s.error}><CircleAlert size={18} aria-hidden />{error}</p>}
        {status && <p role="status" className={s.status}>{status}</p>}

        {step === "login" ? (
          <>
            <form key="login" onSubmit={handleSubmit} aria-busy={isPending}>
              <label htmlFor="email">Email address</label>
              <div className={s.field}>
                <Mail size={19} aria-hidden />
                <input id="email" name="email" type="email" autoComplete="username" value={email}
                  placeholder="you@example.com" onChange={e => setEmail(e.target.value)} readOnly={isPending} required />
              </div>
              <div className={s.row}>
                <label htmlFor="password">Password</label>
                <Link className={s.link} href="/forgot-password">Forgot password?</Link>
              </div>
              <div className={s.field}>
                <LockKeyhole size={19} aria-hidden />
                <input id="password" name="password" type={showPassword ? "text" : "password"} autoComplete="current-password"
                  value={password} placeholder="Enter your password" onChange={e => setPassword(e.target.value)} readOnly={isPending} required />
                <button type="button" onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? "Hide password" : "Show password"}>
                  {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
                </button>
              </div>
              <button className={s.submit} type="submit" disabled={isPending}>
                {isPending ? "Signing in…" : "Sign in"}<ArrowRight size={19} aria-hidden />
              </button>
            </form>

            <div className={s.divider}>New to NarLit?</div>
            <div className={s.create}>
              <Link href="/signup"><BookOpen aria-hidden size={19} />Join as a reader</Link>
              <Link href="/signup/organizer"><Building2 aria-hidden size={19} />I’m a nonprofit</Link>
            </div>
            <p className={s.resume}><Link className={s.link} href="/signup?resume=1">Resume checkout or resubscribe</Link></p>
          </>
        ) : (
          <form key="mfa" onSubmit={handleMfa} aria-busy={isPending}>
            <label htmlFor="code">Verification code</label>
            <div className={s.field}>
              <Smartphone size={19} aria-hidden />
              <input autoFocus id="code" name="code" inputMode="numeric" autoComplete="one-time-code" value={mfaCode}
                pattern="[0-9]{6}" maxLength={6} placeholder="6-digit code" onChange={e => setMfaCode(e.target.value)}
                readOnly={isPending} required />
            </div>
            {mfaExpiresAt && <p className={s.expiry}>Code expires {formatDate(mfaExpiresAt)}</p>}
            <button className={s.submit} type="submit" disabled={isPending}>
              {isPending ? "Please wait…" : "Verify and sign in"}<ArrowRight size={19} aria-hidden />
            </button>
            <div className={s.row}>
              <button type="button" className={s.link} disabled={isPending} onClick={() => {
                setMfaCode(""); setError(""); setStatus(""); setStep("login");
              }}>Back to sign in</button>
              <button type="button" className={s.link} disabled={isPending} onClick={handleResendMfa}>Resend code</button>
            </div>
          </form>
        )}
      </section>
      <footer className={s.footer}>
        <Link href="/privacy">Privacy</Link>
        <Link href="/terms">Terms</Link>
        <Link href="/contact">Contact</Link>
      </footer>
    </main>
  );
}

function formatDate(value: string) {
  if (!value) return "—";
  const d = new Date(value);
  if (isNaN(d.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(d);
}
