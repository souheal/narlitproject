import { ArrowRight, ArrowUpRight, Asterisk, BookOpen, GraduationCap, HandHeart, HeartPulse, House, Leaf, LibraryBig, Sprout, Wheat } from "lucide-react";
import PublicNav, { Brand } from "@/components/PublicNav";
import BlurText from "@/components/BlurText";
import BookArt, { ReloadPlans } from "@/components/BookArt";
import { apiBase, dollars, getPlans, savings } from "@/lib/plans";
import s from "./home.module.css";

const causes = [
  [Leaf, "Environment"], [GraduationCap, "Education"], [HeartPulse, "Health"],
  [Wheat, "Food security"], [House, "Housing"], [HandHeart, "Human rights"],
] as const;

const steps = [
  [LibraryBig, "Join the library", "Choose a membership for unlimited access to stories from participating nonprofits."],
  [BookOpen, "Follow your curiosity", "Read about the work that matters to you, in the words of the people doing it."],
  [Sprout, "Direct the funding", "Each qualifying read helps determine how the monthly fund is shared among nonprofits."],
] as const;

type Story = { public_id: string; title: string; excerpt?: string; category?: string; organization?: { name: string }; cover_image_url?: string };
type Group = { public_id: string; name: string; description?: string };

async function publicData<T>(path: string): Promise<T | null> {
  try {
    const result = await fetch(apiBase + path, {
      next: { revalidate: 120 }, headers: { Accept: "application/json" }, signal: AbortSignal.timeout(4000),
    });
    return result.ok ? (await result.json()).data : null;
  } catch {
    return null;
  }
}

export default async function Home() {
  const [plans, settings, feed, directory] = await Promise.all([
    getPlans(AbortSignal.timeout(4000)).catch(() => []),
    publicData<{ impact_split: { nonprofit_percentage: number } }>("/settings/public"),
    publicData<{ articles: Story[] }>("/articles/featured?limit=3"),
    publicData<{ organizations: { data: Group[] } }>("/organizations?per_page=6"),
  ]);
  const share = settings?.impact_split?.nonprofit_percentage;
  const stories = Array.isArray(feed?.articles) ? feed.articles : [];
  const groups = Array.isArray(directory?.organizations?.data) ? directory.organizations.data : [];
  const monthly = plans.find(plan => plan.billing_interval === "monthly");
  return (
    <div className={s.home}>
      <PublicNav />
      <main>
        <section className={s.hero}>
          <div className={s.copy}>
            <p className={s.kicker}><Asterisk aria-hidden size={24} strokeWidth={3.2} /> Reading with purpose</p>
            <h1 className={s.headline}>
              <BlurText text="Read stories." delay={85} direction="bottom" distance={18} trigger="load" />
              <span className={s.ink}>
                <BlurText text="Fund change." delay={120} direction="bottom" distance={22} trigger="load" />
                <svg aria-hidden viewBox="0 0 300 24" preserveAspectRatio="none">
                  <path d="M3 19 Q119 -5 295 11 Q200 7 106 14 L37 21" />
                </svg>
              </span>
            </h1>
            <p className={s.intro}>Discover stories written by nonprofits. Your reading helps decide where a share of your subscription goes.</p>
            <div className={s.actions}>
              <a className={s.primary} href="/signup">Start reading <ArrowRight size={20} /></a>
              <a className={s.secondary} href="/signup/organizer">I’m a nonprofit <ArrowUpRight size={18} /></a>
            </div>
            {monthly && <p className={s.note}>{dollars(monthly.display_price)} a month <span>·</span> Cancel anytime</p>}
          </div>
          <BookArt />
        </section>

        <div className={s.causes} aria-label="Causes">
          <ul>{causes.map(([Icon, name]) => <li key={name}><Icon aria-hidden size={24} strokeWidth={1.7} />{name}</li>)}</ul>
        </div>

        <section id="how-it-works" className={s.section}>
          <p className={s.kicker}>How it works</p>
          <h2>From the page to the field.</h2>
          <div className={s.grid}>
            {steps.map(([Icon, title, text], i) => <div key={title} className={s.step}>
              <div><Icon size={32} aria-hidden strokeWidth={1.6} /><span>0{i + 1}</span></div>
              <h3>{title}</h3><p>{text}</p>
            </div>)}
          </div>
        </section>

        {stories.length > 0 && <section className={s.feed}>
          <div className={s.section}>
            <p className={s.kicker}>From the library</p>
            <h2>A few pages to explore.</h2>
            <div className={s.grid}>
              {stories.map((story) => <a className={s.story} href={"/preview/" + encodeURIComponent(story.public_id)} key={story.public_id}>
                {story.cover_image_url && <img alt="" loading="lazy" src={new URL(story.cover_image_url, apiBase).href} />}
                <small>{story.category} {story.organization?.name && " / " + story.organization.name}</small>
                <h3>{story.title}</h3>
                {story.excerpt && <p>{story.excerpt}</p>}
                <b>Read preview <ArrowRight size={17} /></b>
              </a>)}
            </div>
          </div>
        </section>}

        <section id="pricing" className={s.section + " " + s.pricing}>
          <div>
            <p className={s.kicker}>Pricing</p>
            <h2>One membership.<br />Every story.</h2>
            <p>Read as much as you like. Cancel before your next renewal and keep access through the end of the paid period.</p>
            {typeof share === "number" && <p><strong>{share}% of net subscription revenue</strong> goes to the nonprofit fund.</p>}
          </div>
          <div className={s.options}>
            {plans.map(plan => <div key={plan.key} className={s.plan}>
              <div><h3>{plan.name}</h3>{savings(plan, plans) && <strong>{savings(plan, plans)}</strong>}</div>
              <p><b>{dollars(plan.display_price)}</b> / {plan.billing_interval === "yearly" ? "year" : "month"}</p>
              <a className={s.primary} href={"/signup?plan=" + encodeURIComponent(plan.key)}>Choose {plan.name.toLowerCase()} <ArrowRight size={18} /></a>
            </div>)}
            {!plans.length && <p>Plans are currently unavailable. <ReloadPlans /></p>}
          </div>
        </section>

        <section id="nonprofits" className={s.partner}>
          <div className={s.section}>
            <p className={s.kicker}>For nonprofits</p>
            <h2>Who tells your story?</h2>
            <p>Share first-hand accounts of your work, reach new readers and earn a share of the monthly fund.</p>
            <a className={s.primary} href="/signup/organizer">Apply as a nonprofit <ArrowUpRight size={18} /></a>
            {groups.length > 0 && <div className={s.directory}><h3>Meet participating nonprofits</h3>
              {groups.map(group => <details key={group.public_id}>
                <summary>{group.name}</summary>
                <p>{group.description || "Participating NarLit nonprofit"}</p>
                <a className={s.secondary} href={"/organizations/" + group.public_id}>Sign in to view stories <ArrowRight size={16} /></a>
              </details>)}
            </div>}
          </div>
        </section>
      </main>
      <footer className={s.footer}>
        <Brand /><a href="/about">About</a><a href="/contact">Contact</a><a href="/terms">Terms</a>
        <a href="/privacy">Privacy</a><a href="/cookies">Cookies</a>
        <span>© {new Date().getFullYear()} NarLit</span>
      </footer>
    </div>
  );
}
