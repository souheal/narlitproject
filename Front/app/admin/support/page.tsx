"use client";

import { useEffect, useState } from "react";
import { adminFetch } from "@/lib/api";

type Ticket = { public_id: string; subject: string; email: string; status: string; message: string; created_at: string; mine: boolean };

export default function Inbox() {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [page, setPage] = useState(1);
  const [last, setLast] = useState(1);
  const [reload, refresh] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    adminFetch("/admin/support?page=" + page, {signal: abort.signal}).then(async res => {
      if (!res.ok) throw new Error();
      const { data } = await res.json();
      if (abort.signal.aborted) return;
      setTickets(data.tickets.data);
      setLast(data.tickets.last_page);
      setPage(n => Math.min(data.tickets.last_page, n));
      setBusy(false);
    }).catch(() => { if (!abort.signal.aborted) { setError("Unable to load tickets."); setBusy(false); } });
    return () => abort.abort();
  }, [page, reload]);

  async function act(ticket: Ticket, action: string) {
    setBusy(true);
    setError("");
    try {
      const res = await adminFetch("/admin/support/" + ticket.public_id, { method: "PATCH", body: JSON.stringify({ action }) });
      if (!res.ok) setError((await res.json()).message);
    } catch { setError("Could not update ticket."); }
    finally { refresh(n => n + 1); }
  }

  return <section style={{ padding: 24, maxWidth: 960, overflowWrap: "anywhere" }}>
    <h1>Support inbox</h1>
    <p>Claim a request, reply from the support mailbox, then mark it resolved.</p>
    <button className="hm-pager-btn" disabled={busy} onClick={() => { setError(""); refresh(n => n + 1); }}>Refresh</button>
    {error && <p role="alert">{error}</p>}
    {!busy && !error && !tickets.length && <p>No open requests.</p>}
    {tickets.map(ticket => <article className="hm-panel" key={ticket.public_id} style={{padding:20, marginBlock:16}}>
      <small>{new Date(ticket.created_at).toLocaleString()} · {ticket.public_id}</small>
      <h2>{ticket.subject}</h2><p style={{whiteSpace:"pre-wrap"}}>{ticket.message}</p>
      <div style={{display:"flex", gap:16, alignItems:"center", flexWrap:"wrap"}}>
        {ticket.mine ? <>
          <a className="su-link" href={"mailto:" + encodeURIComponent(ticket.email).replace("%40", "@") + "?subject=" + encodeURIComponent("NarLit " + ticket.public_id)}>Reply to {ticket.email}</a>
          <button className="hm-article-btn" disabled={busy} onClick={() => act(ticket,"resolve")}>Mark resolved</button>
          <button className="hm-pager-btn" disabled={busy} onClick={() => act(ticket,"release")}>Release</button>
        </> : ticket.status === "open" ?
          <button className="hm-article-btn" disabled={busy} onClick={() => act(ticket,"claim")}>Assign to me</button> : "Assigned to another admin"}
      </div>
    </article>)}
    {last > 1 && <div><button disabled={busy || page === 1} onClick={() => setPage(page - 1)}>Previous</button>
      {page} / {last} <button disabled={busy || page === last} onClick={() => setPage(page + 1)}>Next</button></div>}
  </section>;
}
