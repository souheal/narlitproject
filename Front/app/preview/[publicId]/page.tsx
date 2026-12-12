import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import PublicNav from "@/components/PublicNav";
import { apiBase } from "@/lib/plans";
import s from "../../home.module.css";

type Props = { params: Promise<{ publicId: string }> };
const story = cache(async (id: string) => {
  const res = await fetch(apiBase + "/articles/" + encodeURIComponent(id), {
    headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(8000),
  });
  if (res.status === 404) notFound();
  if (!res.ok) throw new Error("Unable to load preview");
  return (await res.json()).data.article;
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { publicId } = await params;
  const article = await story(publicId);
  const title = article.title + " | NarLit";
  const description = article.excerpt || "A story from " + (article.organization?.name || "NarLit");
  const images = [article.cover_image_url ? new URL(article.cover_image_url, apiBase).href : "/narlit-book.webp"];
  return {
    metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://narlit.com"),
    title, description,
    openGraph: { title, description, images, type: "article", url: "/preview/" + publicId },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

export default async function StoryPreview({ params }: Props) {
  const { publicId } = await params;
  const article = await story(publicId);
  return <div className={s.home}>
    <PublicNav />
    <main className={s.preview}>
      <p className={s.kicker}>Story preview · {article.organization?.name || "NarLit"}</p>
      <h1>{article.title}</h1>
      {article.cover_image_url && <img src={new URL(article.cover_image_url, apiBase).href} alt="" />}
      <p>{article.excerpt || "The full story is available to members."}</p>
      <div className={s.actions}>
        <a className={s.primary} href={"/articles/" + encodeURIComponent(publicId)}>Read full story · Members</a>
        <a className={s.secondary} href="/#pricing">See plans</a>
      </div>
    </main>
  </div>;
}
