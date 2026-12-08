import { type Extension, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view';

const HIGHLIGHT_KEY = 'antidian-selection';

type CustomHighlightRegistry = {
	delete: (name: string) => boolean;
	set: (name: string, highlight: unknown) => void;
};

type CustomHighlightConstructor = new (...ranges: Range[]) => unknown;

const showSelectionHighlightEffect = StateEffect.define<{ from: number; to: number }>();
const hideSelectionHighlightEffect = StateEffect.define<null>();

const selectionHighlightField = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update: (deco, tr) => {
		for (const e of tr.effects) {
			if (e.is(showSelectionHighlightEffect)) {
				const len = tr.state.doc.length;
				const from = Math.max(0, Math.min(e.value.from, len));
				const to = Math.max(from, Math.min(e.value.to, len));
				if (from >= to) return Decoration.none;
				const builder = new RangeSetBuilder<Decoration>();
				builder.add(
					from,
					to,
					Decoration.mark({ class: 'antidian-selection-highlight' }),
				);
				return builder.finish();
			}
			if (e.is(hideSelectionHighlightEffect)) {
				return Decoration.none;
			}
		}
		return deco.map(tr.changes);
	},
	provide: (f) => EditorView.decorations.from(f),
});

/** CM6 extension installed by the plugin to keep editor selection visible while unfocused. */
export function getSelectionHighlightExtension(): Extension {
	return selectionHighlightField;
}

interface PendingHighlight {
	win: Window;
	id: number;
}
const pendingHighlights = new Map<EditorView, PendingHighlight>();

function cancelHighlightRetry(view: EditorView): void {
	const pending = pendingHighlights.get(view);
	if (!pending) return;
	pending.win.cancelAnimationFrame(pending.id);
	pendingHighlights.delete(view);
}

export function cancelHighlightRetriesForWindow(win?: Window): void {
	for (const [view, pending] of pendingHighlights) {
		if (!win || pending.win === win) cancelHighlightRetry(view);
	}
}

function dispatchHighlightEffect(
	view: EditorView,
	effect: StateEffect<unknown>,
	retry: boolean,
): void {
	try {
		view.dispatch({ effects: effect });
	} catch {
		const win = view.dom.ownerDocument.defaultView;
		if (!retry || !win) return;
		const doc = view.state.doc;
		const id = win.requestAnimationFrame(() => {
			pendingHighlights.delete(view);
			if (!view.dom.isConnected || view.state.field(selectionHighlightField, false) === undefined) return;
			// The old offsets are no longer valid if the editor changed before this frame.
			if (effect.is(showSelectionHighlightEffect) && doc !== view.state.doc) return;
			dispatchHighlightEffect(view, effect, false);
		});
		pendingHighlights.set(view, { win, id });
	}
}

/** Shows a mark only in editors that already have the registered plugin extension. */
export function showEditorSelectionHighlight(view: EditorView, from: number, to: number): void {
	cancelHighlightRetry(view);
	if (from >= to || !view.dom.isConnected) return;
	const installed = view.state.field(selectionHighlightField, false);
	if (installed === undefined) return;
	let sameRange = false;
	installed.between(0, view.state.doc.length, (start, end) => {
		if (start === from && end === to) sameRange = true;
	});
	if (!sameRange) dispatchHighlightEffect(view, showSelectionHighlightEffect.of({ from, to }), true);
}

/** Clears the mark, invalidating even callbacks that have not run yet. */
export function hideEditorSelectionHighlight(view: EditorView, retry = true): void {
	cancelHighlightRetry(view);
	if (!view.dom.isConnected) return;
	const installed = view.state.field(selectionHighlightField, false);
	if (installed?.size) dispatchHighlightEffect(view, hideSelectionHighlightEffect.of(null), retry);
}

let activeDomRegistry: CustomHighlightRegistry | null = null;

/** Reading-view ranges use the CSS registry belonging to the note's actual window. */
export function showDomSelectionHighlight(ranges: Range[]): void {
	const doc = ranges[0]?.startContainer.ownerDocument;
	const win = doc?.defaultView as (Window & {
		CSS?: { highlights?: CustomHighlightRegistry };
		Highlight?: CustomHighlightConstructor;
	}) | null | undefined;
	const registry = win?.CSS?.highlights;
	const Highlight = win?.Highlight;
	const valid = ranges.filter((range) => range.startContainer.isConnected &&
		range.endContainer.isConnected && range.startContainer.ownerDocument === doc &&
		range.endContainer.ownerDocument === doc);
	if (!registry || !Highlight || !valid.length) {
		hideDomSelectionHighlight();
		return;
	}
	if (activeDomRegistry !== registry) hideDomSelectionHighlight();
	try {
		registry.set(HIGHLIGHT_KEY, new Highlight(...valid));
		activeDomRegistry = registry;
	} catch {
		hideDomSelectionHighlight();
	}
}

export function hideDomSelectionHighlight(): void {
	activeDomRegistry?.delete(HIGHLIGHT_KEY);
	activeDomRegistry = null;
}
