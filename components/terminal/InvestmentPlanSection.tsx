import Panel from '@/components/Panel';
import PlanForm from '@/components/terminal/PlanForm';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { getCompanyProfile, getTradingViewExchange } from '@/lib/actions/finnhub.actions';
import { getPlansForSymbol } from '@/lib/terminal/portfolio.server';
import { getPricePoints } from '@/lib/terminal/market.server';
import { isYahooSymbol, yahooCurrency } from '@/lib/yahoo';
import type { InstrumentInput } from '@/lib/actions/terminal.actions';

// Persistent investment plan on a stock page. Exchange and currency are prefilled only from real data
// (Finnhub profile / listing, Yahoo exchange currency); when unknown they are left blank for the user to fill.
export default async function InvestmentPlanSection({ symbol }: { symbol: string }) {
    const userId = await requireUserIdForRead();
    const [plans, profile, tvExchange, prices] = await Promise.all([
        getPlansForSymbol(userId, symbol),
        getCompanyProfile(symbol),
        getTradingViewExchange(symbol),
        getPricePoints([symbol]),
    ]);
    const plan = plans[0] ?? null;
    const suffix = symbol.includes('.') ? symbol.split('.').pop()! : '';
    const prefix = symbol.includes(':') ? symbol.split(':')[0] : '';
    const instrument: InstrumentInput = plan
        ? { assetType: plan.instrument.assetType, symbol: plan.instrument.symbol, exchange: plan.instrument.exchange, currency: plan.instrument.currency, name: plan.instrument.name, dataSymbol: plan.instrument.dataSymbol ?? symbol, isin: plan.instrument.isin ?? '', multiplier: String(plan.instrument.multiplier) }
        : {
            assetType: prefix === 'BINANCE' || prefix === 'COINBASE' ? 'crypto' : prefix === 'OANDA' || prefix === 'FX' ? 'forex' : 'stock',
            symbol: symbol.includes(':') ? symbol.split(':')[1] : suffix ? symbol.slice(0, -(suffix.length + 1)) : symbol,
            exchange: tvExchange ?? (suffix || prefix),
            currency: profile?.currency ?? (isYahooSymbol(symbol) ? yahooCurrency(symbol) : ''),
            name: profile?.name ?? '',
            dataSymbol: symbol,
            isin: '',
            multiplier: '1',
        };
    const price = prices[symbol]?.price ?? null;

    return (
        <Panel title="Investment plan" sub={plans.length > 1 ? `${plans.length} plans on this symbol (different listings); showing the latest` : 'Your entry, exit and thesis for this instrument'}>
            <PlanForm key={plan?.id ?? 'new'} plan={plan} instrument={instrument} currentPrice={price} />
        </Panel>
    );
}
