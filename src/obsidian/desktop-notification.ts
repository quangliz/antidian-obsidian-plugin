/** Shows a system notification, unless the user is in Obsidian. A newer one with the same `tag` replaces it. */
export function notifyAway(title: string, body: string, tag: string, onClick: () => void): void {
	// Obsidian keeps `activeDocument` on the window used last, popouts included.
	if (activeDocument.hasFocus()) return;
	const notification = new Notification(title, { body, tag });
	notification.onclick = onClick;
}
