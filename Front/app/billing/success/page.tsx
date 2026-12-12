"use client";

import { useEffect, useState } from "react";
import { apiBase } from "@/lib/plans";

const messages = {
  checking: ["Checking your membership…", "Please keep this page open while we confirm your payment."],
  active: ["Your membership is active.", "Sign in to start reading."],
  pending: ["Still waiting for confirmation", "Please check again in a moment. Avoid starting another payment."],
  failed: ["We couldn’t verify this checkout.", "If you’ve been charged, contact support before trying again."],
};

export default function BillingSuccess() {
  const [state, setState] = useState<keyof typeof messages>("checking");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const id = new URLSearchParams(location.search).get("session_id");
    let timer: ReturnType<typeof setTimeout>;
    async function check(attempt: number) {
      if (!id) { setState("failed"); return; }
      try {
        const res = await fetch(apiBase + "/billing/checkout/status", {
          method: "POST", cache: "no-store", headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ session_id: id }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
        });
        const status = (await res.json()).data?.status;
        if (controller.signal.aborted) return;
        if (res.ok && status === "active") {
          setState("active");
          sessionStorage.removeItem("narlit.checkout");
          return;
        }
        if (status === "failed" || res.status === 422) { setState("failed"); return; }
      } catch { if (controller.signal.aborted) return; }
      if (attempt < 5) timer = setTimeout(() => check(attempt + 1), 2500);
      else setState("pending");
    }
    void check(0);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [retry]);
  return <main className="state-shell"><section className="state-card" role="status">
    <h1>{messages[state][0]}</h1><p>{messages[state][1]}</p>
    <div className="state-actions">
      {state === "pending" && <button className="hm-article-btn" onClick={() => { setState("checking"); setRetry(n => n + 1); }}>Check again</button>}
      {state !== "checking" && <a className="hm-article-btn" href="/login">Sign in</a>}
      {(state === "pending" || state === "failed") && <a className="su-link" href="/contact">Contact support</a>}
    </div>
  </section></main>;
}
