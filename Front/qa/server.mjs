// Loopback-only fixture for server-rendered pages and browser tests. No outbound calls.
import { createServer } from "node:http";

const plans = [
  { key: "monthly", name: "Monthly", display_price: "7.00", billing_interval: "monthly" },
  { key: "yearly", name: "Yearly", display_price: "84.00", billing_interval: "yearly" },
  { key: "legacy", name: "Retired", display_price: "1.00", billing_interval: "yearly", enabled: false },
];
const organization = { name: "Wetland Trust", public_id: "org-1", description: "Restoring the wetlands." };
const article = { public_id: "story-1", title: "When the herons came back", category: "Environment",
  excerpt: "It took five winters to restore the marsh.", organization, related: [] };
const user = { full_name: "Test Reader", email: "reader@example.org", public_id: "reader-1", email_verified_at: "2026-10-01T10:00:00Z" };
// The simulated sign-in only works in this loopback fixture. No real accounts or messages.
const demoAdmin = "admin@example.org";
const day = 86400000;
function overview() {
  const now = Date.now();
  const daily = values => values.map((count, i) => ({
    date: new Date(now - (values.length - 1 - i) * day).toISOString().slice(0, 10), count,
  }));
  const reads = daily([58, 60, 48, 72, 70, 88, 84, 65, 71, 79, 92, 126, 114, 111, 91,
    97, 82, 73, 99, 126, 116, 112, 135, 151, 128, 144, 130, 145, 169, 157]);
  const signups = daily([2, 4, 1, 2, 0, 2, 3, 4, 2, 1, 6, 2, 2, 1, 1, 3, 4, 2, 9, 3, 6, 7, 2, 1, 1, 1, 2, 7, 6, 3]);
  const thisMonth = records => records.reduce((sum, r) =>
    sum + (r.date.startsWith(new Date(now).toISOString().slice(0, 7)) ? r.count : 0), 0);
  const revenue = [651, 812, 770, 1036, 1218, 1302].map((amount, i) => {
    const d = new Date(now);
    d.setUTCMonth(d.getUTCMonth() + i - 5, 1);
    return { month: d.getUTCFullYear() + "-" + d.toLocaleString("en-US", { month: "short", timeZone: "UTC" }), amount };
  });
  return {
    currency: "USD",
    users: { total: 324, active: 287, new_this_month: thisMonth(signups), new_last_month: 82 },
    subscriptions: { active: 186, mrr: "1302.00", arr: "15624.00", canceled_this_month: 2, churn_rate: 1.2 },
    organizations: { total: 24, approved: 20, pending: 3, rejected: 1 },
    articles: { total: 168, published: 153, pending_review: 8, rejected: 7 },
    reads: { this_month: thisMonth(reads), last_month: 2470, all_time: 19204 },
    donations: { paid_out_all_time: "4652.80", paid_out_this_month: "392.00", pending_payout: "186.75" },
    activity: [
      ["Wetland Trust — approved", "organization"],
      ["Mira Ellis — yearly (active)", "subscription"],
      ["Field Notes — article approved", "admin_article"],
      ["Kay Chen — monthly (active)", "subscription"],
      ["Coastal Library — approved", "organization"],
    ].map(([label, kind], i) => ({ label, kind, timestamp: new Date(now - (i + 1) * 3600000).toISOString() })),
    charts: { reads_by_day: reads, users_by_day: signups, revenue_by_month: revenue },
  };
}

createServer(async (req, res) => {
  if (["http://127.0.0.1:39586", "http://localhost:39586"].includes(req.headers.origin)) {
    res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
  }
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Accept");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
  res.setHeader("Content-Type", "application/json");
  if (req.method === "OPTIONS") return res.end();
  const fail = (code, message) => {
    res.statusCode = code;
    res.end(JSON.stringify({ message }));
  };
  let body = {};
  if (req.method === "POST" && req.headers["content-type"]?.includes("application/json")) {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    try { body = JSON.parse(raw || "{}"); } catch { return fail(400, "Invalid request."); }
  }
  if (req.url.startsWith("/api/v1/admin/") && req.headers.authorization !== "Bearer demo-admin") {
    return fail(401, "Sign in first.");
  }
  if (req.method === "PUT") return fail(403, "Settings are read-only in the local preview.");
  let data;
  switch (req.url.split("?")[0].replace("/api/v1", "")) {
    case "/auth/login":
    case "/auth/resend-phone-mfa":
      if (body.email !== demoAdmin || (req.url.endsWith("/login") && body.password !== "demo")) {
        return fail(422, "Check your email address and password.");
      }
      data = { next_step: "phone_mfa_required", phone_mfa_expires_at: new Date(Date.now() + 600000).toISOString() };
      break;
    case "/auth/verify-phone-mfa":
      if (body.email !== demoAdmin || body.code !== "123456") return fail(422, "Check the verification code.");
      data = { token: "demo-admin" };
      break;
    case "/admin/organizations": data = { organizations: { data: [] } }; break;
    case "/admin/overview": data = { overview: overview() }; break;
    case "/admin/settings": data = { settings: {
      impact_split: { nonprofit_percentage: 40, operations_percentage: 30, growth_percentage: 30 },
      subscription_plans: { plans: plans.filter(p => p.enabled !== false).map(p => ({
        ...p, enabled: true, stripe_price_id: "price_demo" + p.key,
      })) },
      payout: { minimum_payout_amount: "25.00", payout_day_of_month: 15, retry_attempts: 3 },
      security: { email_otp_expiry_minutes: 10, phone_mfa_expiry_minutes: 10, login_attempt_limit: 5,
        lockout_duration_minutes: 15, token_expiration_days: 30, read_rate_limit_per_minute: 120 },
      content: { minimum_reading_seconds: 30, minimum_scroll_percentage: 80, one_counted_read_period_hours: 24,
        article_approval_required: true, featured_article_limit: 5 },
      email: { sender_name: "NarLit", sender_address: "preview@example.org", support_email: "demo@example.org", transactional_emails: {} },
    } }; break;
    case "/subscription/plans": data = { plans }; break;
    case "/settings/public": data = { impact_split: { nonprofit_percentage: 40 } }; break;
    case "/articles/featured": data = { articles: [article] }; break;
    case "/organizations": data = { organizations: { data: [organization] } }; break;
    case "/articles/story-1": data = { article: req.headers.authorization ? {
      ...article, has_access: true, can_credit: true, body: "Only the subscriber can read this.",
      completion: { seconds: 2, percent: 80, hours: 24 },
    } : article }; break;
    case "/member/articles/story-1/read": data = { read: { counted_for_payout: true } }; break;
    case "/auth/register":
    case "/auth/me": data = { user }; break;
    case "/auth/verify-otp": data = { user, checkout_token: "x".repeat(64) }; break;
    case "/billing/checkout": data = { checkout_url: "/billing/cancel" }; break;
    case "/billing/checkout/status": data = { status: "active" }; break;
    case "/contact": data = { ticket: { public_id: "qa-receipt" } }; break;
    default: data = {};
  }
  res.end(JSON.stringify({ data }));
}).listen(8000, "127.0.0.1");
