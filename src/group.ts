import * as fs from 'fs';
import * as path from 'path';
import { cloneDeep, set, unset } from 'lodash';
import {
    EventEmitter, ExtensionContext, ProviderResult, Tab, TabGroup, TabGroups, TreeDataProvider,
    TreeItem, TreeItemCollapsibleState, Uri, ViewColumn, window, workspace
} from 'vscode';
import { Commands, deserializeTabGroups, serializeTabGroups, tabToFilename } from './constants';
import _ = require('lodash');

type TreeItemData = TabGroups | TabGroup | Tab;

export enum TreeItemType {
    GROUP = 'group', SPLIT = 'split', FILE = 'file', PLACEHOLDER = 'placeholder'
}

export class CustomTreeItem {
    protected type: TreeItemType;
    protected data: TreeItemData;
    protected name: string;
    protected tracking?: boolean;
    private parent?: CustomTreeItem;

    constructor(type: TreeItemType, data: TreeItemData, extra?: {
        name?: string, parent?: CustomTreeItem, tracking?: boolean
    }) {
        this.type = type;
        this.data = data;
        this.parent = extra?.parent;
        this.name = extra?.name ?? '';
        this.tracking = extra?.tracking;
    }

    getCollapsibleState() {
        return this.type === TreeItemType.GROUP ?
            TreeItemCollapsibleState.Collapsed :
            this.type === TreeItemType.SPLIT ?
                TreeItemCollapsibleState.Expanded :
                TreeItemCollapsibleState.None;
    }

    getText() {
        if (this.type === TreeItemType.FILE) { return tabToFilename(this.data as Tab); }
        return this.name;
    }

    getData() {
        return this.data;
    }

    getType() {
        return this.type;
    }

    getParent() {
        return this.parent;
    }

    toString() {
        return `${this.type}: ${this.name}`;
    }
}

export class GroupTreeItem extends CustomTreeItem {
    constructor(data: TreeItemData, name: string, tracking: boolean) {
        super(TreeItemType.GROUP, data, { name, tracking });
    }

    getText() {
        return this.tracking ? `${this.name} 📌` : this.name;
    }

    getName() {
        return this.name;
    }
}

export class SplitTreeItem extends CustomTreeItem {

    constructor(data: TreeItemData, name: string, parent: CustomTreeItem) {
        super(TreeItemType.SPLIT, data, { parent, name });
    }

    getText() {
        const tabGroup = this.data as TabGroup;
        return `Split ${this.getViewColumn()} (${tabGroup.tabs.length}个文件)`;
    }

    getGroupName(): string {
        return this.name;
    }

    getViewColumn(): ViewColumn {
        return (this.data as TabGroup).viewColumn;
    }

    toString() {
        return `${this.type}: ${this.getViewColumn()}`;
    }
}

export class Groups implements TreeDataProvider<CustomTreeItem>{
    groups: { [key: string]: TabGroups };
    undoStack: { [key: string]: TabGroups }[];
    private _tracking = '';
    private context: ExtensionContext;

    constructor(context: ExtensionContext) {
        this.context = context;
        this.groups = {};
        this.undoStack = [];

        const storagePath = this.getStoragePath();
        const loaded = this.loadFromFile(storagePath);
        if (!loaded) {
            this.migrateFromOldStorage(storagePath);
        }
    }

    private getStoragePath(): string {
        const workspaceFolder = workspace.workspaceFolders?.[0];
        if (workspaceFolder) {
            return path.join(workspaceFolder.uri.fsPath, '.vscode', 'tab-groups', 'config.json');
        }
        return path.join(this.context.globalStoragePath, 'tab-groups', 'config.json');
    }

    private loadFromFile(storagePath: string): boolean {
        try {
            if (!fs.existsSync(storagePath)) {
                return false;
            }
            const raw = fs.readFileSync(storagePath, 'utf-8');
            const parsed = JSON.parse(raw);
            if (parsed instanceof Array && parsed.length > 0) {
                for (const { name, tabGroups, activeTabGroup } of parsed) {
                    this.groups[name] = deserializeTabGroups(tabGroups, activeTabGroup);
                }
            }
            return true;
        } catch (err) {
            console.error('Failed to load tab groups from file:', err);
            return false;
        }
    }

