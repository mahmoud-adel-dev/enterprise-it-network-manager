'use client';

import Link from 'next/link';
import {
  Server,
  Network,
  Activity,
  Workflow,
  Globe,
  CheckCircle2,
  AlertTriangle,
  Monitor,
  ShieldCheck,
  LogIn,
  LogOut,
  Radio,
  Cpu,
  Lock,
  Zap,
  ArrowUpRight,
  LayoutDashboard,
  UserCheck,
  Sparkles,
} from 'lucide-react';
import { ThemeToggle } from '@/components/layout/theme-toggle';
import { useLanguage } from '@/lib/i18n/language-context';
import { logoutAction } from '@/app/login/actions';
import { i18n } from './landing-i18n';
import { InteractiveShowcase } from './interactive-showcase';
import { AgentInstallSnippet } from './terminal-demo';

interface LandingPageProps {
  isAuthenticated: boolean;
  userName?: string | null;
  setupDone: boolean;
}

export function LandingPage({ isAuthenticated, userName, setupDone }: LandingPageProps) {
  const { lang, setLang } = useLanguage();
  const t = i18n[lang];
  const isAr = lang === 'ar';

  const primaryHref = !setupDone ? '/setup' : isAuthenticated ? '/dashboard' : '/login';
  const primaryLabel = !setupDone
    ? t.setupAction
    : isAuthenticated
      ? t.dashboardCta
      : t.primaryCta;

  return (
    <div className="min-h-screen bg-background text-foreground selection:bg-primary/20">
      {/* 1. Top Setup Warning Banner (if setup incomplete) */}
      {!setupDone && (
        <div className="bg-amber-500/10 border-b border-amber-500/25 px-4 py-2.5 text-center text-xs text-amber-600 dark:text-amber-400 flex flex-wrap items-center justify-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="font-medium">{t.setupAlert}</span>
          <Link
            href="/setup"
            className="inline-flex items-center gap-1 rounded-md bg-amber-500/20 px-2.5 py-0.5 font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-500/30 transition-colors"
          >
            <span>{t.setupAction}</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      )}

      {/* 2. Sticky Glassmorphic Navbar */}
      <header className="sticky top-0 z-50 border-b border-border/70 bg-background/80 backdrop-blur-xl">
        <div className="container mx-auto flex h-16 items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          {/* Brand Logo */}
          <Link href="/" className="flex items-center gap-3 group shrink-0">
            <div className="relative flex h-9 w-9 items-center justify-center rounded-xl overflow-hidden border border-primary/30 bg-[#0F172A] shadow-sm group-hover:scale-105 transition-transform">
              <img src="/logo.svg" alt="EIT Manager" className="h-9 w-9 object-contain" />
              <span className="absolute -top-0.5 -end-0.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-background" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-bold text-sm sm:text-base tracking-tight text-foreground">
                  Enterprise IT Network Manager
                </span>
                <span className="hidden sm:inline-block rounded-md border border-border/80 bg-secondary/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-muted-foreground">
                  v2.0
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground leading-none mt-0.5">
                {isAr ? 'EIT Manager — إدارة الشبكات والبنية التحتية المؤسسية' : 'EIT Manager — Enterprise Infrastructure Core'}
              </p>
            </div>
          </Link>

          {/* Nav Links (Desktop) */}
          <nav className="hidden lg:flex items-center gap-7 text-xs font-medium text-muted-foreground">
            <a href="#showcase" className="hover:text-foreground transition-colors">
              {t.nav.showcase}
            </a>
            <a href="#architecture" className="hover:text-foreground transition-colors">
              {t.nav.architecture}
            </a>
            <a href="#deployment" className="hover:text-foreground transition-colors">
              {t.nav.deployment}
            </a>
            <a href="#specs" className="hover:text-foreground transition-colors">
              {t.nav.specs}
            </a>
          </nav>

          {/* Right Action Buttons */}
          <div className="flex items-center gap-2">
            {/* Language Switcher */}
            <button
              type="button"
              onClick={() => setLang(isAr ? 'en' : 'ar')}
              className="flex items-center gap-1.5 rounded-lg border border-border/80 bg-secondary/50 px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-secondary transition-colors"
              title={isAr ? 'Switch to English' : 'التحويل إلى العربية'}
            >
              <Globe className="h-3.5 w-3.5 text-primary" />
              <span className="font-mono text-[11px]">{isAr ? 'EN' : 'العربية'}</span>
            </button>

            {/* Dark / Light Theme Toggle */}
            <ThemeToggle />

            {/* Explicit Auth / Console Controls */}
            {isAuthenticated ? (
              <div className="flex items-center gap-2">
                {userName && (
                  <span className="hidden md:inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                    <UserCheck className="h-3.5 w-3.5" />
                    <span className="font-mono">{userName}</span>
                  </span>
                )}
                <Link
                  href="/dashboard"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground shadow-sm hover:bg-primary/90 transition-all"
                >
                  <LayoutDashboard className="h-3.5 w-3.5" />
                  <span>{t.dashboardCta}</span>
                </Link>
                <form action={logoutAction}>
                  <button
                    type="submit"
                    title={t.signOutCta}
                    className="inline-flex items-center gap-1 rounded-lg border border-border/80 bg-card px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-secondary/70 transition-colors"
                  >
                    <LogOut className={`h-3.5 w-3.5 ${isAr ? 'rotate-180' : ''}`} />
                    <span className="hidden xl:inline">{t.signOutCta}</span>
                  </button>
                </form>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                {!setupDone && (
                  <Link
                    href="/login"
                    className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-border/80 bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-secondary/70 transition-colors"
                  >
                    <LogIn className={`h-3.5 w-3.5 text-primary ${isAr ? 'rotate-180' : ''}`} />
                    <span>{t.nav.signIn}</span>
                  </Link>
                )}
                <Link
                  href={primaryHref}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground shadow-sm hover:bg-primary/90 transition-all"
                >
                  <LogIn className={`h-3.5 w-3.5 ${isAr ? 'rotate-180' : ''}`} />
                  <span>{primaryLabel}</span>
                </Link>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* 3. Hero Section (Split NOC Executive Design) */}
      <section className="relative pt-12 pb-16 lg:pt-16 lg:pb-20 overflow-hidden border-b border-border/60">
        {/* Ambient Mesh Gradient Glow */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          <div className="absolute -top-32 start-1/4 h-96 w-96 rounded-full bg-primary/15 blur-[110px]" />
          <div className="absolute top-12 end-1/6 h-80 w-80 rounded-full bg-sky-500/12 blur-[100px]" />
          <div
            className="absolute inset-0 opacity-[0.04] dark:opacity-[0.07]"
            style={{
              backgroundImage:
                'linear-gradient(to right, var(--foreground) 1px, transparent 1px), linear-gradient(to bottom, var(--foreground) 1px, transparent 1px)',
              backgroundSize: '36px 36px',
              maskImage: 'radial-gradient(ellipse 80% 70% at 50% 35%, black 40%, transparent 100%)',
              WebkitMaskImage: 'radial-gradient(ellipse 80% 70% at 50% 35%, black 40%, transparent 100%)',
            }}
          />
        </div>

        <div className="container relative mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            {/* Hero Text & CTAs */}
            <div className="lg:col-span-7 space-y-6 text-center lg:text-start">
              {/* Operational Status Pill */}
              <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400 shadow-xs">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                </span>
                <span>{t.badge}</span>
              </div>

              {/* Main Headline */}
              <h1 className="text-3xl sm:text-5xl xl:text-[3.25rem] font-extrabold tracking-tight text-foreground leading-[1.2]">
                {t.titleMain}{' '}
                <span className="bg-gradient-to-l from-primary via-indigo-500 to-sky-500 bg-clip-text text-transparent">
                  {t.titleHighlight}
                </span>
              </h1>

              {/* Subtitle */}
              <p className="text-sm sm:text-base lg:text-lg text-muted-foreground leading-relaxed max-w-2xl mx-auto lg:mx-0">
                {t.heroSubtitle}
              </p>

              {/* Primary Action Buttons */}
              <div className="flex flex-wrap items-center justify-center lg:justify-start gap-3 pt-1">
                <Link
                  href={primaryHref}
                  className="inline-flex items-center gap-2.5 rounded-xl bg-primary px-6 py-3.5 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/25 hover:bg-primary/90 transition-all hover:-translate-y-0.5 active:translate-y-0"
                >
                  {isAuthenticated ? (
                    <LayoutDashboard className="h-4 w-4" />
                  ) : (
                    <LogIn className={`h-4 w-4 ${isAr ? 'rotate-180' : ''}`} />
                  )}
                  <span>{primaryLabel}</span>
                </Link>

                <a
                  href="#showcase"
                  className="inline-flex items-center gap-2 rounded-xl border border-border/80 bg-card/80 backdrop-blur-sm px-6 py-3.5 text-sm font-semibold text-foreground hover:bg-secondary/80 transition-all"
                >
                  <Activity className="h-4 w-4 text-primary" />
                  <span>{t.secondaryCta}</span>
                </a>

                {!isAuthenticated && !setupDone && (
                  <Link
                    href="/login"
                    className="inline-flex items-center gap-2 rounded-xl border border-border/80 bg-background/80 px-4 py-3.5 text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-secondary/50 transition-all"
                  >
                    <LogIn className={`h-4 w-4 ${isAr ? 'rotate-180' : ''}`} />
                    <span>{t.nav.signIn}</span>
                  </Link>
                )}
              </div>
            </div>

            {/* Hero Right Visual: NOC Quick Architecture & Access Card */}
            <div className="lg:col-span-5">
              <div className="relative rounded-2xl border border-border/80 bg-card/85 backdrop-blur-xl p-5 sm:p-6 shadow-2xl">
                <div className="flex items-center justify-between border-b border-border/60 pb-4 mb-4">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/15 text-primary">
                      <Network className="h-4 w-4" />
                    </div>
                    <div>
                      <h2 className="text-sm font-bold text-foreground">{t.heroCard.title}</h2>
                      <p className="text-[11px] font-mono text-emerald-500 font-semibold flex items-center gap-1.5">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                        {t.heroCard.status}
                      </p>
                    </div>
                  </div>
                  <span className="rounded-md border border-border bg-secondary/70 px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                    RFC1918 LAN
                  </span>
                </div>

                {/* Visual Topology Nodes */}
                <div className="space-y-2.5 mb-5">
                  <div className="flex items-center justify-between rounded-xl border border-border/70 bg-background/70 px-3.5 py-2.5">
                    <div className="flex items-center gap-3">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/10 text-sky-500">
                        <Radio className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-foreground">
                          {isAr ? 'رادار الاكتشاف التلقائي للشبكة' : 'Autonomous Subnet Radar'}
                        </div>
                        <div className="text-[11px] font-mono text-muted-foreground">
                          ARP + ICMP + SNMPv3 • Auto-NIC
                        </div>
                      </div>
                    </div>
                    <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-500">
                      AUTO
                    </span>
                  </div>

                  <div className="flex items-center justify-between rounded-xl border border-border/70 bg-background/70 px-3.5 py-2.5">
                    <div className="flex items-center gap-3">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                        <Cpu className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-foreground">
                          {isAr ? 'ربط منافذ سويتشات Cisco' : 'Cisco Switch Port Mapper'}
                        </div>
                        <div className="text-[11px] font-mono text-muted-foreground">
                          Catalyst L2/L3 • LLDP / MAC / VLAN
                        </div>
                      </div>
                    </div>
                    <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                      802.1Q
                    </span>
                  </div>

                  <div className="flex items-center justify-between rounded-xl border border-border/70 bg-background/70 px-3.5 py-2.5">
                    <div className="flex items-center gap-3">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-500">
                        <ShieldCheck className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-foreground">
                          {isAr ? 'حماية الهوية وخزنة التشفير' : 'Zero-Trust Identity & Vault'}
                        </div>
                        <div className="text-[11px] font-mono text-muted-foreground">
                          AD LDAP • RBAC • AES-256-GCM
                        </div>
                      </div>
                    </div>
                    <span className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-[10px] font-semibold text-indigo-500">
                      TLS 1.3
                    </span>
                  </div>
                </div>

                {/* Direct Portal Shortcuts */}
                <div className="border-t border-border/60 pt-4">
                  <div className="text-[11px] font-semibold text-muted-foreground mb-2.5">
                    {t.heroCard.portalsLabel}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Link
                      href={!setupDone ? '/setup' : '/login'}
                      className="flex items-center justify-between rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-xs font-semibold text-primary hover:bg-primary/20 transition-colors"
                    >
                      <span>{!setupDone ? t.heroCard.portalSetup : t.heroCard.portalLogin}</span>
                      <LogIn className={`h-3.5 w-3.5 ${isAr ? 'rotate-180' : ''}`} />
                    </Link>

                    <Link
                      href="/network/discovery"
                      className="flex items-center justify-between rounded-lg border border-border/80 bg-secondary/50 px-3 py-2 text-xs font-medium text-foreground hover:bg-secondary transition-colors"
                    >
                      <span>{t.heroCard.portalDiscovery}</span>
                      <Sparkles className="h-3.5 w-3.5 text-primary" />
                    </Link>

                    <Link
                      href="/network/topology"
                      className="flex items-center justify-between rounded-lg border border-border/80 bg-secondary/50 px-3 py-2 text-xs font-medium text-foreground hover:bg-secondary transition-colors"
                    >
                      <span>{t.heroCard.portalTopology}</span>
                      <Network className="h-3.5 w-3.5 text-sky-500" />
                    </Link>

                    <Link
                      href="/devices"
                      className="flex items-center justify-between rounded-lg border border-border/80 bg-secondary/50 px-3 py-2 text-xs font-medium text-foreground hover:bg-secondary transition-colors"
                    >
                      <span>{t.heroCard.portalFleet}</span>
                      <Monitor className="h-3.5 w-3.5 text-emerald-500" />
                    </Link>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Quick Metrics Ribbon */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 pt-10 mt-10 border-t border-border/60">
            <div className="group rounded-2xl border border-border/80 bg-card/60 p-4 backdrop-blur-sm hover:border-primary/40 transition-all">
              <div className="flex items-center justify-between mb-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Zap className="h-4 w-4" />
                </span>
                <span className="font-mono text-[10px] text-muted-foreground">SCAN</span>
              </div>
              <div className="text-lg sm:text-xl font-bold text-foreground">
                {t.metrics.discoverySpeed}
              </div>
              <div className="text-xs text-muted-foreground mt-0.5">{t.metrics.discoveryLabel}</div>
            </div>

            <div className="group rounded-2xl border border-border/80 bg-card/60 p-4 backdrop-blur-sm hover:border-emerald-500/40 transition-all">
              <div className="flex items-center justify-between mb-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-500">
                  <ShieldCheck className="h-4 w-4" />
                </span>
                <span className="font-mono text-[10px] text-muted-foreground">LOCAL</span>
              </div>
              <div className="text-lg sm:text-xl font-bold text-emerald-500">
                {t.metrics.airgapped}
              </div>
              <div className="text-xs text-muted-foreground mt-0.5">{t.metrics.airgappedLabel}</div>
            </div>

            <div className="group rounded-2xl border border-border/80 bg-card/60 p-4 backdrop-blur-sm hover:border-sky-500/40 transition-all">
              <div className="flex items-center justify-between mb-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/10 text-sky-500">
                  <Cpu className="h-4 w-4" />
                </span>
                <span className="font-mono text-[10px] text-muted-foreground">AGENT</span>
              </div>
              <div className="text-lg sm:text-xl font-bold text-foreground">
                {t.metrics.agentFootprint}
              </div>
              <div className="text-xs text-muted-foreground mt-0.5">{t.metrics.agentLabel}</div>
            </div>

            <div className="group rounded-2xl border border-border/80 bg-card/60 p-4 backdrop-blur-sm hover:border-primary/40 transition-all">
              <div className="flex items-center justify-between mb-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-500">
                  <Lock className="h-4 w-4" />
                </span>
                <span className="font-mono text-[10px] text-muted-foreground">VAULT</span>
              </div>
              <div className="text-lg sm:text-xl font-bold text-primary">
                {t.metrics.encryption}
              </div>
              <div className="text-xs text-muted-foreground mt-0.5">{t.metrics.encryptionLabel}</div>
            </div>
          </div>
        </div>
      </section>

      {/* 4. Interactive Live Showcase Centerpiece */}
      <InteractiveShowcase lang={lang} />

      {/* 5. Core Architecture & Subsystems Deep-Dive */}
      <section id="architecture" className="py-16 border-t border-border/60 scroll-mt-16 bg-secondary/15">
        <div className="container mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-12 text-center max-w-3xl mx-auto">
            <div className="inline-flex items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-3.5 py-1 text-xs font-semibold text-primary mb-3">
              {t.pillars.tag}
            </div>
            <h2 className="text-2xl sm:text-4xl font-bold tracking-tight text-foreground">
              {t.pillars.title}
            </h2>
            <p className="mt-3 text-sm sm:text-base text-muted-foreground">
              {t.pillars.subtitle}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {[
              {
                num: '01',
                icon: Network,
                title: t.pillars.p1Title,
                desc: t.pillars.p1Desc,
                points: t.pillars.p1Points,
              },
              {
                num: '02',
                icon: Monitor,
                title: t.pillars.p2Title,
                desc: t.pillars.p2Desc,
                points: t.pillars.p2Points,
              },
              {
                num: '03',
                icon: ShieldCheck,
                title: t.pillars.p3Title,
                desc: t.pillars.p3Desc,
                points: t.pillars.p3Points,
              },
              {
                num: '04',
                icon: Workflow,
                title: t.pillars.p4Title,
                desc: t.pillars.p4Desc,
                points: t.pillars.p4Points,
              },
            ].map((pillar) => {
              const Icon = pillar.icon;
              return (
                <div
                  key={pillar.num}
                  className="group rounded-2xl border border-border/80 bg-card/80 p-6 sm:p-8 space-y-4 backdrop-blur-sm hover:border-primary/50 hover:shadow-lg transition-all"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 border border-primary/20 text-primary group-hover:bg-primary group-hover:text-primary-foreground transition-colors">
                        <Icon className="h-5 w-5" />
                      </div>
                      <h3 className="text-base sm:text-lg font-bold text-foreground">
                        {pillar.title}
                      </h3>
                    </div>
                    <span className="font-mono text-xs font-bold text-muted-foreground/60">
                      {pillar.num}
                    </span>
                  </div>
                  <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
                    {pillar.desc}
                  </p>
                  <ul className="space-y-2 pt-3 border-t border-border/60 text-xs">
                    {pillar.points.map((pt, idx) => (
                      <li key={idx} className="flex items-start gap-2 text-foreground/90">
                        <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                        <span>{pt}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 6. Fleet Agent Deployment Section */}
      <section id="deployment" className="py-16 border-t border-border/60 scroll-mt-16">
        <div className="container mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-10 text-center max-w-3xl mx-auto">
            <div className="inline-flex items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-3.5 py-1 text-xs font-semibold text-primary mb-3">
              {t.install.tag}
            </div>
            <h2 className="text-2xl sm:text-4xl font-bold tracking-tight text-foreground">
              {t.install.title}
            </h2>
            <p className="mt-3 text-sm sm:text-base text-muted-foreground">
              {t.install.subtitle}
            </p>
          </div>

          <div className="max-w-4xl mx-auto">
            <AgentInstallSnippet lang={lang} />
          </div>
        </div>
      </section>

      {/* 7. Enterprise Air-Gapped & Security Specifications Table */}
      <section id="specs" className="py-16 border-t border-border/60 scroll-mt-16 bg-secondary/15">
        <div className="container mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-10 text-center max-w-3xl mx-auto">
            <div className="inline-flex items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-3.5 py-1 text-xs font-semibold text-primary mb-3">
              {t.specs.tag}
            </div>
            <h2 className="text-2xl sm:text-4xl font-bold tracking-tight text-foreground">
              {t.specs.title}
            </h2>
            <p className="mt-3 text-sm sm:text-base text-muted-foreground">
              {t.specs.subtitle}
            </p>
          </div>

          <div className="max-w-5xl mx-auto overflow-x-auto rounded-2xl border border-border/80 bg-card/80 shadow-xl backdrop-blur-md">
            <table className="w-full text-start text-xs sm:text-sm">
              <thead className="border-b border-border/80 bg-secondary/50 text-xs text-muted-foreground">
                <tr>
                  <th className="py-3.5 px-5 text-start font-semibold">{t.specs.colFeature}</th>
                  <th className="py-3.5 px-5 text-start font-semibold">{t.specs.colSpec}</th>
                  <th className="py-3.5 px-5 text-start font-semibold">{t.specs.colAdvantage}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {t.specs.rows.map((row, idx) => (
                  <tr key={idx} className="hover:bg-secondary/30 transition-colors">
                    <td className="py-3.5 px-5 font-bold text-foreground">{row.param}</td>
                    <td className="py-3.5 px-5 text-primary font-medium">{row.spec}</td>
                    <td className="py-3.5 px-5 text-muted-foreground">{row.advantage}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* 8. Live System Status Bar */}
      <div className="border-t border-border/80 bg-card/40 py-3 px-4 text-xs">
        <div className="container mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <span className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.8)]" />
              <span className="text-foreground font-medium">{t.footer.systemStatus}</span>
            </span>
            <span className="hidden sm:inline-block text-border">|</span>
            <span className="hidden sm:inline-block font-mono text-muted-foreground">
              DB: SQLite (WAL Mode) • Fast SSD Local
            </span>
          </div>

          <div className="flex items-center gap-4 font-mono text-muted-foreground">
            <span>Daemon: Worker Pool Online</span>
            <span>Security: AES-256 GCM</span>
          </div>
        </div>
      </div>

      {/* 9. Enterprise Footer */}
      <footer className="border-t border-border/80 bg-background/95 py-12 text-xs">
        <div className="container mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-8 pb-8 border-b border-border/60">
            {/* Col 1: Brand Info */}
            <div className="space-y-3 md:col-span-2">
              <div className="flex items-center gap-2">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 border border-primary/20 text-primary">
                  <Server className="h-4 w-4" />
                </div>
                <span className="font-bold text-sm text-foreground">Endpoint Manager</span>
              </div>
              <p className="text-muted-foreground max-w-sm leading-relaxed">
                {t.footer.desc}
              </p>
              <div className="inline-block rounded-md border border-border/70 bg-secondary/50 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                {t.footer.localDeployment}
              </div>
            </div>

            {/* Col 2: Navigation Links */}
            <div className="space-y-2.5">
              <div className="text-xs font-bold text-foreground">
                {isAr ? 'بوابات النظام' : 'Console Portals'}
              </div>
              <ul className="space-y-1.5 text-muted-foreground">
                <li>
                  <Link href="/login" className="hover:text-foreground transition-colors">
                    {isAr ? 'تسجيل الدخول للمنصة' : 'Administrator Sign In'}
                  </Link>
                </li>
                <li>
                  <Link href="/dashboard" className="hover:text-foreground transition-colors">
                    {isAr ? 'لوحة المراقبة الرئيسية' : 'Operational Dashboard'}
                  </Link>
                </li>
                <li>
                  <Link href="/devices" className="hover:text-foreground transition-colors">
                    {isAr ? 'إدارة أجهزة الأسطول' : 'Fleet Device Inventory'}
                  </Link>
                </li>
                <li>
                  <Link href="/network/infrastructure" className="hover:text-foreground transition-colors">
                    {isAr ? 'أجهزة الشبكة والسويتشات' : 'Switch & Infrastructure'}
                  </Link>
                </li>
              </ul>
            </div>

            {/* Col 3: Operations & Compliance */}
            <div className="space-y-2.5">
              <div className="text-xs font-bold text-foreground">
                {isAr ? 'التدقيق والأمان' : 'Security & Audit'}
              </div>
              <ul className="space-y-1.5 text-muted-foreground">
                <li>
                  <Link href="/audit" className="hover:text-foreground transition-colors">
                    {isAr ? 'سجل العمليات والتدقيق' : 'Immutable Audit Log'}
                  </Link>
                </li>
                <li>
                  <Link href="/reports" className="hover:text-foreground transition-colors">
                    {isAr ? 'تقارير الامتثال المؤسسي' : 'Compliance Reports'}
                  </Link>
                </li>
                <li>
                  <Link href="/network/discovery" className="hover:text-foreground transition-colors">
                    {isAr ? 'رادار استكشاف الشبكة' : 'Subnet Discovery Run'}
                  </Link>
                </li>
                <li>
                  <Link href="/admin/system-health" className="hover:text-foreground transition-colors">
                    {isAr ? 'مؤشرات كفاءة السيرفر' : 'System Health Monitor'}
                  </Link>
                </li>
              </ul>
            </div>
          </div>

          <div className="pt-8 flex flex-wrap items-center justify-between gap-4 text-muted-foreground text-[11px]">
            <div>
              &copy; {new Date().getFullYear()} Endpoint Manager. {t.footer.allRights}
            </div>
            <div className="font-mono">
              v1.0.0 Enterprise Edition • Local Air-Gapped Network
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
