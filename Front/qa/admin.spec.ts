import { expect, test, type Page } from "@playwright/test";

async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  if (process.env.QA_SCREENSHOTS) {
    await page.screenshot({ path: process.env.QA_SCREENSHOTS + "/" + name + ".png", fullPage: true, animations: "disabled" });
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width);
}

async function session(page: Page) {
  await page.context().addCookies(["admin_token", "cookie_consent"].map(name => ({
    name, value: name === "admin_token" ? "demo-admin" : "1", url: "http://127.0.0.1:39586",
  })));
}

for (const [width, height] of [[320, 640], [390, 844], [768, 1024], [1024, 768], [1440, 960], [1536, 864]]) {
  test("sign in and dashboard at " + width, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.emulateMedia({ reducedMotion: width === 1440 ? "no-preference" : "reduce" });
    await page.setViewportSize({ width, height });
    await page.goto("/login");
    await page.getByRole("button", { name: "Got it" }).click();
    await expect(page.getByRole("link", { name: "Forgot password?" })).toHaveAttribute("href", "/forgot-password");
    await expect(page.getByRole("link", { name: "Join as a reader" })).toHaveAttribute("href", "/signup");
    await expect(page.getByRole("link", { name: /nonprofit/ })).toHaveAttribute("href", "/signup/organizer");
    await expect(page.getByRole("link", { name: /Resume checkout/ })).toHaveAttribute("href", "/signup?resume=1");
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeInViewport();
    await expect.poll(() => page.getByAltText(/lighthouse/).evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    if (width === 1440) await page.waitForTimeout(1200);
    await capture(page, "login-" + width);

    await session(page);
    await page.goto("/admin/dashboard");
    const metrics = page.getByRole("region", { name: "Key figures" }).getByRole("link");
    await expect(metrics).toHaveCount(4);
    await expect(metrics.nth(1)).toContainText("$1,302.00");
    const y = await metrics.evaluateAll(cards => cards.map(c => c.getBoundingClientRect().top));
    expect(new Set(y).size).toBe(width > 800 ? 1 : 2);
    const values = await metrics.locator("strong").evaluateAll(list => list.map(n => n.getBoundingClientRect().top));
    expect(new Set(values).size).toBe(new Set(y).size);
    const logo = page.getByRole("link", { name: "NarLit home" });
    expect(await logo.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().right <= el.nextElementSibling!.getBoundingClientRect().left;
    })).toBe(true);
    await capture(page, "admin-" + width);
    const plot = page.getByRole("slider", { name: "Reads by day" });
    await plot.focus();
    await plot.press("Home");
    await expect(plot).toHaveAttribute("aria-valuetext", /, 58$/);
    await plot.press("ArrowRight");
    await expect(plot).toHaveAttribute("aria-valuetext", /, 60$/);
    await page.getByRole("button", { name: "Signups" }).click();
    await expect(page.getByRole("slider", { name: "Signups by day" })).toBeVisible();
    await expect(page.getByRole("slider", { name: "Revenue by month" })).toHaveAttribute("aria-valuetext", /\$1,302\.00/);
    if (width <= 960) {
      const button = page.getByRole("button", { name: "Open menu" });
      await button.click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(button).toBeFocused();
      await button.click();
    }
    const nav = page.getByRole("navigation", { name: "Administration" });
    await expect(nav.getByRole("link", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");
    await nav.getByRole("link", { name: "Organizations" }).click();
    await expect(page).toHaveURL(/\/admin\/organizations$/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: /Organizations/ }).first()).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("admin sign-in, verification, resend, protected return and logout", async ({ page }) => {
  await page.goto("/admin/dashboard");
  await expect(page).toHaveURL(/login\?next=/);
  await page.getByLabel("Email address").fill("admin@example.org");
  const pw = page.getByLabel("Password", { exact: true });
  await pw.fill("wrong");
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(pw).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Hide password" }).click();
  await pw.press("Enter");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Check your email");
  await pw.fill("demo");
  await pw.press("Enter");
  const code = page.getByLabel("Verification code");
  await expect(code).toBeFocused();
  await code.fill("000000");
  await code.press("Enter");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Check the verification code");
  await page.getByRole("button", { name: "Resend code" }).click();
  await expect(code).toHaveValue("");
  await expect(page.getByRole("status")).toContainText("new code");
  await code.fill("123456");
  await code.press("Enter");
  await expect(page).toHaveURL(/\/admin\/dashboard$/);
  await page.getByRole("link", { name: /Organizations.*approved/ }).click();
  await expect(page).toHaveURL(/organizations\?status=pending/);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.context().cookies()).find(c => c.name === "admin_token")).toBeUndefined();
});

