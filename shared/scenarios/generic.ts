import type { Impact, Outcome, Persona } from '../types';
import type { StudioMoney } from '../studio-types';

const STATUS_PAIN: Record<string, number> = { prohibited: 1, restricted: 0.55, exempt: 0.12, benefited: 0, unaffected: 0 };

/**
 * Cost model for scenarios built from an uploaded document. It invents nothing: the rupee figure is the amount the
 * document's own text fixes for this resident (as computed by the compiled code), and the ward height follows status.
 */
export function genericImpact(money: StudioMoney | null) {
  return (p: Persona, o: Outcome): Impact => {
    const amt = money ? Number(o.amounts?.[money.amount] ?? 0) * money.sign : 0;
    const monthly = money?.per === '/year' ? amt / 12 : amt;
    const income = Math.max(1, Number(p.monthlyIncomeINR) || 1);
    const pain = Math.min(1, Math.max(STATUS_PAIN[o.status] ?? 0, monthly < 0 ? (-monthly / income) * 3 : 0));
    return { moneyINR: Math.round(amt), commuteDeltaMin: 0, emissions: 0, emissionsWeight: 0, pain };
  };
}
