"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { adminFetch } from "@/lib/api";
import {
  ArrowUpRight, BookOpen, Building2, ChevronRight, CircleAlert, CreditCard, HandCoins,
  History, Newspaper, RefreshCw, ScrollText, UserRoundMinus, Users, Wallet,
} from "lucide-react";
import { Skeleton } from "@/components/Skeleton";
import { Trends, type Charts } from "./Charts";
import s from "./dashboard.module.css";

interface Overview {
  users: { total: number; active: number; new_this_month: number; new_last_month: number };
  subscriptions: { active: number; mrr: string; arr: string; canceled_this_month: number; churn_rate: number };
  organizations: { total: number; pending: number; approved: number; rejected: number };
  articles: { total: number; published: number; pending_review: number; rejected: number };
  reads: { this_month: number; last_month: number; all_time: number };
  donations: { paid_out_all_time: string; paid_out_this_month: string; pending_payout: string };
  currency: string;
  activity: { label: string; timestamp: string; kind: string }[];
  charts: Charts;
}

function change(current: number, previous: number) {
  if (!previous) return "0 last month";
  const delta = (current - previous) / previous;
  return delta.toLocaleString("en-US", { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" }) + " vs last month";
}

function eventIcon(kind: string) {
  if (kind.includes("subscription")) return CreditCard;
  if (kind.includes("article")) return Newspaper;
  if (kind.includes("org")) return Building2;
  if (kind.includes("payout") || kind.includes("donation")) return HandCoins;
  if (kind.includes("user")) return Users;
  return ScrollText;
}

const count = (n: number) => n.toLocaleString("en-US");

function OverviewContent({ data }: { data: Overview }) {
  const { subscriptions, users, donations, reads, organizations, articles, currency } = data;
  const currencyFormat = new Intl.NumberFormat("en-US", { style: "currency", currency });
  const money = (amount: string | number) => currencyFormat.format(Number(amount));
  const metrics = [
    { label: "Active subscribers", icon: Users, value: count(subscriptions.active), href: "subscriptions",
      hint: count(users.total) + " total users" },
    { label: "Monthly recurring revenue", icon: Wallet, value: money(subscriptions.mrr), href: "subscriptions",
      hint: money(subscriptions.arr) + " annualized" },
    { label: "Reads this month", icon: BookOpen, value: count(reads.this_month), href: "analytics",
      hint: change(reads.this_month, reads.last_month) },
    { label: "Donations paid out", icon: HandCoins, value: money(donations.paid_out_all_time), href: "payouts",
      hint: money(donations.pending_payout) + " pending" },
  ];
  const work = [
    { label: "Organizations", icon: Building2, info: count(organizations.approved) + " of " + count(organizations.total) + " approved",
      href: "organizations?status=pending", value: count(organizations.pending) + " pending", pending: organizations.pending > 0 },
    { label: "Article reviews", icon: Newspaper, info: count(articles.published) + " of " + count(articles.total) + " published",
      href: "articles?status=pending_review", value: count(articles.pending_review) + " pending", pending: articles.pending_review > 0 },
    { label: "Pending payouts", icon: HandCoins, info: money(donations.paid_out_this_month) + " paid this month",
      href: "payouts", value: money(donations.pending_payout), pending: Number(donations.pending_payout) > 0 },
    { label: "Cancellations", icon: UserRoundMinus, info: subscriptions.churn_rate.toFixed(1) + "% monthly churn",
      href: "subscriptions?status=canceled", value: count(subscriptions.canceled_this_month) + " this month" },
  ];

  return (
    <>
      <section className={s.metrics} aria-label="Key figures">
        {metrics.map(({ label, value, hint, icon: Icon, href }) => (
          <Link className={s.metric} href={"/admin/" + href} key={label}>
            <span><i><Icon size={19} aria-hidden /></i>{label}</span>
            <strong>{value}</strong>
            <small>{hint}</small>
          </Link>
        ))}
      </section>
      <Trends charts={data.charts} money={money} currency={currency} />
      <div className={s.details}>
        <section className={s.panel}>
          <header className={s.panelHead}><h2>Review queue</h2></header>
          {work.map(({ label, icon: Icon, info, href, value, pending }) => (
            <Link className={s.item} key={label} href={"/admin/" + href}>
              <Icon size={19} aria-hidden />
              <span><b>{label}</b><small>{info}</small></span>
              <strong data-pending={pending}>{value}</strong>
              <ChevronRight size={16} aria-hidden />
            </Link>
          ))}
        </section>
        <section className={s.panel}>
          <header className={s.panelHead}>
            <h2>Recent activity</h2>
            <Link href="/admin/audit">Audit log <ArrowUpRight size={16} aria-hidden /></Link>
          </header>
          {!data.activity.length ? (
            <div className={s.blank}><History size={25} aria-hidden />No recent activity</div>
          ) : (
            <ul className={s.feed}>
              {data.activity.slice(0, 8).map((event, i) => {
                const Icon = eventIcon(event.kind);
                const date = new Date(event.timestamp);
                return (
                  <li key={event.timestamp + i}>
                    <Icon size={18} aria-hidden />
                    <span><b>{event.label}</b><small>{event.kind.replace(/[_.]/g, " ")}</small></span>
                    <time dateTime={event.timestamp} title={date.toLocaleString()}>
                      {date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                      <small>{date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</small>
                    </time>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
      <footer className={s.totals}>
        <Link href="/admin/users"><b>{count(users.active)} active users</b>
          <span>{count(users.new_this_month)} signups this month · {change(users.new_this_month, users.new_last_month)}</span></Link>
        <Link href="/admin/analytics"><b>{count(reads.all_time)} all-time reads</b>
          <span>View analytics <ArrowUpRight size={15} aria-hidden /></span></Link>
      </footer>
    </>
  );
}

export default function AdminDashboardPage() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [updated, setUpdated] = useState<Date>();
  const [request, setRequest] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const res = await adminFetch("/admin/overview", { signal: controller.signal, cache: "no-store" });
        const payload = await res.json();
        if (!res.ok || !payload.data?.overview) {
          throw new Error(payload.message || "The overview is unavailable.");
        }
        if (controller.signal.aborted) return;
        setOverview(payload.data.overview);
        setUpdated(new Date());
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not load the dashboard.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    load();
    return () => controller.abort();
  }, [request]);

  return (
    <div className={s.dashboard} aria-busy={loading}>
      <header className={s.title}>
        <h1>Platform overview</h1>
        <div>
          <span role="status">{updated && "Updated " + updated.toLocaleString("en-US", {
            month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
          })}</span>
          <button disabled={loading} onClick={() => {
            setError(""); setLoading(true); setRequest(n => n + 1);
          }}><RefreshCw size={16} aria-hidden />{error ? "Try again" : "Refresh"}</button>
        </div>
      </header>
      {error && <p className={s.error} role="alert">
        <CircleAlert size={19} aria-hidden />{error} {overview && "Showing the last successful update."}
      </p>}
      {overview ? <OverviewContent data={overview} /> : loading && (
        <div role="status" aria-label="Loading overview">
          <div className={s.metrics}>
            {[1, 2, 3, 4].map(i => <Skeleton key={i} width="100%" height={152} radius={17} />)}
          </div>
          <div className={s.charts}><Skeleton height={320} radius={17} /><Skeleton height={320} radius={17} /></div>
        </div>
      )}
    </div>
  );
}
