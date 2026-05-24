import * as path from 'path';
import { commands, Disposable, ExtensionContext, extensions, QuickPickItem, Tab, TabInputText, Uri, ViewColumn, window, workspace } from 'vscode';
import { BuiltInCommands, Commands, Configurations, diffTabGroups, GitBranchGroups } from './constants';
import { CustomTreeItem, Groups, GroupTreeItem, SplitTreeItem, TreeItemType } from './group';
import { API, GitExtension } from './typings/git';

let groups: Groups;
let latestGroup: string;
let latestBranch: string | undefined;

export function activate(context: ExtensionContext) {
	const gitExtension = extensions.getExtension<GitExtension>('vscode.git')?.exports;
	const git = gitExtension?.getAPI(1);
	let gitBranchGroups = workspace.getConfiguration().get<GitBranchGroups>
		(Configurations.GitBranchGroups, GitBranchGroups.SaveAndRestore);
	let repoOnDidChangeDisposable: Disposable | undefined;
	groups = new Groups(context);

	if (git?.state === 'initialized' && gitBranchGroups !== GitBranchGroups.Nothing) {
		repoOnDidChangeDisposable = initGitBranchGroups(git, gitBranchGroups);
	}

	git?.onDidChangeState(e => {
		if (e === 'initialized' && gitBranchGroups !== GitBranchGroups.Nothing) {
			repoOnDidChangeDisposable = initGitBranchGroups(git, gitBranchGroups);
		} else {
			repoOnDidChangeDisposable?.dispose();
		}
	});
	workspace.onDidChangeConfiguration(change => {
		if (change.affectsConfiguration(Configurations.GitBranchGroups) && git) {
			gitBranchGroups = workspace.getConfiguration().get<GitBranchGroups>
				(Configurations.GitBranchGroups, GitBranchGroups.SaveAndRestore);
			if (gitBranchGroups !== GitBranchGroups.Nothing) {
				repoOnDidChangeDisposable = initGitBranchGroups(git, gitBranchGroups);
			} else {
				repoOnDidChangeDisposable?.dispose();
			}
		}
	});
	window.registerTreeDataProvider('tab-groups-groups', groups);

	const disposables = [
		commands.registerCommand(Commands.Save, () => saveGroup()),
		commands.registerCommand(Commands.ClearAndSave, async () => {
			const success = await saveGroup();
			if (!success) { return; }
			await commands.executeCommand(BuiltInCommands.CloseAllEditorGroups);
		}),
		commands.registerCommand(Commands.Update, async () => {
			const name = await window.showQuickPick(groups.listOfNames(), {
				canPickMany: false,
				placeHolder: '要更新哪个标签组？',
			});
			if (name === undefined) { return; }
			latestGroup = name;
			updateGroup(name);
		}),
		commands.registerCommand(Commands.UpdateLast, async () => {
			if (!latestGroup) {
				window.showWarningMessage('没有上次使用的标签组');
				return;
			}
			updateGroup(latestGroup);
		}),
		commands.registerCommand(Commands.SaveFromView, async (item: CustomTreeItem) => {
			if (item?.getType() !== TreeItemType.GROUP) return;
			const groupName = (item as GroupTreeItem).getName();
			if (groupName) await confirmAndUpdateGroup(groupName);
		}),
		commands.registerCommand(Commands.Restore, async () => {
			if (groups.length() === 0) {
				window.showInformationMessage('没有保存的标签组');
				return;
			}
			const groupName = await window.showQuickPick(groups.listOfNames());
			if (groupName === undefined) { return; }
			latestGroup = groupName;
			await restoreGroup(groupName);
		}),
		commands.registerCommand(Commands.ClearAndRestore, async () => {
			if (groups.length() === 0) {
				window.showInformationMessage('没有保存的标签组');
				return;
			}
			const groupName = await window.showQuickPick(groups.listOfNames());
			if (groupName === undefined) { return; }
			latestGroup = groupName;
			await commands.executeCommand(BuiltInCommands.CloseAllEditorGroups);
			await restoreGroup(groupName);
		}),
		commands.registerCommand(Commands.RestoreFromView, async (item: CustomTreeItem) => {
			if (item.getType() !== TreeItemType.GROUP) {
				return;
			}
			const groupName = (item as GroupTreeItem).getName();

			const action: string = workspace.getConfiguration().get(Configurations.SidebarRestoreStyle, 'Keep others');
			if (action.startsWith('Update current;') && groupName !== latestGroup) {
				await updateGroup(latestGroup);
			}
			if (action.endsWith('Close others')) {
				await commands.executeCommand(BuiltInCommands.CloseAllEditorGroups);
			}

			if (groupName === undefined) { return; }
			latestGroup = groupName;
			await restoreGroup(groupName);
		}),
		commands.registerCommand(Commands.Rename, async (_item: CustomTreeItem) => {
			const oldName = await window.showQuickPick(groups.listOfNames(), {
				canPickMany: false,
				placeHolder: '要重命名哪个标签组？',
			});
			if (oldName === undefined) { return; }

			let name = await window.showInputBox({
				placeHolder: '输入标签组名称，留空则使用默认名称'
			});
			if (name === undefined) { return false; }
			name = name.trim();
			if (name === '') { name = groups.newGroupName(); }

			renameGroup(oldName, name);
		}),
		commands.registerCommand(Commands.RenameFromView, async (item: CustomTreeItem) => {
			if (item.getType() !== TreeItemType.GROUP) {
				return;
			}
			const groupName = (item as GroupTreeItem).getName();

			if (groupName === undefined) { return; }
			latestGroup = groupName;

			let name = await window.showInputBox({
				placeHolder: '输入标签组名称，留空则使用默认名称'
			});
			if (name === undefined) { return false; }
			name = name.trim();
			if (name === '') { name = groups.newGroupName(); }

			renameGroup(groupName, name);
		}),
		commands.registerCommand(Commands.Delete, async () => {
			if (groups.length() === 0) {
				window.showInformationMessage('没有保存的标签组');
				return;
			}
			const groupName = await window.showQuickPick(groups.listOfNames());
			if (groupName === undefined) { return; }
			if (latestGroup === groupName) { latestGroup = ''; }
			groups.remove(groupName);
		}),
		commands.registerCommand(Commands.DeleteFromView, async (item: CustomTreeItem) => {
			if (item.getType() !== TreeItemType.GROUP) {
				return;
			}
			const groupName = (item as GroupTreeItem).getName();
			if (groupName === undefined) { return; }

			const confirm = await window.showWarningMessage(
				`确定要删除标签组「${groupName}」吗？`,
				{ modal: true },
				'确定',
			);
			if (confirm !== '确定') { return; }

			if (latestGroup === groupName) { latestGroup = ''; }
			groups.remove(groupName);
		}),
		commands.registerCommand(Commands.DeleteEditorGroupFromView, async (item: CustomTreeItem) => {
			if (item.getType() === TreeItemType.GROUP) {
				return;
			}

			const itemType = item.getType();
			let groupItem: CustomTreeItem | undefined;
			let isFile = false;

			if (itemType === TreeItemType.FILE) {
				groupItem = item.getParent()?.getParent();
				isFile = true;
			} else if (itemType === TreeItemType.SPLIT) {
				groupItem = item.getParent();
			}

			if (groupItem?.getType() !== TreeItemType.GROUP) {
				return;
			}

			const groupName = groupItem.getText();
			if (groupName === undefined) { return; }
			latestGroup = groupName;

			if (isFile) {
				groups.removeFile(item);
			} else {
				const splitItem = item as SplitTreeItem;
				groups.removeViewColumn(groupName, splitItem.getViewColumn());
			}
		}),
		commands.registerCommand(Commands.OpenFileFromView, async (item: CustomTreeItem) => {
			if (item.getType() !== TreeItemType.FILE) {
				return;
			}

			await openTab(item.getData() as Tab);
		}),
		commands.registerCommand(Commands.CloseAllEditors, () => {
			commands.executeCommand(BuiltInCommands.CloseAllEditorGroups);
		}),
		commands.registerCommand(Commands.Undo, () => groups.undo()),
		commands.registerCommand(Commands.UndoFromView, (_item: CustomTreeItem) => groups.undo()),
		commands.registerCommand(Commands.Track, () => groups.track(latestGroup)),
		commands.registerCommand(Commands.TrackFromView, () => groups.track(latestGroup)),
		commands.registerCommand(Commands.StopTracking, () => stopTrackingGroup()),
		commands.registerCommand(Commands.StopTrackingFromView, () => stopTrackingGroup()),
		commands.registerCommand(Commands.NewGroup, () => createNewGroup()),
		commands.registerCommand(Commands.NewGroupFromView, () => createNewGroup()),
		commands.registerCommand(Commands.TopSaveFromView, async () => {
			if (groups.length() === 0) return saveGroup();
            
            if (groups.length() === 1) return confirmAndUpdateGroup(groups.listOfNames()[0]);

			const selected = await window.showQuickPick(groups.listOfNames(), {
				canPickMany: false,
				placeHolder: '选择要更新的标签组',
			});
			if (!selected) return;
			return confirmAndUpdateGroup(selected);
		}),
		commands.registerCommand(Commands.AddToGroup, async () => addCurrentTabToGroup()),
		commands.registerCommand(Commands.AddToGroupFromView, async (item: CustomTreeItem) => {
			if (item?.getType() !== TreeItemType.GROUP) return;
			const groupName = (item as GroupTreeItem).getName();
			if (!groupName) return;
			await addCurrentTabToGroupByName(groupName);
		}),
	];
	context.subscriptions.concat(disposables);
}

