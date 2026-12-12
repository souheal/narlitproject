"use client";

import Image from "next/image";
import { motion, useReducedMotion, useSpring } from "motion/react";
import s from "@/app/home.module.css";

export default function BookArt() {
  const reduced = useReducedMotion();
  const x = useSpring(0, { stiffness: 85, damping: 20 });
  const y = useSpring(0, { stiffness: 85, damping: 20 });

  return <div className={s.art} onPointerMove={e => {
    if (reduced || e.pointerType !== "mouse") return;
    const rect = e.currentTarget.getBoundingClientRect();
    x.set(((e.clientX - rect.left) / rect.width - .5) * 18);
    y.set(((e.clientY - rect.top) / rect.height - .5) * 14);
  }} onPointerLeave={() => { x.set(0); y.set(0); }}>
    <motion.div style={{ x, y }}>
      <Image src="/narlit-book.webp" alt="A river spills from an open book where a family plants a tree by a lighthouse."
        width={1340} height={1072} unoptimized preload />
    </motion.div>
  </div>;
}

export function ReloadPlans() {
  return <button className="hm-pager-btn" onClick={() => window.location.reload()}>Reload pricing</button>;
}