    private migrateFromOldStorage(storagePath: string) {
        const globalBase64: string | undefined = this.context.globalState.get('tab-groups');
        const wsBase64: string | undefined = this.context.workspaceState.get('tab-groups');

        let decoded = '';
        if (globalBase64) {
            decoded = Buffer.from(globalBase64, 'base64').toString('utf-8');
        } else if (wsBase64) {
            decoded = Buffer.from(wsBase64, 'base64').toString('utf-8');
        }

        if (!decoded) {
            console.log('No saved groups in old storage');
            return;
        }

        try {
            const parsed = JSON.parse(decoded);
            if (parsed instanceof Array && parsed.length > 0) {
                for (const { name, tabGroups, activeTabGroup } of parsed) {
                    this.groups[name] = deserializeTabGroups(tabGroups, activeTabGroup);
                }
                this.save();
                console.log('Migrated tab groups from old storage to file');
            }
        } catch (err) {
            console.error('Migration failed:', err);
        }
    }

    private _onDidChangeTreeData = new EventEmitter<CustomTreeItem | undefined>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    getTreeItem(element: CustomTreeItem): TreeItem | Thenable<TreeItem> {
        const item = new TreeItem(
            (element.getType() === TreeItemType.SPLIT ? element as SplitTreeItem : element).getText(),
            element.getCollapsibleState(),
        );
        item.contextValue = element.getType();
        if (element.getType() === TreeItemType.FILE) {
            item.tooltip = element.getText();
            item.command = {
                command: Commands.OpenFileFromView,
                title: 'Open file',
                arguments: [element]
            };
        } else if (element.getType() === TreeItemType.GROUP) {
            item.command = {
                command: Commands.RestoreFromView,
                title: 'Restore group',
                arguments: [element]
            };
        }
        return item;
    }

    getParent(element: CustomTreeItem): ProviderResult<CustomTreeItem> {
        return element.getParent();
    }

    getChildren(element?: CustomTreeItem): ProviderResult<CustomTreeItem[]> {
        if (element === undefined) {
            return Object.keys(this.groups).sort((a, b) => a.localeCompare(b)).map(
                name => new GroupTreeItem(this.groups[name], name, this._tracking === name));
        }

        if (element.getType() === TreeItemType.GROUP) {
            const name = (element as GroupTreeItem).getName();
            const group = this.groups[name];
            if (group.all.length === 0) {
                return [new CustomTreeItem(TreeItemType.PLACEHOLDER, {} as any, { name: '暂无标签页，可通过右键菜单添加' })];
            }
            return group.all.reduce((prev, curr) => {
                if (prev.find(item =>
                    item.getType() === TreeItemType.SPLIT &&
                    (item as SplitTreeItem).getViewColumn() === curr.viewColumn) === undefined) {
                    prev.push(new SplitTreeItem(curr, name, element));
                }
                return prev;
            }, [] as CustomTreeItem[]);
        }

        if (element.getType() === TreeItemType.SPLIT) {
            const e = element as SplitTreeItem;
            const group = e.getData() as TabGroup;
            return group.tabs.map(file => new CustomTreeItem(TreeItemType.FILE, file, { parent: e }));
        }
    }

    static branchGroupName(root: string, branch: string) {
        return `${root}: ${branch}`;
    }

    get tracking(): string {
        return this._tracking;
    }


    track(v: string) {
        const currentGroup = this.groups[this._tracking];
        this._tracking = v;
        this._onDidChangeTreeData.fire(undefined);
        if (!v) return currentGroup;
        return undefined;
    }

    add(name: string, list: TabGroups) {
        this.undoStack.push(cloneDeep(this.groups));
        this.groups[name] = cloneDeep(list);
        this.save();
    }

    addEmpty(name: string) {
        this.undoStack.push(cloneDeep(this.groups));
        this.groups[name] = { all: [], activeTabGroup: undefined } as unknown as TabGroups;
        this.save();
    }

    remove(name: string, updating = false) {
        if (this.groups[name] === undefined) return false;
        if (!updating) this.undoStack.push(cloneDeep(this.groups));
        unset(this.groups, name);
        this.save();
        return true;
    }

