import { inject, pageview, track } from '@vercel/analytics';
import { injectSpeedInsights } from '@vercel/speed-insights';

/**
 * Vercel Web Analytics and Speed Insights, on production builds only.
 * The app lives at one URL, so opening an example or a panel is recorded as a
 * virtual page view (/law/<id>, /law/<id>/me): page views work on the Hobby plan,
 * custom events (track) only on Pro, where they add detail.
 */
const on = import.meta.env.PROD;
const seen = new Set<string>();

export function startAnalytics(): void {
  if (!on) return;
  inject({ mode: 'production' });
  injectSpeedInsights();
}

/** One virtual page view per path per visit. */
export function view(path: string): void {
  if (!on || seen.has(path)) return;
  seen.add(path);
  pageview({ route: path.replace(/\/law\/[^/]+/, '/law/[id]'), path });
}

export function event(name: string, props?: Record<string, string | number | boolean | null>): void {
  if (on) track(name, props);
}
