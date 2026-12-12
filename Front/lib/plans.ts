export const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://127.0.0.1:8000/api/v1";

export interface PublicPlan {
  key: string;
  name: string;
  billing_interval: "monthly" | "yearly";
  display_price: string;
  stripe_price_id?: string | null;
  enabled?: boolean;
}

export async function getPlans(signal?: AbortSignal): Promise<PublicPlan[]> {
  const res = await fetch(apiBase + "/subscription/plans", {
    cache: "no-store", headers: { Accept: "application/json" }, signal: signal ?? AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error("Could not load plans.");
  const plans = (await res.json()).data?.plans;
  if (!Array.isArray(plans)) return [];
  return plans.filter((p) => p && p.enabled !== false && typeof p.key === "string" && p.key &&
    ["monthly", "yearly"].includes(p.billing_interval) && Number.isFinite(Number(p.display_price)) &&
    Number(p.display_price) > 0);
}

export function savings(plan: PublicPlan, plans: PublicPlan[]) {
  const monthly = plans.find((p) => p.billing_interval === "monthly");
  if (!monthly || plan.billing_interval !== "yearly") return;
  const amount = Math.round(Number(monthly.display_price) * 100) * 12 - Math.round(Number(plan.display_price) * 100);
  if (amount > 0) return "Save " + dollars(amount / 100) + " a year";
}

export function dollars(value: string | number) {
  const amount = Number(value);
  return amount.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: Number.isInteger(amount) ? 0 : 2 });
}