    rename(oldName: string, newName: string) {
        this.undoStack.push(cloneDeep(this.groups));
        set(this.groups, newName, this.groups[oldName]);
        unset(this.groups, oldName);
        this.save();
    }

    removeFile(fileItem: CustomTreeItem) {
        const split = fileItem.getParent() as SplitTreeItem;
        const group = split?.getParent() as GroupTreeItem;
        const groupName = group?.getText();
        if (!groupName || !split || !group) return;
        const tabGroups = this.groups[groupName];
        if (!tabGroups) return;

        const activeTabGroupIndex = tabGroups.activeTabGroup
            ? tabGroups.all.findIndex(tg => tg.viewColumn === tabGroups.activeTabGroup.viewColumn)
            : 0;
        if (activeTabGroupIndex < 0) return;

        const serialized = serializeTabGroups(tabGroups, { tabs: [fileItem.getData() as Tab] });
        this.undoStack.push(cloneDeep(this.groups));
        this.groups[groupName] = deserializeTabGroups(serialized, activeTabGroupIndex);
        this.save();
    }

    undo() {
        const groups = this.undoStack.pop();
        if (groups) {
            this.groups = groups;
            this.save();
        } else {
            window.showInformationMessage('没有可撤销的操作');
        }
    }

    removeViewColumn(name: string, viewColumn: ViewColumn) {
        const tabGroups = this.groups[name];
        if (!tabGroups) { return; }

        const activeTabGroupIndex = tabGroups.activeTabGroup
            ? tabGroups.all.findIndex(tg => tg.viewColumn === tabGroups.activeTabGroup.viewColumn)
            : 0;
        if (activeTabGroupIndex < 0) return;

        const serialized = serializeTabGroups(tabGroups, { viewColumns: [viewColumn] });
        this.undoStack.push(cloneDeep(this.groups));
        this.groups[name] = deserializeTabGroups(serialized, activeTabGroupIndex);
        this.save();
    }

    get(name: string) {
        return this.groups[name];
    }

    addTabToGroup(groupName: string, uri: Uri, label: string, viewColumn: ViewColumn): boolean {
        const group = this.groups[groupName];
        if (!group) return false;

        this.undoStack.push(cloneDeep(this.groups));

        const tab = {
            isActive: false,
            isDirty: false,
            isPinned: false,
            isPreview: false,
            label,
            input: { uri: { path: uri.fsPath, scheme: uri.scheme } },
            group: { viewColumn },
        } as Tab;

        const tabGroup = (group.all as any[]).find((tg: any) => tg.viewColumn === viewColumn);

        if (tabGroup) {
            tabGroup.tabs.push(tab);
        } else {
            (group.all as any[]).push({
                tabs: [tab],
                viewColumn,
                isActive: group.all.length === 0,
                activeTab: tab,
            });
        }

        this.save();
        return true;
    }

    listOfNames(): string[] {
        return Object.keys(this.groups);
    }

    length(): number {
        return Object.keys(this.groups).length;
    }

    newGroupName(): string {
        return `标签组 ${this.length() + 1}`;
    }

    private save() {
        const storagePath = this.getStoragePath();
        const dir = path.dirname(storagePath);
        const tmpPath = storagePath + '.tmp';

        try {
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }
            const data = this.serialize();
            fs.writeFileSync(tmpPath, data, 'utf-8');
            fs.renameSync(tmpPath, storagePath);
        } catch (err) {
            console.error('Failed to save tab groups:', err);
        }

        this._onDidChangeTreeData.fire(undefined);
    }

    private serialize() {
        const serialized = [];
        for (const name in this.groups) {
            const tabGroups = this.groups[name];
            let activeTabGroup;
            for (let i = 0; i < tabGroups.all.length; i++) {
                const tabGroup = tabGroups.all[i];
                if (tabGroup.isActive) {
                    activeTabGroup = i;
                }
            }
            // TabGroups
            serialized.push({
                name, activeTabGroup,
                tabGroups: serializeTabGroups(tabGroups),
            });
        }
        return JSON.stringify(serialized);
    }
}
