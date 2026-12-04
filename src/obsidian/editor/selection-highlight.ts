import { type Extension, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view';

const HIGHLIGHT_KEY = 'antidian-selection';
const HIGHLIGHT_ACTIVE_CLASS = 'antidian-selection-highlight-active';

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

function dispatchHighlightEffect(
	editorView: EditorView,
	buildEffects: () => StateEffect<unknown>[],
): void {
	const run = () => {
		if (!editorView.dom.isConnected) return;
		editorView.dispatch({ effects: buildEffects() });
	};
	try {
		run();
	} catch {
		// Focus/blur transitions inside CM6 can lock synchronous dispatch; retry next frame.
		const win = editorView.dom.ownerDocument.defaultView ?? window;
		win.requestAnimationFrame(() => {
			try {
				run();
			} catch {
				// Ignore if the EditorView has already been destroyed.
			}
		});
	}
}

/** Shows a persistent selection highlight mark inside a CM6 EditorView. */
export function showEditorSelectionHighlight(
	editorView: EditorView,
	from: number,
	to: number,
): void {
	if (from >= to || !editorView.dom.isConnected) return;
	const installed = editorView.state.field(selectionHighlightField, false);
	if (installed === undefined) {
		// Install the StateField in its own transaction first so CM6 does not drop the mark effect.
		dispatchHighlightEffect(editorView, () => [
			StateEffect.appendConfig.of(selectionHighlightField),
			showSelectionHighlightEffect.of({ from, to }),
		]);
		const win = editorView.dom.ownerDocument.defaultView ?? window;
		win.requestAnimationFrame(() => {
			if (!editorView.dom.isConnected) return;
			const fieldAfter = editorView.state.field(selectionHighlightField, false);
			if (fieldAfter && fieldAfter.size === 0) {
				dispatchHighlightEffect(editorView, () => [
					showSelectionHighlightEffect.of({ from, to }),
				]);
			}
		});
		return;
	}
	// Skip redundant dispatch if this exact span is already highlighted.
	let alreadyHighlighted = false;
	installed.between(0, editorView.state.doc.length, (rFrom, rTo) => {
		if (rFrom === from && rTo === to) alreadyHighlighted = true;
	});
	if (alreadyHighlighted) return;

	dispatchHighlightEffect(editorView, () => [
		showSelectionHighlightEffect.of({ from, to }),
	]);
}

/** Clears the persistent CM6 selection highlight mark. */
export function hideEditorSelectionHighlight(editorView: EditorView): void {
	try {
		const installed = editorView.state.field(selectionHighlightField, false);
		if (installed && installed.size > 0) {
			dispatchHighlightEffect(editorView, () => [
				hideSelectionHighlightEffect.of(null),
			]);
		}
	} catch {
		// Ignore if the EditorView has already been destroyed.
	}
}

let activeHighlightBody: HTMLElement | null = null;

function getCssHighlights(): CustomHighlightRegistry | null {
	if (typeof CSS === 'undefined') return null;
	return (CSS as unknown as { highlights?: CustomHighlightRegistry }).highlights ?? null;
}

/** Shows a CSS Custom Highlight for Reading View DOM ranges when unfocused. */
export function showDomSelectionHighlight(ranges: Range[]): void {
	const valid = ranges.filter((r) => r.startContainer.isConnected);
	if (valid.length === 0) {
		hideDomSelectionHighlight();
		return;
	}
	const highlights = getCssHighlights();
	const doc = valid[0]?.startContainer.ownerDocument;
	const win = doc?.defaultView as unknown as { Highlight?: CustomHighlightConstructor } | null;
	const HighlightCtor =
		win?.Highlight ??
		(typeof window !== 'undefined'
			? (window as unknown as { Highlight?: CustomHighlightConstructor }).Highlight
			: undefined);
	if (!highlights || !HighlightCtor) return;

	try {
		highlights.set(HIGHLIGHT_KEY, new HighlightCtor(...valid));
		const body = doc?.body ?? null;
		if (activeHighlightBody && activeHighlightBody !== body) {
			activeHighlightBody.removeClass(HIGHLIGHT_ACTIVE_CLASS);
		}
		activeHighlightBody = body;
		activeHighlightBody?.addClass(HIGHLIGHT_ACTIVE_CLASS);
	} catch {
		// Ignore unsupported custom highlight environments.
	}
}

/** Clears any active Reading View CSS Custom Highlight. */
export function hideDomSelectionHighlight(): void {
	getCssHighlights()?.delete(HIGHLIGHT_KEY);
	activeHighlightBody?.removeClass(HIGHLIGHT_ACTIVE_CLASS);
	activeHighlightBody = null;
}
