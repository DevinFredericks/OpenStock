// The snapshot the local IBKR service returns (ibkr-service/mwt_ibkr/broker.py, schemaVersion 1), and a strict
// validator. A snapshot that fails validation is treated as a failed sync: nothing is imported from it.

export type IbContract = {
    conid: number | null;
    secType: string | null;
    symbol: string | null;
    localSymbol: string | null;
    exchange: string | null;
    primaryExchange: string | null;
    currency: string | null;
    multiplier: number;
    expiry: string | null;
    strike: number | null;
    right: string | null;
    tradingClass: string | null;
    longName?: string | null;
    industry?: string | null;
    category?: string | null;
    stockType?: string | null;
};

export type IbPosition = {
    account: string | null;
    contract: IbContract;
    quantity: number | null;
    avgCost: number | null; // per unit
    marketPrice: number | null;
    marketValue: number | null;
    unrealizedPnl: number | null;
    realizedPnl: number | null;
};

export type IbSummary = {
    netLiquidation: number | null;
    totalCash: number | null;
    settledCash: number | null;
    buyingPower: number | null;
    availableFunds: number | null;
    excessLiquidity: number | null;
    grossPositionValue: number | null;
    unrealizedPnl: number | null;
    realizedPnl: number | null;
    accruedCash: number | null;
    initMarginReq: number | null;
    maintMarginReq: number | null;
};

export type IbAccount = {
    accountId: string;
    baseCurrency: string | null;
    summary: IbSummary;
    cash: { currency: string; amount: number | null; rateToBase: number | null }[];
    fxRatesToBase: Record<string, number>;
    positions: IbPosition[];
    complete: { summary: boolean; positions: boolean };
};

export type IbOrder = {
    permId: number | null;
    orderId: number | null;
    clientId: number | null;
    parentId: number | null;
    account: string | null;
    contract: IbContract;
    action: string | null; // BUY / SELL
    orderType: string | null;
    totalQuantity: number | null;
    filled: number | null;
    remaining: number | null;
    avgFillPrice: number | null;
    lmtPrice: number | null;
    auxPrice: number | null;
    trailStopPrice: number | null;
    trailingPercent: number | null;
    tif: string | null;
    goodTillDate: string | null;
    outsideRth: boolean;
    ocaGroup: string | null;
    ocaType: number | null;
    hasConditions: boolean;
    conditions: string | null;
    orderRef: string | null;
    status: string | null;
    whyHeld: string | null;
    active: boolean;
};

export type IbExecution = {
    execId: string | null;
    permId: number | null;
    orderId: number | null;
    clientId: number | null;
    account: string | null;
    contract: IbContract;
    side: string | null; // BOT / SLD
    shares: number | null;
    price: number | null;
    cumQty: number | null;
    avgPrice: number | null;
    time: string | null;
    exchange: string | null;
    orderRef: string | null;
    commission: number | null;
    commissionCurrency: string | null;
    realizedPnl: number | null;
};

export type IbSnapshot = {
    schemaVersion: 1;
    snapshotId: string;
    takenAt: string;
    source: 'ibkr' | 'mock';
    environment: 'paper' | 'live' | 'unknown';
    readOnly: true;
    accounts: IbAccount[];
    openOrders: IbOrder[];
    completedOrders: IbOrder[];
    ordersComplete: boolean;
    executions: IbExecution[];
    executionsComplete: boolean;
    orderSources: Record<string, number>;
    warnings: string[];
    durationMs: number;
};

export const ACCOUNT_ID_PATTERN = /^[A-Z0-9]{3,20}$/;

type Result = { ok: true; snapshot: IbSnapshot } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumOrNull = (v: unknown) => v === null || (typeof v === 'number' && Number.isFinite(v));

function checkContract(c: unknown, where: string): string | null {
    if (!isObj(c)) return `${where}: contract missing`;
    if (!(c.conid === null || Number.isInteger(c.conid))) return `${where}: bad conid`;
    if (typeof c.multiplier !== 'number' || !(c.multiplier > 0)) return `${where}: bad multiplier`;
    return null;
}

// Strict structural check. Numbers must be finite or null: a string or NaN where a number belongs fails the sync.
export function parseSnapshot(json: unknown): Result {
    if (!isObj(json)) return { ok: false, error: 'snapshot is not an object' };
    if (json.schemaVersion !== 1) return { ok: false, error: `unsupported schemaVersion ${String(json.schemaVersion)}` };
    if (json.readOnly !== true) return { ok: false, error: 'service is not in read-only mode' };
    if (typeof json.snapshotId !== 'string' || !json.snapshotId) return { ok: false, error: 'snapshotId missing' };
    if (typeof json.takenAt !== 'string' || Number.isNaN(Date.parse(json.takenAt))) return { ok: false, error: 'takenAt missing' };
    if (json.source !== 'ibkr' && json.source !== 'mock') return { ok: false, error: 'unknown source' };
    if (!Array.isArray(json.accounts) || !Array.isArray(json.openOrders) || !Array.isArray(json.executions)) return { ok: false, error: 'accounts, orders or executions missing' };

    for (const a of json.accounts) {
        if (!isObj(a) || typeof a.accountId !== 'string' || !ACCOUNT_ID_PATTERN.test(a.accountId)) return { ok: false, error: 'bad account id' };
        if (!isObj(a.summary) || !isObj(a.complete) || !Array.isArray(a.positions) || !Array.isArray(a.cash)) return { ok: false, error: `${a.accountId}: account incomplete` };
        for (const v of Object.values(a.summary)) if (!isNumOrNull(v)) return { ok: false, error: `${a.accountId}: non-numeric summary value` };
        for (const p of a.positions) {
            if (!isObj(p)) return { ok: false, error: `${a.accountId}: bad position` };
            const err = checkContract(p.contract, `${a.accountId} position`);
            if (err) return { ok: false, error: err };
            for (const k of ['quantity', 'avgCost', 'marketPrice', 'marketValue', 'unrealizedPnl', 'realizedPnl']) {
                if (!isNumOrNull(p[k])) return { ok: false, error: `${a.accountId}: position ${k} is not a number` };
            }
        }
    }
    for (const o of json.openOrders) {
        if (!isObj(o)) return { ok: false, error: 'bad order' };
        const err = checkContract(o.contract, 'order');
        if (err) return { ok: false, error: err };
        for (const k of ['totalQuantity', 'filled', 'remaining', 'lmtPrice', 'auxPrice', 'trailStopPrice', 'trailingPercent']) {
            if (!isNumOrNull(o[k])) return { ok: false, error: `order ${k} is not a number` };
        }
    }
    for (const e of json.executions) {
        if (!isObj(e) || typeof e.execId !== 'string' || !e.execId) return { ok: false, error: 'execution without execId' };
        const err = checkContract(e.contract, 'execution');
        if (err) return { ok: false, error: err };
    }
    return {
        ok: true,
        snapshot: {
            ...(json as unknown as IbSnapshot),
            completedOrders: Array.isArray(json.completedOrders) ? (json.completedOrders as IbOrder[]) : [],
            warnings: Array.isArray(json.warnings) ? (json.warnings as string[]).map(String) : [],
            orderSources: isObj(json.orderSources) ? (json.orderSources as Record<string, number>) : {},
            executionsComplete: json.executionsComplete !== false,
            ordersComplete: json.ordersComplete === true,
        },
    };
}
