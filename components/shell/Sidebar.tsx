'use client';

import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { BookOpen, Briefcase, Code2, Compass, Gauge, Info, LayoutDashboard, LifeBuoy, LogOut, Newspaper, NotebookPen, Search, Settings, ShieldAlert, Sparkles, Star, Target, Wallet } from "lucide-react";
import { openSearch } from "@/components/SearchCommand";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import { signOut } from "@/lib/actions/auth.actions";
import { cn } from "@/lib/utils";

type SidebarProps = {
    user: User;
    watchlist: { symbol: string; company: string }[];
};

// Market Wizards Terminal navigation. Market Overview keeps the original dashboard route.
const NAV = [
    { href: '/command-center', label: 'Command Center', icon: Gauge },
    { href: '/portfolio', label: 'Portfolio', icon: Briefcase },
    { href: '/watchlist', label: 'Watchlists', icon: Star },
    { href: '/opportunities', label: 'Opportunities', icon: Target },
    { href: '/deployment', label: 'Capital Deployment', icon: Wallet },
    { href: '/strategies', label: 'Strategies', icon: Compass },
    { href: '/dashboard', label: 'Market Overview', icon: LayoutDashboard },
    { href: '/research', label: 'AI Research', icon: Sparkles },
    { href: '/briefings', label: 'Daily Briefings', icon: Newspaper },
    { href: '/journal', label: 'Investment Journal', icon: NotebookPen },
    { href: '/risk', label: 'Risk Management', icon: ShieldAlert },
    { href: '/settings', label: 'Settings', icon: Settings },
] as const;

const RESOURCES = [
    { href: '/help', label: 'help', icon: LifeBuoy },
    { href: '/api-docs', label: 'apiDocs', icon: Code2 },
    { href: '/about', label: 'about', icon: Info },
    { href: '/terms', label: 'terms', icon: BookOpen },
] as const;

const Sidebar = ({ user, watchlist }: SidebarProps) => {
    const t = useTranslations('Sidebar');
    const pathname = usePathname();
    const router = useRouter();

    const handleSignOut = async () => {
        await signOut();
        router.push('/sign-in');
    };

    return (
        <aside className="sidebar">
            <Link href="/command-center" className="px-2 pt-1 pb-2" aria-label={t('homeAria')}>
                <Image src="/assets/images/logo.png" alt="OpenStock" width={150} height={38} priority />
            </Link>

            <button type="button" onClick={openSearch} className="side-cta">
                <Search className="size-4" strokeWidth={2.5} />
                <span className="flex-1 text-start">{t('searchStocks')}</span>
                <kbd className="kbd bg-on-brand/10">⌘K</kbd>
            </button>

            <nav className="flex flex-col gap-0.5">
                {NAV.map(({ href, label, icon: Icon }) => (
                    <Link key={href} href={href} className={cn('side-item h-8', (pathname === href || pathname.startsWith(`${href}/`)) && 'is-active')}>
                        <Icon /> <span className="flex-1">{label}</span>
                        {href === '/watchlist' && <span className="num text-xs text-faint">{watchlist.length}</span>}
                    </Link>
                ))}
            </nav>

            <div className="flex min-h-0 flex-col gap-1">
                <p className="side-label shrink-0">{t('watching')}</p>
                {watchlist.length === 0 ? (
                    <p className="px-2.5 text-[12.5px] text-faint">{t('watchingEmpty')}</p>
                ) : (
                    <ul className="scrollbar-hide-default flex min-h-0 flex-col gap-0.5 overflow-y-auto">
                        {watchlist.map(({ symbol, company }) => (
                            <li key={symbol}>
                                <Link
                                    href={`/stocks/${symbol}`}
                                    title={company}
                                    className={cn('side-item h-8 font-medium', pathname === `/stocks/${symbol}` && 'is-active')}
                                >
                                    <span className="mono min-w-14 max-w-24 shrink-0 truncate text-[12.5px] font-semibold text-foreground">{symbol}</span>
                                    {company !== symbol && <span dir="auto" className="truncate text-[12.5px] text-faint">{company}</span>}
                                </Link>
                            </li>
                        ))}
                    </ul>
                )}
            </div>

            <div className="mt-auto flex flex-col gap-0.5">
                {RESOURCES.map(({ href, label, icon: Icon }) => (
                    <Link key={href} href={href} className={cn('side-item h-8', pathname === href && 'is-active')}>
                        <Icon /> {t(`resources.${label}`)}
                    </Link>
                ))}
                <LanguageSwitcher />
            </div>

            {/* Attribution required by OpenStock's AGPL-3.0 licence: keep it */}
            <p className="px-2.5 text-[11.5px] leading-snug text-faint">
                Built on{' '}
                <a href="https://github.com/Open-Dev-Society/OpenStock" target="_blank" rel="noopener noreferrer" className="underline decoration-line underline-offset-2 hover:text-muted-foreground">OpenStock</a>
                {' '}by Open Dev Society ·{' '}
                <a href="https://github.com/DevinFredericks/OpenStock/blob/market-wizards-terminal/LICENSE" target="_blank" rel="noopener noreferrer" className="underline decoration-line underline-offset-2 hover:text-muted-foreground">AGPL-3.0</a>
                {' '}·{' '}
                <a href="https://github.com/DevinFredericks/OpenStock/tree/market-wizards-terminal" target="_blank" rel="noopener noreferrer" className="underline decoration-line underline-offset-2 hover:text-muted-foreground">source</a>
            </p>

            <div className="flex items-center gap-2.5 border-t border-line pt-3 px-1">
                <Link href="/profile" className={cn('-m-1 flex min-w-0 flex-1 items-center gap-2.5 rounded-[10px] p-1 transition-colors hover:bg-white/5', pathname === '/profile' && 'bg-white/5')}>
                    <span className="grid size-8 flex-none place-items-center rounded-full bg-brand-soft text-[13px] font-bold text-brand-ink">
                        {user.name?.[0]?.toUpperCase() ?? '?'}
                    </span>
                    <span className="min-w-0 flex-1">
                        <span dir="auto" className="block truncate text-[13px] font-semibold text-foreground rtl:text-right">{user.name}</span>
                        <span dir="auto" className="block truncate text-[12px] text-faint rtl:text-right">{user.email}</span>
                    </span>
                </Link>
                <button type="button" onClick={handleSignOut} className="icon-btn" title={t('signOut')} aria-label={t('signOut')}>
                    <LogOut />
                </button>
            </div>
        </aside>
    );
};

export default Sidebar;