export function deactivate() {
	stopTrackingGroup();
}

function initGitBranchGroups(git: API, option: GitBranchGroups) {
	if (git.repositories.length === 0) { return; }

	const repo = git.repositories[0];
	latestBranch = repo.state.HEAD?.name;

	return repo.state.onDidChange(async () => {
		if (latestBranch && repo.state.HEAD?.name !== latestBranch) {
			const root = path.basename(repo.rootUri.path);
			if (latestBranch) {
				await updateGroup(Groups.branchGroupName(root, latestBranch), true);
			}
			if (option === GitBranchGroups.SaveAndRestore) {
				if (repo.state.HEAD?.name) {
					const groupName = Groups.branchGroupName(root, repo.state.HEAD?.name);
					const group = groups.get(groupName);
					if (group !== undefined) {
						let groupIsEmpty = true;
						for (const tabGroup of group.all) {
							if (tabGroup.tabs.length > 0) {
								groupIsEmpty = false;
								break;
							}
						}
						if (!groupIsEmpty) {
				await commands.executeCommand(BuiltInCommands.CloseAllEditorGroups);
							await restoreGroup(groupName);
						}
					}
				}
			}
		}
		latestBranch = repo.state.HEAD?.name;
	});
}

async function stopTrackingGroup() {
	const update = groups.track('');
	if (update) await updateGroup(groups.tracking);
}

