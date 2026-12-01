import { Notice, TAbstractFile, TFile } from 'obsidian';
import type AntidianPlugin from '../../main';
import { mediaMimeForName } from '../../core/files';
import { ANTIDIAN_ICON } from '../icon';
import { ChangeHistoryModal } from '../views/change-history-modal';
import { saveConversationNote } from '../conversation-note';
import { createNoteFromResponse, insertTextIntoActiveNote } from '../response-actions';
import { openVaultInstructions } from '../vault-instructions';
import { nextPermissionMode, permissionModeLabel } from '../views/mode-cycle';

export function registerCommands(plugin: AntidianPlugin): void {
	plugin.addCommand({
		id: 'open-sidebar',
		name: 'Open sidebar',
		callback: () => {
			void plugin.activateView();
		},
	});

	plugin.addCommand({
		id: 'new-conversation',
		name: 'New conversation',
		callback: () => {
			void plugin.activateView().then((view) => {
				view?.startNewSession();
			});
		},
	});

	plugin.addCommand({
		id: 'search-conversations',
		name: 'Search conversations',
		callback: () => {
			void plugin.activateView({ focusPrompt: false }).then((view) => {
				view?.openSessionSearch();
			});
		},
	});

	plugin.addCommand({
		id: 'cycle-permission-mode',
		name: 'Cycle permission mode',
		callback: () => {
			const view = plugin.findView();
			if (view) {
				view.cyclePermissionMode();
				return;
			}
			const next = nextPermissionMode(plugin.settings.permissionMode);
			plugin.settings.permissionMode = next;
			void plugin.saveSettings();
			new Notice(`Permission mode: ${permissionModeLabel(next)}`, 1600);
		},
	});

	plugin.addCommand({
		id: 'toggle-active-note-context',
		name: 'Toggle active note context',
		callback: () => {
			const view = plugin.findView();
			if (view) {
				view.toggleActiveNoteContext();
				return;
			}
			void plugin.activateView({ focusPrompt: false }).then((opened) => {
				opened?.toggleActiveNoteContext();
			});
		},
	});

	plugin.addCommand({
		id: 'add-selection-to-chat',
		name: 'Add selection to chat',
		editorCheckCallback: (checking, editor, ctx) => {
			const selected = editor.getSelection();
			if (!selected || !selected.trim()) return false;
			if (!checking) {
				const from = editor.getCursor('from');
				const to = editor.getCursor('to');
				void plugin.addSelectionToChat({
					text: selected,
					filePath: ctx.file?.path,
					startLine: from.line + 1,
					endLine: to.line + 1,
				});
			}
			return true;
		},
	});

	plugin.registerEvent(
		plugin.app.workspace.on('editor-menu', (menu, editor, info) => {
			const selected = editor.getSelection();
			if (!selected || !selected.trim()) return;
			const from = editor.getCursor('from');
			const to = editor.getCursor('to');
			const filePath = info.file?.path;
			menu.addItem((item) => {
				item
					.setTitle(`Add to ${plugin.manifest.name}`)
					.setIcon(ANTIDIAN_ICON)
					.onClick(() => {
						void plugin.addSelectionToChat({
							text: selected,
							filePath,
							startLine: from.line + 1,
							endLine: to.line + 1,
						});
					});
			});
		}),
	);

	const isAddableFile = (file: TAbstractFile): file is TFile =>
		file instanceof TFile &&
		(file.extension === 'md' || Boolean(mediaMimeForName(file.name)));

	plugin.registerEvent(
		plugin.app.workspace.on('file-menu', (menu, file) => {
			if (!isAddableFile(file)) return;
			menu.addItem((item) => {
				item
					.setTitle(`Add to ${plugin.manifest.name}`)
					.setIcon(ANTIDIAN_ICON)
					.onClick(() => {
						void plugin.addFilesToChat([file]);
					});
			});
		}),
	);

	plugin.registerEvent(
		plugin.app.workspace.on('files-menu', (menu, files) => {
			const addable = files.filter(isAddableFile);
			if (addable.length === 0) return;
			menu.addItem((item) => {
				item
					.setTitle(`Add to ${plugin.manifest.name}`)
					.setIcon(ANTIDIAN_ICON)
					.onClick(() => {
						void plugin.addFilesToChat(addable);
					});
			});
		}),
	);

	plugin.addCommand({
		id: 'accept-inline-diff',
		name: 'Accept pending inline diff change',
		checkCallback: (checking) => {
			if (!plugin.inlineDiffController.hasPendingReviewForActiveFile()) {
				return false;
			}
			if (!checking) {
				plugin.inlineDiffController.resolveActiveReview('approve');
			}
			return true;
		},
	});

	plugin.addCommand({
		id: 'reject-inline-diff',
		name: 'Reject pending inline diff change',
		checkCallback: (checking) => {
			if (!plugin.inlineDiffController.hasPendingReviewForActiveFile()) {
				return false;
			}
			if (!checking) {
				plugin.inlineDiffController.resolveActiveReview('reject');
			}
			return true;
		},
	});

	const bulkDecision = (decision: 'approve' | 'reject', verb: string) =>
		(checking: boolean): boolean => {
			const view = plugin.findView();
			if (!view || view.pendingApprovalCount() === 0) return false;
			if (!checking) {
				const count = view.resolveAllPendingApprovals(decision);
				new Notice(`${verb} ${count} ${count === 1 ? 'change' : 'changes'}.`);
			}
			return true;
		};

	plugin.addCommand({
		id: 'jump-to-next-pending-change',
		name: 'Jump to next pending change',
		checkCallback: (checking) => {
			const view = plugin.findView();
			if (!view || view.pendingApprovalCount() === 0) return false;
			if (!checking) {
				void view.jumpToNextPendingChange();
			}
			return true;
		},
	});

	plugin.addCommand({
		id: 'approve-all-pending',
		name: 'Approve all pending changes',
		checkCallback: bulkDecision('approve', 'Approved'),
	});

	plugin.addCommand({
		id: 'reject-all-pending',
		name: 'Reject all pending changes',
		checkCallback: bulkDecision('reject', 'Rejected'),
	});

	plugin.addCommand({
		id: 'save-conversation-to-note',
		name: 'Save conversation to note',
		checkCallback: (checking) => {
			const view = plugin.findView();
			if (!view?.getConversationExport()) return false;
			if (!checking) void saveConversationNote(plugin.app, view);
			return true;
		},
	});

	plugin.addCommand({
		id: 'insert-last-response-into-active-note',
		name: 'Insert last response into active note',
		checkCallback: (checking) => {
			const last = plugin.findView()?.getLastAgentResponse();
			if (!last) return false;
			if (!checking) {
				insertTextIntoActiveNote(plugin.app, last.text);
			}
			return true;
		},
	});

	plugin.addCommand({
		id: 'create-note-from-last-response',
		name: 'Create note from last response',
		checkCallback: (checking) => {
			const last = plugin.findView()?.getLastAgentResponse();
			if (!last) return false;
			if (!checking) {
				void createNoteFromResponse(plugin.app, last.text, last.prompt);
			}
			return true;
		},
	});

	plugin.addCommand({
		id: 'edit-vault-instructions',
		name: 'Edit vault instructions',
		callback: () => void openVaultInstructions(plugin.app),
	});

	plugin.addCommand({
		id: 'show-change-history',
		name: 'Show agent change history',
		callback: () => new ChangeHistoryModal(plugin.app, plugin.applicator).open(),
	});

	plugin.addCommand({
		id: 'undo-last-change',
		name: 'Undo last agent change',
		checkCallback: (checking) => {
			if (!plugin.applicator.getLastUndoableChangeSetId()) {
				return false;
			}
			if (!checking) {
				void plugin.applicator
					.rollbackLast()
					.then((res) => {
						if (res?.result.success) {
							new Notice('Reverted last agent change.');
						} else if (res) {
							new Notice(
								`Undo failed: ${res.result.errors.join('; ') || 'unknown error'}`,
							);
						}
					})
					.catch((err) => {
						new Notice(
							`Undo failed: ${err instanceof Error ? err.message : String(err)}`,
						);
					});
			}
			return true;
		},
	});
}
