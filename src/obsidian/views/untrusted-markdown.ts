import { App, Component, loadPrism, MarkdownRenderer, Plugin, setIcon, setTooltip } from 'obsidian';
import { CHART_FENCE } from '../../core/charts/spec';
import { MARK, markUntrustedMarkdown, mayDrawFence, mayDrawMath, unmark } from '../../core/untrusted-markdown';

/**
 * Renders Markdown the model wrote (answers, thoughts, proposed edits). Obsidian
 * runs every plugin's Markdown processors on what it renders, and some of them
 * execute what they find: Dataview's `dataviewjs` blocks and inline `$=` code,
 * Templater's `<%+ %>` commands. A note or web page can get the model to write
 * such text, so here it is only ever shown. Remote images and raw HTML are dealt
 * with in the source, before Obsidian parses it (`src/core/untrusted-markdown.ts`).
 */

/** Blocks drawn in answers: Obsidian's diagrams, Antidian's charts, and its prompt button, which does nothing until it is clicked. */
const DRAWN_IN_ANSWERS: ReadonlySet<string> = new Set(['mermaid', CHART_FENCE, 'antidian']);

/** Before every other processor. Dataview's run at -100, Obsidian's own at 0 and 100. */
const FIRST = Number.MIN_SAFE_INTEGER;

const guards = new Map<HTMLElement, ProcessorGuard>();

/** Call once when the plugin loads: without it nothing is kept from other plugins' processors. */
export function registerUntrustedMarkdown(plugin: Plugin): void {
	plugin.registerMarkdownPostProcessor((el) => {
		if (guards.size === 0) return;
		for (let node: HTMLElement | null = el; node; node = node.parentElement) {
			const guard = guards.get(node);
			if (guard) return guard.hold(el);
		}
	}, FIRST);
}

/** How long a processor may keep an answer from being shown. */
const MAX_WAIT_MS = 3000;

/**
 * `MarkdownRenderer.render` for text the user did not write. What was in `el`
 * stays until the new content is ready. `drawn`: the fenced languages to draw
 * rather than show.
 */
export async function renderUntrustedMarkdown(
	app: App,
	markdown: string,
	el: HTMLElement,
	sourcePath: string,
	component: Component,
	drawn: ReadonlySet<string> = DRAWN_IN_ANSWERS,
): Promise<void> {
	// Processors get this element. It is empty again by the time one that does not
	// finish in time looks through it.
	const holder = el.createDiv();
	holder.detach();
	const guard = new ProcessorGuard(drawn);
	guards.set(holder, guard);
	const rendered = (async () =>
		MarkdownRenderer.render(app, markUntrustedMarkdown(markdown), holder, sourcePath, component))();
	rendered.catch(() => undefined); // One that fails after the wait is over has nobody left to tell.
	let timer = 0;
	const timeout = new Promise<void>((resolve) => {
		timer = window.setTimeout(resolve, MAX_WAIT_MS);
	});
	try {
		await Promise.race([rendered, timeout]);
	} finally {
		window.clearTimeout(timer);
		guards.delete(holder);
		guard.release();
		unmarkElement(holder);
		el.empty();
		el.append(...Array.from(holder.childNodes));
	}
}

/**
 * Takes the text and code out of a rendered element while the processors run,
 * and puts it back afterwards. Only what Obsidian draws itself stays: formulas
 * and the blocks in `drawn`.
 */
class ProcessorGuard {
	private readonly drawn: ReadonlySet<string>;
	private held: { placeholder: HTMLElement; node: Text | HTMLElement }[] = [];

	constructor(drawn: ReadonlySet<string>) {
		this.drawn = drawn;
	}

	hold(el: HTMLElement): void {
		unmarkElement(el);
		for (const math of Array.from(el.querySelectorAll('.math'))) {
			const source = math.textContent ?? '';
			if (!mayDrawMath(source)) math.replaceWith(createEl('code', { text: source }));
		}
		for (const pre of Array.from(el.querySelectorAll('pre'))) {
			const code = pre.querySelector('code');
			if (code && mayDrawFence(languageOf(code), code.textContent ?? '', this.drawn)) continue;
			// Obsidian hides properties with a processor of its own.
			if (pre.hasClass('frontmatter')) pre.hide();
			this.replace(pre);
		}
		const walker = el.doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
		const texts: Text[] = [];
		while (walker.nextNode()) texts.push(walker.currentNode as Text);
		for (const text of texts) {
			if (text.data.trim() && !text.parentElement?.closest('pre, .math')) this.replace(text);
		}
	}

	release(): void {
		for (const { placeholder, node } of this.held.splice(0).reverse()) {
			placeholder.replaceWith(node);
			if (node.instanceOf(HTMLElement)) finishCodeBlock(node);
		}
	}

	private replace(node: Text | HTMLElement): void {
		const placeholder = createSpan();
		node.replaceWith(placeholder);
		this.held.push({ placeholder, node });
	}
}

const languageOf = (code: HTMLElement): string => /(?:^|\s)language-(\S+)/.exec(code.className)?.[1] ?? '';

/** Highlights a code block and adds the copy button, as Obsidian does to the blocks it sees. */
function finishCodeBlock(pre: HTMLElement): void {
	const code = pre.querySelector('code');
	if (!code || pre.hasClass('frontmatter')) return;
	const source = (code.textContent ?? '').replace(/\n$/, '');
	const copy = pre.createEl('button', { cls: 'copy-code-button', attr: { 'aria-label': 'Copy' } });
	setIcon(copy, 'copy');
	copy.addEventListener('click', (evt) => {
		evt.preventDefault();
		void navigator.clipboard.writeText(source).then(() => {
			setIcon(copy, 'check');
			window.setTimeout(() => setIcon(copy, 'copy'), 1000);
		});
	});
	if (!languageOf(code)) return;
	void (loadPrism() as Promise<{ highlightElement(el: Element): void }>).then((prism) => {
		prism.highlightElement(code);
		pre.removeAttribute('tabindex');
		code.addClass('is-loaded');
	});
}

/** Takes the marks out of the rendered text. An image that became a link loses its `!`. */
function unmarkElement(el: HTMLElement): void {
	if (!el.innerHTML.includes(MARK)) return;
	const walker = el.doc.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
	const links: HTMLElement[] = [];
	while (walker.nextNode()) {
		const node = walker.currentNode;
		if (node.instanceOf(HTMLElement)) {
			for (const attr of Array.from(node.attributes)) {
				if (attr.value.includes(MARK)) attr.value = unmark(attr.value);
			}
			continue;
		}
		if (!node.instanceOf(Text) || !node.data.includes(MARK)) continue;
		const next = node.nextSibling;
		if (node.data.endsWith(`!${MARK}`) && next?.instanceOf(HTMLElement) && next.tagName === 'A') {
			node.data = node.data.slice(0, -MARK.length - 1);
			links.push(next);
		}
		node.data = unmark(node.data);
	}
	for (const link of links) {
		if (!link.hasClass('external-link')) continue;
		// An image can have no text, or end it with a size ("|300").
		const text = (link.textContent ?? '').replace(/\|\d+(?:x\d+)?$/, '').trim();
		if (!link.querySelector('*')) link.setText(text || (link.getAttribute('href') ?? 'image'));
		setTooltip(link, 'Image from the web, not loaded. Click to open it.');
	}
}
