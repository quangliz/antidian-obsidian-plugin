import { type App, type Menu, Notice } from 'obsidian';
import { markdownTable, type ValueTable } from '../core/charts/edit';
import { AntidianModal, createButton } from './views/ui';

/** A drawn chart, as its menu sees it. */
export interface ChartMenuTarget {
	readonly title?: string;
	/** Null while nothing is drawn. */
	canvas(): HTMLCanvasElement | null;
	values(): ValueTable | null;
}

/** The chart on the theme's background, as a PNG; the canvas itself is transparent. */
function chartImage(canvas: HTMLCanvasElement): Promise<Blob | null> {
	const copy = canvas.doc.createElement('canvas');
	copy.width = canvas.width;
	copy.height = canvas.height;
	const ctx = copy.getContext('2d');
	if (!ctx) return Promise.resolve(null);
	ctx.fillStyle = getComputedStyle(canvas.doc.body).getPropertyValue('--background-primary').trim() || '#ffffff';
	ctx.fillRect(0, 0, copy.width, copy.height);
	ctx.drawImage(canvas, 0, 0);
	return new Promise((resolve) => copy.toBlob(resolve, 'image/png'));
}

async function copyImage(canvas: HTMLCanvasElement): Promise<void> {
	const image = await chartImage(canvas);
	if (!image) throw new Error('the chart could not be drawn');
	await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })]);
	new Notice('Chart copied');
}

/** Saves the chart where the vault keeps its attachments. */
async function saveImage(app: App, canvas: HTMLCanvasElement, title: string | undefined, sourcePath: string): Promise<void> {
	const image = await chartImage(canvas);
	if (!image) throw new Error('the chart could not be drawn');
	const name = (title ?? '').replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Chart';
	const path = await app.fileManager.getAvailablePathForAttachment(`${name}.png`, sourcePath);
	const file = await app.vault.createBinary(path, await image.arrayBuffer());
	new Notice(`Chart saved to ${file.path}`);
}

const report = (what: string) => (err: unknown) => {
	new Notice(`${what}: ${err instanceof Error ? err.message : String(err)}`);
};

/** The values a chart draws, to read or copy. */
class ChartValuesModal extends AntidianModal {
	constructor(
		app: App,
		title: string | undefined,
		private readonly table: ValueTable,
	) {
		super(app, { icon: 'table', title: title ?? 'Chart values', subtitle: table.rows.length === 1 ? '1 row' : `${table.rows.length} rows`, cls: 'antidian-chart-values-modal' });
	}

	onOpen(): void {
		this.buildFrame();
		const table = this.bodyEl.createEl('table', { cls: 'antidian-chart-values' });
		const head = table.createEl('thead').createEl('tr');
		for (const name of this.table.columns) head.createEl('th', { text: name });
		const body = table.createEl('tbody');
		for (const row of this.table.rows) {
			const tr = body.createEl('tr');
			for (const cell of row) tr.createEl('td', { text: cell });
		}
		createButton(this.footerEl, {
			text: 'Copy as Markdown table',
			icon: 'copy',
			variant: 'primary',
			onClick: () => {
				void navigator.clipboard.writeText(markdownTable(this.table)).then(() => new Notice('Table copied'), report("Can't copy the table"));
			},
		});
	}
}

export function addChartMenuItems(app: App, menu: Menu, chart: ChartMenuTarget, sourcePath: string): void {
	const canvas = chart.canvas();
	const values = chart.values();
	if (canvas) {
		menu.addItem((item) =>
			item
				.setTitle('Copy as image')
				.setIcon('copy')
				.onClick(() => void copyImage(canvas).catch(report("Can't copy the chart"))),
		);
		menu.addItem((item) =>
			item
				.setTitle('Save image to vault')
				.setIcon('image-down')
				.onClick(() => void saveImage(app, canvas, chart.title, sourcePath).catch(report("Can't save the chart"))),
		);
	}
	if (values) {
		menu.addItem((item) =>
			item
				.setTitle('Show values')
				.setIcon('table')
				.onClick(() => new ChartValuesModal(app, chart.title, values).open()),
		);
	}
}
