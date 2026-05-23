# 标签组中Split作用

## User
每个标签组中的Split作用

## Assistant
现在让我再搜索测试文件和 CHANGELOG 中的 Split 相关内容。

以下是 VSCode Tab Groups 项目中所有与 "Split" 相关代码的完整搜索和分析结果。

---

## 一、涉及 Split 的文件清单

| 文件路径 | 作用 |
|---|---|
| [group.ts](file:///d:/Code/VSCode-Tab-Groups/src/group.ts) | Split 的核心定义：`SplitTreeItem` 类、`TreeItemType.SPLIT` 枚举、树形数据提供逻辑 |
| [extension.ts](file:///d:/Code/VSCode-Tab-Groups/src/extension.ts) | Split 的删除命令 `DeleteEditorGroupFromView` 的处理逻辑 |
| [constants.ts](file:///d:/Code/VSCode-Tab-Groups/src/constants.ts) | Split 相关命令常量、序列化/反序列化中的 viewColumn（分割视图列） |
| [package.json](file:///d:/Code/VSCode-Tab-Groups/package.json) | Split 的 UI 菜单绑定（`viewItem =~ /^split$|^file$/`） |
| [CHANGELOG.md](file:///d:/Code/VSCode-Tab-Groups/CHANGELOG.md) | 历史记录：修复 split 保存 bug、重命名 split tree item |

---

## 二、数据结构层 -- `TreeItemType.SPLIT` 枚举

在 [group.ts:L11-L13](file:///d:/Code/VSCode-Tab-Groups/src/group.ts#L11-L13) 中定义了三种树节点类型：

```typescript
export enum TreeItemType {
    GROUP = 'group', SPLIT = 'split', FILE = 'file'
}
```

- `GROUP` -- 顶层标签组节点
- **`SPLIT`** -- 中间层的分割视图节点（对应 VSCode 中的一个编辑组/分割窗格）
- `FILE` -- 叶子节点的标签页文件

---

## 三、SplitTreeItem 类 -- Split 的核心实现类

在 [group.ts:L76-L97](file:///d:/Code/VSCode-Tab-Groups/src/group.ts#L76-L97) 中定义了 `SplitTreeItem`：

```typescript
export class SplitTreeItem extends CustomTreeItem {

    constructor(data: TreeItemData, name: string, parent: CustomTreeItem) {
        super(TreeItemType.SPLIT, data, { parent, name });
    }

    getText() {
        return `Split ${this.getViewColumn()}`;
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
```

**关键解析：**

- 继承自 `CustomTreeItem`，其 `data` 类型为 `TabGroup`（VSCode 的原生类型）。
- `getText()` 返回 `"Split 1"`, `"Split 2"` 等文字，对应 VSCode 编辑器的 `ViewColumn` 编号（1 = 左侧, 2 = 右侧, 3 = 底部或更多分割）。
- `getViewColumn()` 直接从 `TabGroup.viewColumn` 获取分割视图的列号。
- 每个 `SplitTreeItem` 的父节点是 `GroupTreeItem`（标签组）。

---

## 四、树形数据提供（TreeDataProvider）中的 Split 逻辑

### 4.1 `getTreeItem` -- 渲染 Split 节点

在 [group.ts:L141-L162](file:///d:/Code/VSCode-Tab-Groups/src/group.ts#L141-L162) 中：

```typescript
getTreeItem(element: CustomTreeItem): TreeItem | Thenable<TreeItem> {
    const item = new TreeItem(
        (element.getType() === TreeItemType.SPLIT ? element as SplitTreeItem : element).getText(),
        element.getCollapsibleState(),
    );
    item.contextValue = element.getType();
    // ...
    return item;
}
```

- 当节点类型为 `SPLIT` 时，使用 `SplitTreeItem.getText()` 显示为 `"Split 1"` 格式。
- `contextValue` 被设为 `"split"` 字符串，用于 package.json 中的 `when` 条件匹配（见下文第六节）。

### 4.2 `getChildren` -- 构建 Split 子节点

在 [group.ts:L168-L191](file:///d:/Code/VSCode-Tab-Groups/src/group.ts#L168-L191) 中：

```typescript
getChildren(element?: CustomTreeItem): ProviderResult<CustomTreeItem[]> {
    if (element === undefined) {
        // 顶层：返回所有 GROUP 节点
        return Object.keys(this.groups).sort(...).map(
            name => new GroupTreeItem(this.groups[name], name, this._tracking === name));
    }

    if (element.getType() === TreeItemType.GROUP) {
        // 从 GROUP 展开：为每个不同的 viewColumn 创建一个 SPLIT 节点
        const name = (element as GroupTreeItem).getName();
        const group = this.groups[name];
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
        // 从 SPLIT 展开：列出该分割视图中的所有标签页文件
        const e = element as SplitTreeItem;
        const group = e.getData() as TabGroup;
        return group.tabs.map(file => new CustomTreeItem(TreeItemType.FILE, file, { parent: e }));
    }
}
```

**树形结构可视化：**

```
标签组 1 (GROUP)
├── Split 1 (SPLIT, viewColumn=1)
│   ├── file1.ts (FILE)
│   ├── file2.ts (FILE)
│   └── file3.ts (FILE)
├── Split 2 (SPLIT, viewColumn=2)
│   ├── file4.ts (FILE)
│   └── file5.ts (FILE)
└── Split 3 (SPLIT, viewColumn=3)
    └── file6.ts (FILE)
```

### 4.3 `getCollapsibleState` -- Split 节点的折叠状态

在 [group.ts:L32-L38](file:///d:/Code/VSCode-Tab-Groups/src/group.ts#L32-L38) 中：

```typescript
getCollapsibleState() {
    return this.type === TreeItemType.GROUP ?
        TreeItemCollapsibleState.Collapsed :
        this.type === TreeItemType.SPLIT ?
            TreeItemCollapsibleState.Expanded :  // Split 默认展开
            TreeItemCollapsibleState.None;
}
```

- `GROUP` 节点默认折叠
- **`SPLIT` 节点默认展开**（方便用户直接看到文件列表）
- `FILE` 节点不可折叠

---

## 五、Split 的删除逻辑

### 5.1 删除命令 `DeleteEditorGroupFromView`

在 [extension.ts:L169-L199](file:///d:/Code/VSCode-Tab-Groups/src/extension.ts#L169-L199) 中：

```typescript
commands.registerCommand(Commands.DeleteEditorGroupFromView, async (item: CustomTreeItem) => {
    if (item.getType() === TreeItemType.GROUP) {
        return; // GROUP 类型不在此处理
    }

    const itemType = item.getType();
    let groupItem: CustomTreeItem | undefined;
    let isFile = false;

    if (itemType === TreeItemType.FILE) {
        groupItem = item.getParent()?.getParent();  // FILE -> SPLIT -> GROUP
        isFile = true;
    } else if (itemType === TreeItemType.SPLIT) {
        groupItem = item.getParent();  // SPLIT -> GROUP
    }

    if (groupItem?.getType() !== TreeItemType.GROUP) {
        return;
    }

    const groupName = groupItem.getText();
    if (groupName === undefined) { return; }
    latestGroup = groupName;

    if (isFile) {
        groups.removeFile(item);  // 删除单个文件
    } else {
        const splitItem = item as SplitTreeItem;
        groups.removeViewColumn(groupName, splitItem.getViewColumn());  // 删除整个 Split
    }
});
```

**逻辑说明：**
- 点击 Split 节点的删除按钮时，调用 `groups.removeViewColumn()` 删除该分割视图中的**所有标签**。
- 点击 File 节点的删除按钮时，调用 `groups.removeFile()` 仅删除**单个文件**。

### 5.2 `removeViewColumn` 方法

在 [group.ts:L267-L280](file:///d:/Code/VSCode-Tab-Groups/src/group.ts#L267-L280) 中：

```typescript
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
```

**核心原理：** 调用 `serializeTabGroups` 时传入 `{ viewColumns: [viewColumn] }` 忽略参数，在序列化过程中跳过匹配的 `viewColumn`（参见 [constants.ts:L59](file:///d:/Code/VSCode-Tab-Groups/src/constants.ts#L59)），从而实现删除整个 Split 的效果。

### 5.3 `removeFile` 方法

在 [group.ts:L238-L255](file:///d:/Code/VSCode-Tab-Groups/src/group.ts#L238-L255) 中：

```typescript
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
```

**核心原理：** 通过 `fileItem.getParent()` 获取到所属的 `SplitTreeItem`，再通过 `split.getParent()` 获取到 `GroupTreeItem`。序列化时传入 `{ tabs: [...] }` 忽略参数，在序列化过程中跳过匹配的标签页。

---

## 六、序列化/反序列化中的 Split (viewColumn) 支持

在 [constants.ts:L55-L90](file:///d:/Code/VSCode-Tab-Groups/src/constants.ts#L55-L90) 中，`serializeTabGroups` 函数：

```typescript
export function serializeTabGroups(tabGroups: TabGroups, ignores?: { tabs?: Tab[], viewColumns?: number[] }): string {
    const serializedTabGroups = [];
    for (let i = 0; i < tabGroups.all.length; i++) {
        const tabGroup = tabGroups.all[i];
        if (ignores?.viewColumns?.includes(tabGroup.viewColumn)) { continue; }  // 忽略指定 viewColumn
        // ...
        serializedTabGroups.push({
            activeTab,
            isActive: tabGroup.isActive,
            viewColumn: tabGroup.viewColumn,  // 保存 viewColumn 以重建 Split
            tabs: serializedTabs,
        });
    }
    return JSON.stringify(serializedTabGroups);
}
```

- `viewColumn` 是 VSCode 编辑器的列号，对应 Split 的位置（1=左, 2=右, 3=更多分割）。
- 序列化时保存每个 `TabGroup` 的 `viewColumn`，反序列化时恢复，确保 Split 结构完整。

---

## 七、package.json 中的 Split 菜单绑定

在 [package.json:L128-L131](file:///d:/Code/VSCode-Tab-Groups/package.json#L128-L131) 中：

```json
{
    "when": "view == tab-groups-groups && viewItem =~ /^split$|^file$/",
    "command": "extension.deleteEditorGroupFromView",
    "group": "inline"
}
```

- `viewItem =~ /^split$|^file$/` 是一个正则匹配条件。
- 当树节点的 `contextValue` 为 `"split"` 或 `"file"` 时，才显示删除按钮（内联图标）。
- 这意味着 Split 节点和 File 节点共享同一个删除命令，但命令内部根据类型做出不同的删除行为。

---

## 八、CHANGELOG 中的 Split 相关历史

在 [CHANGELOG.md](file:///d:/Code/VSCode-Tab-Groups/CHANGELOG.md) 中有两条记录：

1. **`- Fix splits not being saved`** -- 修复了 Split（分割视图）没有被保存的 bug。
2. **`- Rename split tree item from Group to Split`** -- 将 Split 树节点的显示名称从 "Group" 重命名为 "Split"，使其语义更准确。

---

## 九、总结

| 维度 | 说明 |
|---|---|
| **核心类** | `SplitTreeItem` 继承自 `CustomTreeItem`，`type = 'split'` |
| **数据源** | 每个 Split 对应 VSCode 中的一个 `TabGroup`，通过 `viewColumn` 标识位置 |
| **UI 展示** | 树形结构：`GROUP > SPLIT (Split 1/2/3) > FILE`，Split 节点默认展开 |
| **创建逻辑** | 在 `Groups.getChildren()` 中，对 GROUP 下的每个不同 `viewColumn` 创建一个 Split 节点 |
| **删除逻辑** | `RemoveViewColumn()` 通过序列化时忽略指定 `viewColumn` 实现删除整个 Split |
| **命令** | `extension.deleteEditorGroupFromView` 同时处理 Split 和 File 的删除 |
| **菜单绑定** | `viewItem =~ /^split$|^file$/` 正则匹配控制删除按钮可见性 |
| **历史修复** | 修复过 "splits not being saved" 的 bug，以及将显示名从 "Group" 改为 "Split" |

## 每个标签组中的 Split 作用

在 VSCode Tab Groups 扩展中，**Split** 对应的是 VSCode 原生编辑器中的 **分割视图（Editor Group / Split Pane）**。下面从几个维度来详细解释：

---

### 1. Split 的本质

VSCode 的编辑器支持将标签页分割到不同的窗格中（比如左右并排、上下并排）。每个窗格就是一个 **Split**，在 VSCode 原生 API 中对应一个 `TabGroup`，每个 `TabGroup` 通过 `viewColumn` 属性来标识其位置：

| viewColumn | 含义 |
|---|---|
| `1` | 左侧/主编辑区 |
| `2` | 右侧分割窗格 |
| `3` | 更多分割（如底部、右侧第二个等） |

---

### 2. Split 在树形结构中的位置

每个 **标签组（Group）** 下面可以包含多个 **Split（分割视图）**，每个 Split 下面包含若干个 **标签页文件（File）**。整体结构如下：

```
📁 标签组 - 项目A (GROUP)
├── 📂 Split 1 (viewColumn=1)        ← 左侧主编辑区
│   ├── 📄 index.ts
│   ├── 📄 app.ts
│   └── 📄 utils.ts
├── 📂 Split 2 (viewColumn=2)        ← 右侧分割窗格
│   ├── 📄 styles.css
│   └── 📄 README.md
└── 📂 Split 3 (viewColumn=3)        ← 其他分割位置
    └── 📄 test.spec.ts

📁 标签组 - 项目B (GROUP)
├── 📂 Split 1 (viewColumn=1)
│   ├── 📄 main.go
│   └── 📄 go.mod
└── 📂 Split 2 (viewColumn=2)
    └── 📄 config.yaml
```

---

### 3. Split 节点如何生成

在 `Groups.getChildren()` 方法中，当展开一个 **Group** 节点时，代码会遍历该组内所有的 `TabGroup`（即所有分割窗格），**对每个不同的 `viewColumn` 值创建一个 `SplitTreeItem` 节点**。逻辑摘要如下：

```typescript
// 对 GROUP 展开时，为每个不同的 viewColumn 创建一个 SPLIT 节点
const group = this.groups[name];
return group.all.reduce((prev, curr) => {
    if (prev.find(item =>
        item.getType() === TreeItemType.SPLIT &&
        (item as SplitTreeItem).getViewColumn() === curr.viewColumn) === undefined) {
        prev.push(new SplitTreeItem(curr, name, element));
    }
    return prev;
}, []);
```

> 也就是说，Split 是按 **VSCode 分割窗格的实际位置** 来创建的，你在 VSCode 编辑器中打开了几个分割窗格，树中就显示几个 Split 节点。

---

### 4. Split 的 UI 展示

- 每个 Split 节点显示为 `"Split 1"`、`"Split 2"`、`"Split 3"` 等文本
- **默认展开**，方便直接看到其中的文件列表
- Split 节点和 File 节点右侧都有一个 **内联删除按钮**（由 `viewItem =~ /^split$|^file$/` 控制）
- 点击 Split 的删除按钮 → **删除整个分割视图中的所有标签页**
- 点击 File 的删除按钮 → **仅删除单个文件**

---

### 5. Split 的删除逻辑

删除 Split 时，代码通过序列化过程实现了"忽略指定 viewColumn"的效果：

```typescript
// 序列化时传入 { viewColumns: [目标 viewColumn] }
// 序列化过程中会跳过匹配 viewColumn 的所有标签
const serialized = serializeTabGroups(tabGroups, { viewColumns: [viewColumn] });
```

这样，反序列化后该 Split 中的所有标签页都会被移除。

---

### 6. 实际使用场景举例

假设你在 VSCode 中做如下操作：

1. 打开 `项目A`，编辑器左侧打开了 `index.ts`、`app.ts`、`utils.ts`
2. 将 `styles.css` 拖到右侧分割窗格（`Split 2`）
3. 再将 `test.spec.ts` 拖到底部（`Split 3`）

然后保存为标签组 `项目A`，恢复时就会看到树形结构中有 **3 个 Split**，分别对应你当时的 3 个分割窗格布局。

---

### 总结

| 维度 | 说明 |
|---|---|
| **Split 是什么** | VSCode 编辑器中的一个分割窗格（Editor Group） |
| **如何标识** | 通过 `viewColumn`（1=左, 2=右, 3=更多） |
| **树中位置** | `GROUP → SPLIT → FILE`，中间层节点 |
| **显示文字** | `Split 1`、`Split 2`、`Split 3` ... |
| **默认状态** | 展开，直接显示文件列表 |
| **删除行为** | 删除整个分割视图中的所有标签页（而非单个文件） |
| **保存/恢复** | `viewColumn` 会被序列化保存，恢复时重建同样的 Split 布局 |

