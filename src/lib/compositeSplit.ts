// Splitting a composite widget into Cockpit panes (the pane menu's "Split into panes"): each of its panels becomes a
// widget of its own, a built-in panel the built-in widget itself, any other a single custom widget with the card's
// settings filled in where the panel sets none (as the card draws it: panelModel's cardPanels). The composite stays
// in the widget library; only its pane is replaced (dashboardStore's splitCompositeInCockpit).

import type { CustomWidgetDefinition } from '../types/widget';
import { builtinPanelId } from './builtinWidgets';
import { MAX_PANELS, sanitizeWidgetDefinition } from './widgetValidation';

export interface CompositeSplitPlan {
  /** New custom widgets, one for each panel that isn't a built-in. */
  defs: CustomWidgetDefinition[];
  /** What each panel becomes, in order: the widget to place, and the panel's width in twelfths (its pane's share). */
  parts: { widgetId: string; span: number }[];
}

/** The plan for a composite, or null when it isn't one or has no panels to split. `makeId` names the new widgets. */
export function planCompositeSplit(
  def: CustomWidgetDefinition | undefined,
  makeId: (index: number) => string
): CompositeSplitPlan | null {
  if (!def || def.displayType !== 'composite') return null;
  const defs: CustomWidgetDefinition[] = [];
  const parts: CompositeSplitPlan['parts'] = [];
  (def.panels ?? []).slice(0, MAX_PANELS).forEach((p, i) => {
    const span = Math.max(1, Math.min(12, Math.round(p.span ?? 12)));
    if (p.displayType === 'builtin') {
      const id = builtinPanelId(p.widgetId);
      if (id) parts.push({ widgetId: id, span });
      return;
    }
    const { title, span: _span, ...settings } = p;
    const single = sanitizeWidgetDefinition(
      {
        ...settings,
        id: makeId(i),
        name: title?.trim() || `${def.name} ${i + 1}`,
        description: '',
        category: def.category,
        ...((p.colorScheme ?? def.colorScheme) ? { colorScheme: p.colorScheme ?? def.colorScheme } : {}),
        ...((p.staleAfterSec ?? def.staleAfterSec) !== undefined
          ? { staleAfterSec: p.staleAfterSec ?? def.staleAfterSec }
          : {}),
      } as CustomWidgetDefinition,
      { forceConfirmation: false }
    );
    defs.push(single);
    parts.push({ widgetId: single.id, span });
  });
  return parts.length ? { defs, parts } : null;
}
