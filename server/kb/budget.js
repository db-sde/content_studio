// The knowledge base's own daily spending limit (KB_DAILY_BUDGET_USD), apart from the writers' (ai/budget.js).
import { config } from '../config.js';
import { startOfUtcDay } from '../ai/budget.js';
import { computeCostUsdForUsage } from '../ai/pricing.js';
import { sumKbUsage } from '../repositories/kbRepo.js';

export async function kbBudgetStatus() {
  const budgetUsd = config.limits.kbDailyBudgetUsd;
  const rows = await sumKbUsage(startOfUtcDay());
  const spentUsd = computeCostUsdForUsage(rows.filter(r => !r.batch)) + computeCostUsdForUsage(rows.filter(r => r.batch)) / 2;
  return { spentUsd, budgetUsd, exceeded: budgetUsd > 0 && spentUsd >= budgetUsd };
}