async function updateGroup(group: string, save = false) {
	if (group === undefined) { return; }
	if (groups.remove(group, true) || save) {
		groups.add(group, window.tabGroups);
	}
}

function renameGroup(oldName: string, newName: string) {
	groups.rename(oldName, newName);
}

async function createNewGroup(): Promise<boolean> {
	let name = await window.showInputBox({
		placeHolder: '输入标签组名称，留空则使用默认名称'
	});
	if (name === undefined) { return false; }
	name = name.trim();
	if (name === '') { name = groups.newGroupName(); }

	if (groups.listOfNames().includes(name)) {
		window.showWarningMessage('标签组名称已存在');
		return false;
	}

	latestGroup = name;
	groups.addEmpty(name);
	return true;
}

async function confirmAndUpdateGroup(groupName: string): Promise<boolean> {
	const storedGroup = groups.get(groupName);
	const currentTabs = window.tabGroups;

	if (!storedGroup || storedGroup.all.length === 0) {
		latestGroup = groupName;
		await updateGroup(groupName);
		return true;
	}

	const skipConfirm = workspace.getConfiguration().get<boolean>(Configurations.UpdateConfirmSkip, false);
	if (skipConfirm) {
		latestGroup = groupName;
		await updateGroup(groupName);
		return true;
	}

	const diffs = diffTabGroups(currentTabs, storedGroup);

	if (diffs.length === 0) {
		window.showInformationMessage('标签组没有变化，无需更新');
		return false;
	}

	const diffItems: QuickPickItem[] = [];
	for (const diff of diffs) {
		const addedDesc = diff.added.length > 0 ? `+${diff.added.length} 新增` : '';
		const removedDesc = diff.removed.length > 0 ? `-${diff.removed.length} 删除` : '';
		const detailLines = [
			...diff.added.map(f => `  + ${path.basename(f)}`),
			...diff.removed.map(f => `  - ${path.basename(f)}`),
		];

		diffItems.push({
			label: `─ Split ${diff.viewColumn}`,
			description: [addedDesc, removedDesc].filter(Boolean).join(' '),
			detail: detailLines.join('\n'),
		});
	}

	const separator: QuickPickItem = { label: '', description: '', detail: '' };
	const confirmItem: QuickPickItem = {
		label: '✓ 确认更新',
		description: '将当前标签保存到此标签组',
	};
	const cancelItem: QuickPickItem = {
		label: '✕ 取消',
		description: '不进行任何更改',
	};

	const allItems = [...diffItems, separator, confirmItem, cancelItem];

	const quickPick = window.createQuickPick();
	quickPick.placeholder = `更新标签组「${groupName}」 — 选择"确认更新"或"取消"`;
	quickPick.items = allItems;
	quickPick.matchOnDescription = false;
	quickPick.matchOnDetail = false;

	const pickedItem = await new Promise<QuickPickItem | undefined>(resolve => {
		let chosen = false;
		quickPick.onDidAccept(() => {
			const selected = quickPick.selectedItems[0];
			if (!selected) return;

			if (selected.label === confirmItem.label) {
				chosen = true;
				resolve(selected);
				quickPick.hide();
			} else if (selected.label === cancelItem.label) {
				quickPick.hide();
			}
		});

		quickPick.onDidChangeSelection(selected => {
			const item = selected[0];
			if (item && item.label !== confirmItem.label && item.label !== cancelItem.label) {
				quickPick.placeholder = `更新标签组「${groupName}」 — 请选择底部的"确认更新"或"取消"`;
			} else {
				quickPick.placeholder = `更新标签组「${groupName}」 — 选择"确认更新"或"取消"`;
			}
		});

		quickPick.onDidHide(() => {
			quickPick.dispose();
			if (!chosen) resolve(undefined);
		});

		quickPick.show();
	});

	if (!pickedItem) return false;

	latestGroup = groupName;
	await updateGroup(groupName);
	return true;
}