test("retry, quiet months, and preserving the last results on a failed refresh", async ({ page }) => {
  await session(page);
  const url = "**/admin/overview";
  const fail = () => page.route(url, r => r.fulfill({ status: 503, json: {message: "Try later"} }));
  await fail();
  await page.goto("/admin/dashboard");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Try later");
  await page.unroute(url);
  await page.route(url, async r => {
    const response = await r.fetch();
    const json = await response.json();
    const o = json.data.overview;
    for (const group of [o.users, o.subscriptions, o.organizations, o.articles, o.reads, o.donations]) {
      for (const key of Object.keys(group)) group[key] = 0;
    }
    o.subscriptions = { ...o.subscriptions, active: 1, mrr: "7.00", arr: "84.00" };
    o.users.total = 2;
    o.activity = [];
    o.charts.reads_by_day.forEach((p: {count: number}) => p.count = 0);
    o.charts.revenue_by_month.forEach((p: {amount: number}) => p.amount = 0);
    await r.fulfill({ json });
  });
  await page.getByRole("button", {name: "Try again"}).click();
  await expect(page.getByText(/No reads in the last/)).toBeVisible();
  await expect(page.getByText("No recent activity")).toBeVisible();
  await expect(page.getByText("$84.00 annualized")).toBeVisible();
  await capture(page, "admin-empty");
  await page.unroute(url);
  await fail();
  await page.getByRole("button", {name: "Refresh"}).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("last successful update");
  await expect(page.getByText("$84.00 annualized")).toBeVisible();
});

test("matching the yearly price requires replacing the old Stripe ID", async ({page}) => {
  await session(page);
  const plans = [
    { key: "monthly", name: "Monthly", billing_interval: "monthly", enabled: true, display_price: "7.00", stripe_price_id: "price_month" },
    { key: "yearly", name: "Yearly", billing_interval: "yearly", enabled: true, display_price: "96.00", stripe_price_id: "price_old" },
  ];
  await page.route("**/api/v1/admin/settings", r => r.fulfill({ json: { data: { settings: {
    impact_split: { nonprofit_percentage: 33, operations_percentage: 33, growth_percentage: 34 },
    subscription_plans: { plans },
  } } } }));
  await page.goto("/admin/settings");
  await page.getByRole("button", { name: /Plans & pricing/ }).click();
  await page.getByRole("button", { name: /Match 12 monthly/ }).click();
  await expect(page.getByRole("spinbutton").first()).toHaveValue("7.00");
  await expect(page.getByRole("spinbutton").last()).toHaveValue("84.00");
  await expect(page.getByPlaceholder("price_...").last()).toHaveValue("");
  await expect(page.getByText(/still need a Stripe Price ID/)).toBeVisible();
});

for (const role of ["reader", "organization"]) {
  test(role + " can return from sign-in without phone verification", async ({ page }) => {
    await page.route("**/auth/login", r => r.fulfill({ json: { data: { token: "demo-" + role } } }));
    await page.route("**/admin/organizations?*", r => r.fulfill({ status: 403, json: {} }));
    await page.route("**/organization/dashboard", r => r.fulfill({ status: role === "organization" ? 200 : 403, json: {} }));
    await page.goto("/login?next=/articles/story-1");
    await page.getByLabel("Email address").fill(role + "@example.org");
    await page.getByLabel("Password", {exact: true}).fill("demo");
    await page.getByRole("button", {name: "Sign in", exact: true}).click();
    await expect(page).toHaveURL("/articles/story-1");
    const cookies = await page.context().cookies();
    expect(cookies.some(c => c.name === "auth_token")).toBe(true);
    expect(cookies.some(c => c.name === "auth_role" && c.value === "organization")).toBe(role === "organization");
    expect(cookies.some(c => c.name === "admin_token")).toBe(false);
  });
}
