import { test, expect } from "@playwright/test";
import { savings, type PublicPlan } from "../lib/plans";

for (const [width, height] of [[320, 640], [360, 740], [390, 844], [768, 1024], [1440, 960]]) {
  test("landing and anchors at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: width < 1000 ? "reduce" : "no-preference" });
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto("/");
    await expect(page.getByRole("heading", {level: 1})).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect(page.getByRole("region", { name: "Cookie notice" })).toBeVisible();
    for (const name of ["Start reading", "I’m a nonprofit"]) {
      const action = page.getByRole("link", { name });
      await expect(action).toBeInViewport({ ratio: 1 });
      expect(await action.evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      })).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await expect(page.getByText("Retired")).toHaveCount(0);
    await expect(page.getByText(/Save \$/)).toHaveCount(0);
    if (process.env.QA_SCREENSHOTS) {
      await page.waitForTimeout(1300);
      await page.screenshot({ path: process.env.QA_SCREENSHOTS + "/home-" + width + ".png", fullPage: true });
    }
    for (const [name, id] of [["How it works", "how-it-works"], ["Pricing", "pricing"], ["Nonprofits", "nonprofits"]]) {
      if (width <= 940) await page.getByRole("button", { name: "Open menu" }).click();
      await page.getByRole("navigation").getByRole("link", { name, exact: true }).click();
      const section = page.locator("#" + id);
      await expect(section.locator("h2")).toBeInViewport();
      await expect.poll(() => section.evaluate(el => {
        const offset = el.getBoundingClientRect().top - document.querySelector("header")!.getBoundingClientRect().bottom;
        const atEnd = document.documentElement.scrollHeight - window.innerHeight - window.scrollY <= 1;
        // The last section on a tall tablet can finish before the anchor reaches the header.
        return Math.abs(offset) < 3 || (el.id === "nonprofits" && atEnd && offset >= 0);
      })).toBe(true);
    }
    expect(errors).toEqual([]);
  });
}

test("annual savings only appear below the monthly equivalent", () => {
  const month: PublicPlan = { key: "m", display_price: "7", billing_interval: "monthly", name: "Monthly" };
  const year: PublicPlan = { key: "y", display_price: "80", billing_interval: "yearly", name: "Yearly" };
  expect(savings(year, [month])).toBe("Save $4 a year");
  for (const amount of ["84", "96"]) expect(savings({ ...year, display_price: amount }, [month])).toBeUndefined();
  expect(savings(year, [])).toBeUndefined();
});

test("yearly signup, verification, cancellation and retry", async ({page}) => {
  await page.goto("/");
  await expect(page.locator("#pricing")).toContainText("$84 / year");
  await expect(page.locator("#pricing")).toContainText("$7 / month");
  await page.getByRole("link", {name:"Choose yearly"}).click();
  await expect(page.getByRole("button", {name:/Yearly/})).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("form input")).toHaveCount(5);
  const values = ["Test Reader", "reader@example.org", "123456789", "Testpass1!", "Testpass1!"];
  for (const [i,value] of values.entries()) await page.locator("form input").nth(i).fill(value);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByPlaceholder("6-digit code").fill("123456");
  await page.getByRole("button", {name:"Verify email"}).click();
  const payment = page.waitForRequest(r => r.url().endsWith("/billing/checkout") && r.method() === "POST");
  await page.getByRole("button", {name:"Open Stripe checkout"}).click();
  expect((await payment).postDataJSON()).toMatchObject({subscription_plan:"yearly", expected_price:"84.00"});
  await page.getByRole("link", {name:"Resume checkout"}).click();
  await expect(page.getByRole("button", {name:"Open Stripe checkout"})).toBeVisible();
  await expect(page.getByText(/Yearly.*84/)).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("narlit.checkout"))).not.toContain("Testpass");
});

test("unavailable plans disable registration until retry", async ({ page }) => {
  await page.route("**/subscription/plans", route => route.fulfill({json:{data:{plans:[]}}}));
  await page.goto("/signup");
  await expect(page.getByRole("button", {name:"Continue"})).toBeDisabled();
  await page.unroute("**/subscription/plans");
  await page.getByRole("button", {name:"Try again"}).click();
  await expect(page.getByRole("button", {name:"Continue"})).toBeEnabled();
});