async function addCurrentTabToGroup() {
	const editor = window.activeTextEditor;
	if (!editor) {
		window.showWarningMessage('没有打开的编辑器标签');
		return;
	}

	const uri = editor.document.uri;
	const label = path.basename(uri.fsPath);
	const viewColumn = editor.viewColumn ?? ViewColumn.One;

	if (groups.length() === 0) {
		let name = await window.showInputBox({
			placeHolder: '输入标签组名称，留空则使用默认名称',
		});
		if (name === undefined) return;
		name = name.trim();
		if (name === '') name = groups.newGroupName();

		if (groups.listOfNames().includes(name)) {
			window.showWarningMessage('标签组名称已存在');
			return;
		}

		groups.addEmpty(name);
		groups.addTabToGroup(name, uri, label, viewColumn);
		return;
	}

	if (groups.length() === 1) {
		const name = groups.listOfNames()[0];
		groups.addTabToGroup(name, uri, label, viewColumn);
		return;
	}

	const items: (QuickPickItem & { groupName?: string })[] = [
		{ label: '$(plus) 新建标签组...', description: '创建新的标签组并加入当前标签' },
		...groups.listOfNames().map(n => ({ label: n, groupName: n })),
	];

	const selected = await window.showQuickPick(items, {
		placeHolder: '选择要加入的标签组',
		matchOnDescription: false,
	});

	if (!selected) return;

	if (selected.label === items[0].label) {
		let name = await window.showInputBox({
			placeHolder: '输入标签组名称，留空则使用默认名称',
		});
		if (name === undefined) return;
		name = name.trim();
		if (name === '') name = groups.newGroupName();

		if (groups.listOfNames().includes(name)) {
			window.showWarningMessage('标签组名称已存在');
			return;
		}

		groups.addEmpty(name);
		groups.addTabToGroup(name, uri, label, viewColumn);
	} else if (selected.groupName) {
		groups.addTabToGroup(selected.groupName, uri, label, viewColumn);
	}
}

