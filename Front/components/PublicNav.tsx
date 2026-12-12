"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Menu, X } from "lucide-react";
import "@fontsource-variable/dm-sans";
import "@fontsource-variable/fraunces";
import s from "@/app/home.module.css";

export function Brand() {
  return <a className={s.brand} href="/" aria-label="NarLit home">
    <img width="44" height="44" src="/logo.png" alt="" />NarLit
  </a>;
}

export default function PublicNav() {
  const [open, setOpen] = useState(false);
  const [dashboard, setDashboard] = useState("");
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const has = (key: string) => document.cookie.split("; ").some(c => c.startsWith(key + "="));
    if (has("admin_token")) setDashboard("/admin/dashboard");
    else if (has("auth_token")) setDashboard(document.cookie.includes("auth_role=organization") ? "/organization/dashboard" : "/dashboard");
  }, []);
  return (
    <header className={s.header} onKeyDown={e => {
      if (e.key === "Escape" && open) { setOpen(false); toggle.current?.focus(); }
    }} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <div className={s.bar}>
        <Brand />
        <button type="button" className={s.menu} ref={toggle} aria-expanded={open} aria-controls="public-links"
          aria-label={open ? "Close menu" : "Open menu"} onClick={() => setOpen(!open)}>
          {open ? <X /> : <Menu />}
        </button>
        <nav className={s.links} id="public-links" data-open={open} aria-label="Main" onClick={() => setOpen(false)}>
          <a href="/#how-it-works">How it works</a>
          <a href="/#pricing">Pricing</a>
          <a href="/#nonprofits">Nonprofits</a>
          <a href="/about">About</a>
          <a href="/contact">Contact</a>
          {!dashboard && <a className={s.login} href="/login">Sign in</a>}
          <a href={dashboard || "/signup"} className={s.primary}>
            {dashboard ? "Dashboard" : "Get started"} <ArrowUpRight size={17} />
          </a>
        </nav>
      </div>
    </header>
  );
}
