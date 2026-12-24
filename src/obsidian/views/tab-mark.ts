import { setIcon, setTooltip } from 'obsidian';
import { describeTab, type TabActivity, type TabState } from './tab-state';

/** Each state has its own shape, so none is told by color alone. Answering is a dot drawn in CSS. */
const ICONS: Record<TabState, string | null> = {
	asking: 'message-circle-question',
	review: 'pencil',
	answering: null,
	unseen: 'check',
};

/** Adds the mark for what a conversation needs, if anything; the same in the tab list and the conversation list. */
export function renderTabMark(parent: HTMLElement, activity: TabActivity): void {
	const mark = describeTab(activity);
	if (!mark) return;
	const el = parent.createSpan({ cls: `antidian-tab-mark is-${mark.state}`, attr: { role: 'img' } });
	const icon = ICONS[mark.state];
	if (icon) setIcon(el, icon);
	// Also its accessible name.
	setTooltip(el, mark.label);
}
