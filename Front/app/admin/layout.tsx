"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ArrowUpRight, Building2, ChartNoAxesCombined, CreditCard, HandCoins, History,
  Inbox, LayoutDashboard, LogOut, Menu, Newspaper, Settings2, Users, X,
} from "lucide-react";
import { Brand } from "@/components/PublicNav";
import { clearAdminToken } from "@/lib/auth";
import { adminFetch } from "@/lib/api";
import s from "./admin.module.css";

const sections = [
  [
    ["dashboard", "Dashboard", LayoutDashboard],
    ["analytics", "Analytics", ChartNoAxesCombined],
  ],
  [
    ["organizations", "Organizations", Building2],
    ["users", "Users", Users],
    ["articles", "Articles", Newspaper],
    ["support", "Support", Inbox],
  ],
  [
    ["subscriptions", "Subscriptions", CreditCard],
    ["payouts", "Payouts", HandCoins],
  ],
  [
    ["audit", "Audit log", History],
    ["settings", "Settings", Settings2],
  ],
] as const;

async function handleLogout() {
  try { await adminFetch("/auth/logout", { method: "POST" }); } catch { /* Also clear an expired session. */ }
  clearAdminToken();
  window.location.replace("/login");
}

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const current = usePathname().split("/")[2];
  const drawer = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const wide = window.matchMedia("(min-width: 961px)");
    const close = () => drawer.current?.close();
    wide.addEventListener("change", close);
    return () => wide.removeEventListener("change", close);
  }, []);

  const sidebar = (
    <div className={s.sidebar}>
      <div className={s.identity}>
        <Brand />
        <span>Admin</span>
        <button className={s.toggle} aria-label="Close menu" onClick={() => drawer.current?.close()}><X /></button>
      </div>
      <nav aria-label="Administration">
        {sections.map(group => (
          <div className={s.group} key={group[0][0]}>
            {group.map(([route, label, Icon]) => (
              <Link key={route} href={"/admin/" + route} aria-current={current === route ? "page" : undefined}
                onClick={() => drawer.current?.close()}>
                <Icon aria-hidden size={19} />{label}
              </Link>
            ))}
          </div>
        ))}
      </nav>
      <div className={s.bottom}>
        <Link href="/"><ArrowUpRight aria-hidden size={19} />View site</Link>
        <button onClick={handleLogout}><LogOut aria-hidden size={19} />Sign out</button>
      </div>
    </div>
  );

  return (
    <div className={s.shell}>
      <a className={s.skip} href="#admin-content">Skip to content</a>
      <aside className={s.rail}>{sidebar}</aside>
      <header className={s.mobile}>
        <Brand /><span>Admin</span>
        <button className={s.toggle} aria-label="Open menu" aria-haspopup="dialog" onClick={() => drawer.current?.showModal()}><Menu /></button>
      </header>
      <dialog ref={drawer} aria-label="Admin menu" className={s.drawer} onClick={e => {
        if (e.target === e.currentTarget) drawer.current?.close();
      }}>{sidebar}</dialog>
      <main className={s.content} id="admin-content" tabIndex={-1}>{children}</main>
    </div>
  );
}
