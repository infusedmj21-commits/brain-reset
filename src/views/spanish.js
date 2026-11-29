// Spanish: one of the two daily missions. Stage D adds the timed session, speaking and
// listening; for now it is the Spanish deck with its study, browse and practice tools.
import { renderCards } from './cards.js';

export async function renderSpanish(el, rerender, ctx) {
  return renderCards(el, rerender, { ...ctx, params: [], only: 'es' });
}
