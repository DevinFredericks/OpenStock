// Spending control. Pure. Prices are entered by the user per model (USD per million tokens) because provider
// prices change; nothing here assumes a price. If a money limit is set and the model has no price, an external
// call is refused: the limit could not be enforced.

import type { ModelPrice } from '@/database/models/ai-settings.model';

export type Limits = { dailyUsd: number | null; monthlyUsd: number | null; dailyRequests: number | null; maxOutputTokens: number };
export type Spend = { todayUsd: number; monthUsd: number; requestsToday: number; unpricedExternalToday: number };

export function priceFor(prices: ModelPrice[], provider: string, model: string): ModelPrice | null {
    return prices.find((p) => p.provider === provider && p.model === model) ?? null;
}

export function costUsd(price: ModelPrice | null, inputTokens: number | null, outputTokens: number | null): number | null {
    if (!price || inputTokens === null || outputTokens === null) return null;
    return (inputTokens * price.inputPerMTokUsd + outputTokens * price.outputPerMTokUsd) / 1_000_000;
}

// Worst case for one call: the whole prompt plus the maximum output.
export function worstCaseUsd(price: ModelPrice | null, promptChars: number, maxOutputTokens: number): number | null {
    if (!price) return null;
    const inputTokens = Math.ceil(promptChars / 3); // conservative: about 4 characters per token for English
    return costUsd(price, inputTokens, maxOutputTokens);
}

export function checkBudget(o: { limits: Limits; spend: Spend; external: boolean; price: ModelPrice | null; promptChars: number }): { ok: true; worstCaseUsd: number | null } | { ok: false; reason: string } {
    const { limits, spend } = o;
    if (limits.dailyRequests !== null && spend.requestsToday >= limits.dailyRequests) return { ok: false, reason: `Daily request limit reached (${limits.dailyRequests})` };
    if (!o.external) return { ok: true, worstCaseUsd: 0 }; // local models cost nothing per call
    const moneyLimited = limits.dailyUsd !== null || limits.monthlyUsd !== null;
    if (moneyLimited && !o.price) return { ok: false, reason: 'This model has no price set in AI settings, so the spending limit cannot be enforced. Add its price per million tokens.' };
    const worst = worstCaseUsd(o.price, o.promptChars, limits.maxOutputTokens);
    if (limits.dailyUsd !== null && worst !== null && spend.todayUsd + worst > limits.dailyUsd) return { ok: false, reason: `Daily spending limit: $${spend.todayUsd.toFixed(2)} spent of $${limits.dailyUsd.toFixed(2)}; this call could cost up to $${worst.toFixed(3)}` };
    if (limits.monthlyUsd !== null && worst !== null && spend.monthUsd + worst > limits.monthlyUsd) return { ok: false, reason: `Monthly spending limit: $${spend.monthUsd.toFixed(2)} spent of $${limits.monthlyUsd.toFixed(2)}` };
    return { ok: true, worstCaseUsd: worst };
}