async function addCurrentTabToGroupByName(groupName: string) {
	const editor = window.activeTextEditor;
	if (!editor) {
		window.showWarningMessage('没有打开的编辑器标签');
		return;
	}

	const uri = editor.document.uri;
	const label = path.basename(uri.fsPath);
	const viewColumn = editor.viewColumn ?? ViewColumn.One;

	groups.addTabToGroup(groupName, uri, label, viewColumn);
}

async function saveGroup(): Promise<boolean> {
	let name = await window.showInputBox({
		placeHolder: '输入标签组名称，留空则使用默认名称'
	});
	if (name === undefined) { return false; }
	name = name.trim();
	if (name === '') { name = groups.newGroupName(); }

	if (groups.listOfNames().includes(name)) {
		const overwrite = await window.showInputBox({
			placeHolder: '标签组已存在，是否覆盖？',
			validateInput: value => {
				value = value.toLowerCase();
				if (value.startsWith('y') || value.startsWith('n')) {
					return;
				}
				return '请输入 y 或 n';
			},
		});
		if (overwrite === undefined || overwrite.startsWith('n')) { return false; }
		else {
			groups.remove(name);
		}
	}

	latestGroup = name;
	groups.add(name, window.tabGroups);
	return true;
}

async function restoreGroup(groupName: string | undefined) {
	await stopTrackingGroup();

	if (groupName === undefined) { return; }
	const tabGroups = groups.get(groupName);
	if (!tabGroups) { return; }

	for (let i = 0; i < tabGroups.all.length; i++) {
		for (const tab of tabGroups.all[i].tabs) {
			await openTab(tab);
		}
	}

	for (const tabGroup of tabGroups.all) {
		await openTab(tabGroup.activeTab);
	}
	await openTab(tabGroups.activeTabGroup.activeTab);
}

async function openTab(tab?: Tab) {
	if (!tab) return;
	const input = tab.input as any;
	const uri: Uri = input.uri;
	const original: Uri = input.original;
	const modified: Uri = input.modified;
	const viewType = input.viewType;
	const notebookType = input.notebookType;

	// Normal
	if (uri && !viewType) return openNormalTab(tab);

	// Custom
	if (uri && viewType) return viewType + ': ' + path.basename(uri.path);

	// Webview
	if (!uri && viewType) return 'Webview: ' + viewType;

	// Diff
	if (!notebookType && modified && original) return path.basename(original.path) + ' diff ' + path.basename(modified.path);

	// Notebook Diff
	if (notebookType && modified && original)
		return notebookType + ': ' + path.basename(original.path) + ' diff ' + path.basename(modified.path);

	// Notebook
	if (notebookType) return notebookType + ': ' + path.basename(uri.path);

	// Terminal
	if (!uri && !original && !modified && !viewType && !notebookType) return 'Terminal: ' + tab.label;
}

async function openNormalTab(tab: Tab) {
	const openRelativeSuccess = false;
	const openRelative = workspace.getConfiguration().get<boolean>(Configurations.RelativePaths, false);
	const uri = Uri.file((tab.input as TabInputText).uri.path);
	if (openRelative && workspace.workspaceFolders) {
		for (let i = 0; i < workspace.workspaceFolders.length; i++) {
			const wsUri = workspace.workspaceFolders[i].uri;
			try {
				await window.showTextDocument(Uri.parse(`${wsUri.scheme}://${wsUri.path}${path.sep}${uri.path}`), {
					preview: false,
					viewColumn: tab.group.viewColumn,
				});
				break;
			} catch (error) {
				continue;
			}
		}
	}
	if (!openRelativeSuccess) {
		await window.showTextDocument(uri, {
			preview: false,
			viewColumn: tab.group.viewColumn,
		});
		if (tab.isPinned) await commands.executeCommand(BuiltInCommands.PinEditor);
	}
}