test("public story preview and metadata", async ({ page }) => {
  await page.goto("/");
  await page.getByText("Read preview").click();
  await expect(page).toHaveTitle(/When the herons came back/);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", /herons/);
  await expect(page.getByText(/five winters/)).toBeVisible();
  await expect(page.getByText(/Only the subscriber/)).toHaveCount(0);
});

test("checkout result needs provider confirmation", async ({ page }) => {
  await page.goto("/billing/success");
  await expect(page.getByRole("heading", {name:/couldn’t verify/})).toBeVisible();
  await page.goto("/billing/success?session_id=cs_test");
  await expect(page.getByRole("heading", {name:/membership is active/})).toBeVisible();
});

test("opening a story does not post credit", async ({ page, context }) => {
  await context.addCookies([{name:"auth_token", value:"qa", url:"http://127.0.0.1:39586"}]);
  let reads = 0;
  page.on("request", r => { if (r.method() === "POST" && r.url().endsWith("/read")) reads++; });
  await page.goto("/articles/story-1");
  await page.getByRole("button", {name:/Read full article/}).click();
  const complete = page.getByRole("button", {name:"Mark story complete"});
  await expect(complete).toBeDisabled();
  await page.getByText(/Only the subscriber/).scrollIntoViewIfNeeded();
  await expect(complete).toBeEnabled();
  expect(reads).toBe(0);
  await complete.click();
  await expect(page.getByText(/Read counted/)).toBeVisible();
  expect(reads).toBe(1);
});

test("organizer uploads accept a PDF and preserve earlier fields", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/signup/organizer");
  const values = ["Nonprofit Owner", "owner@example.org", "123456789", "Testpass1!", "Testpass1!"];
  for (const [i, value] of values.entries()) await page.locator("form input").nth(i).fill(value);
  await page.getByRole("button", { name: /Continue/ }).click();
  await page.locator("form input").nth(0).fill("Wetland Trust");
  await page.locator("form input").nth(1).fill("123456789");
  await page.getByRole("button", { name: /Continue/ }).click();
  const field = page.getByLabel(/Registration certificate/);
  await expect(field).toHaveAttribute("accept", ".pdf,application/pdf");
  await field.setInputFiles({ name: "badge.png", mimeType: "image/png", buffer: Buffer.from("fixture") });
  await expect(page.getByRole("alert").filter({ hasText: "Choose" })).toContainText("PDF");
  await field.setInputFiles({ name: "large.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(10 * 1024 * 1024 + 1) });
  await expect(page.getByRole("alert").filter({ hasText: "Choose" })).toContainText("10 MB");
  await field.setInputFiles({ name: "valid.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.5") });
  await expect(page.getByText("valid.pdf")).toBeVisible();
  await page.getByRole("button", { name: /Back/ }).click();
  await expect(page.locator("form input").first()).toHaveValue("Wetland Trust");
});

test("search handles missing suggestions and displays publisher names", async ({ page, context }) => {
  await context.addCookies([{name:"auth_token",value:"qa",url:"http://127.0.0.1:39586"}]);
  let results = { articles: [], organizations: [] as {public_id: string; name: string; description: string}[], total: 0 };
  await page.route("**/search?q=*", route => route.request().resourceType() === "fetch"
    ? route.fulfill({json:{data:{results}}}) : route.continue());
  await page.goto("/search?q=empty");
  await expect(page.getByText("No results found.")).toBeVisible();
  results = { articles: [], organizations: [{ public_id:"org-1", name:"Wetland Trust", description:"Restore habitats" }], total: 1 };
  await page.goto("/search?q=wetland");
  await expect(page.getByText("Wetland Trust")).toBeVisible();
  await expect(page.getByText("Restore habitats")).toBeVisible();
});

test("guest sees the support reference", async ({page}) => {
  await page.goto("/contact");
  await page.getByLabel("Your name").fill("Reader");
  await page.getByLabel("Email", {exact:true}).fill("reader@example.org");
  await page.getByLabel("Subject").fill("Invoice question");
  await page.getByLabel("Message", {exact:true}).fill("Please check my invoice.");
  await page.getByRole("button", {name:"Send message"}).click();
  await expect(page.getByRole("status")).toContainText("qa-receipt");
});
