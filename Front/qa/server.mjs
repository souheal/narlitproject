// Loopback-only fixture for server-rendered pages and browser tests. No outbound calls.
import { createServer } from "node:http";

const plans = [
  { key: "monthly", name: "Monthly", display_price: "7.00", billing_interval: "monthly" },
  { key: "yearly", name: "Yearly", display_price: "96.00", billing_interval: "yearly" },
  { key: "legacy", name: "Retired", display_price: "1.00", billing_interval: "yearly", enabled: false },
];
const organization = { name: "Wetland Trust", public_id: "org-1", description: "Restoring the wetlands." };
const article = { public_id: "story-1", title: "When the herons came back", category: "Environment",
  excerpt: "It took five winters to restore the marsh.", organization, related: [] };
const user = { full_name: "Test Reader", email: "reader@example.org", public_id: "reader-1", email_verified_at: "2026-10-01T10:00:00Z" };
createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "http://127.0.0.1:39586");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Accept");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Content-Type", "application/json");
  if (req.method === "OPTIONS") return res.end();
  let data;
  switch (req.url.split("?")[0].replace("/api/v1", "")) {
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
