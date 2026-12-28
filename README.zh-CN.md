# Better Live Coding

[English](README.md) · **简体中文**

**现场写代码，不再出错。** 先录制一遍写代码的过程；演讲、讲课或录视频时，每按一次 **Enter**，下一步的代码就会以真人打字的
节奏出现在真实的 VS Code 编辑器里，带语法高亮和 IntelliSense，可以跨任意多个文件。你只管讲，代码每次都对。

适用于任何语言和框架，所有内容都留在你的电脑上。

![Better Live Coding 演示：每按一次 Enter 输入下一个语义步骤，带 IntelliSense 和参数提示，输出面板记录每个已验证的步骤](docs/images/demo.gif)

## 两分钟上手

1. 打开一个项目，在命令面板中运行 **Better Live Coding: 开始录制**。
2. 写一段代码，按 `Ctrl+Alt+N`（Mac 上是 `Cmd+Alt+N`），给这一步起个标题。每一步都这样做。
3. 运行**完成录制**，选择*从头播放*，然后按 **Enter**。

代码已经在 Git 里？可以直接把提交变成步骤。演讲中出了状况，可以随时跳过、重来或恢复任意一步。

## 功能

- **从 Git 提交生成**：勾选几个提交，每个提交变成一步，不用录制。
- **语义步骤**：一次 Enter = 一个有意义的开发单元（一组状态、一个 UI 区块、一个函数、一个 endpoint），即使跨多个文件。
  状态栏显示 `Stage 2 · Step 3/6`。
- **十种操作**：`insertBefore`、`insertAfter`、`replace`、`delete`、`createFile`、`deleteFile`、`moveCursor`、
  `selectRange`、`openFile`，以及受限的 `replaceFile`（仅用于显式声明的瞬时变更）。
- **严格锚点**：文本、正则或行列。锚点不存在或不唯一时立即停止当前步骤并给出可操作的错误，绝不猜测位置。
- **确定性 Human Mode**：逐字符速度变化、标点/换行/空行/代码块结束停顿、思考停顿和文件切换停顿；同一配置每次彩排节奏完全一致。
- **快速档与慢速档**：状态、类型、HTML、CSS 为 12–25 ms/字符；import、函数、endpoint 为 35–60 ms/字符；可自动判断，也可按步骤或操作指定。
- **VS Code 原生效果**：输入 `request.` 后显示 IntelliSense、输入 `handleUpload(` 后显示参数提示、替换前先显示选区、自动滚动、光标定位；提示框在继续输入前自动收起。
- **非线性顺序**：先写按钮再写处理函数，切到后端再回到前端。
- **即兴修改**：在两步之间随意改代码，后面的步骤会接着你的修改继续播放。
- **讲稿**：为每一步写下要说的话，显示在自己屏幕上的单独窗口里。
- **练习模式**：学员自己写每一步，插件逐步检查，需要时给提示或答案。
- **Checkpoint**：初始状态加每个步骤一个 checkpoint，崩溃或重载后可识别；Skip、Restart、Restore 只写入声明过的文件。
- **配置验证**：Schema 规则、ID 唯一、路径安全、锚点存在且唯一、所有步骤完整试运行，并与预期最终目录比对。
- **候选差异生成**：比较两个目录，生成带锚点的候选操作*草稿*，由你自行组织为语义步骤。
- **隐私优先**：不联网、无遥测，从不读取 `.env*` 或凭据。

## 安装

在 VS Code 的扩展视图中搜索 **Better Live Coding** 并安装。如果你的编辑器里搜不到，从 [最新 Release](https://github.com/nhyo/better-live-coding/releases/latest) 下载 `better-live-coding-1.18.0.vsix`，然后：

```bash
code --install-extension better-live-coding-1.18.0.vsix
```

或在“扩展 → … → 从 VSIX 安装…”中选择文件。需要 VS Code 1.90 或更新版本。

## 录制演示

> 界面跟随 VS Code 的显示语言。中文界面需要安装 VS Code 的中文语言包；下文使用英文命令名，中文名称见[命令表](#命令与快捷键)。

创建演示最快的方式，是把代码正常写一遍：

1. 打开项目，运行 **Better Live Coding: Start Recording**。
2. 照常写代码，可以改任意多个文件。
3. 每写完一步，运行 **Record Step**（`Ctrl+Alt+N` / `Cmd+Alt+N`，或点击状态栏）并输入标题。
   **Undo Last Recorded Step** 只撤销最后一次标记，不会改动你的文件。
4. 重复以上步骤，最后运行 **Finish Recording**，选择 *Play from the Beginning* 即可播放。

写代码时，Better Live Coding 侧边栏中的 **Recording** 面板会显示当前的录制情况：

- **Now: step N**：上次标记之后改动了哪些文件、各增删多少行，随输入实时更新。
- **已录制的步骤**：每一步包含的内容；点铅笔图标可以改标题。
- **Not recorded**：无法录制的文件，例如图片。

点击文件可以对比这一步前后的差异。列表里有 *Record this step…*（记录这一步）和 *Finish recording…*（完成录制），撤销和放弃在面板顶部的工具栏。
没有录制且文件夹里已有演示时，面板会显示 *Play from the Beginning*（从头播放）和 *Continue from the Current State*（从当前状态继续）按钮。

每一步播放的是修改的*最终结果*，不包含打错和返工的过程。同一步内先新建文件，再从上到下编辑，最后删除文件；想换讲解顺序可以修改
`presentation.json`。已有的演示会改名备份，不会被覆盖。重新加载窗口后可以继续录制。

录制会保存并读取所选文件夹中的文本文件，并在 `.better-live-coding/recording.json` 中保留一份副本，直到完成或放弃录制。
环境文件、凭据、`node_modules` 和版本控制目录永远不会被录制；构建产物和锁文件由 `betterLiveCoding.recordingExclude` 排除。
二进制文件、非 UTF-8 文件和超过 512 KB 的文件会被跳过，并列在输出面板中。

## 从 Git 提交生成演示

代码已经在 Git 里，就不用再写一遍：

1. 打开项目，运行 **Better Live Coding: Create Presentation from Git Commits**（从 Git 提交生成演示），或点击 Recording 面板里的按钮。
2. 勾选要演示的提交并输入标题。每个勾选的提交变成一步，步骤名取自提交信息的第一行；中间没勾选的提交会并入下一个勾选的步骤。
3. 选择 *Play from the Beginning*（从头播放）。

列表显示当前分支最近 200 个提交，合并进来的分支只显示合并提交。仓库的第一个提交只能作为起点。提交越小越适合演示：一次新增几百行的提交会逐行输入。
如果工作区是仓库的子文件夹，只使用该子文件夹里的文件。

播放时会把相关文件改写成旧版本，所以**请先提交或暂存（stash）你的工作**；生成演示时如果这些文件有未提交的修改，会先提醒你。
如果没有勾选最新的提交，演示结束后文件会停在最后勾选的那个提交；在“源代码管理”视图中放弃更改，就能回到当前代码。

不导入的文件与录制相同：环境文件、凭据、构建产物、锁文件、二进制文件和超过 512 KB 的文件，另外还有链接、子模块和 Git LFS 文件。
提交历史通过 VS Code 自带的 Git 扩展读取，不会改动你的分支、提交和暂存区。

## 编辑步骤

录制或导入的步骤只有标题。运行 **Better Live Coding: Edit Steps**（编辑步骤，也可以从 Recording 面板打开）可以：

- 修改步骤标题，或填写目标说明；说明会显示在步骤面板里，练习模式的学员也能看到；
- 为步骤写讲稿，见[讲稿](#讲稿)；
- 把一步与下一步合并，例如导入的提交太零碎时；
- 把一步拆成两步：勾选先讲的改动，其余的成为下一步。也可以勾选靠后的改动，让它先出现；拆开后再合并，就只改变顺序；
- 把一步在本章内上移或下移，最终代码不变；改动了相同几行的两步不能调换；
- 从某一步开始新章节，重命名章节，或并入上一章。

这些修改不会改变最终的代码，但和修正代码一样，会被视为演示的新版本：演示或练习到一半时保存的进度会重新开始。
列表里的“撤销上一次修改”可以撤销打开窗口以来的修改。

拆分时，大段代码和新建的文件会按代码段列出：函数、类里的方法，以及其他用空行隔开的部分。勾选方法时会自动带上类的外框。
中间没有空行的代码不会再拆；互相依赖的改动也不能分开。

### 补录步骤

想在已有的演示里加内容，不用从头录。选一步，再选“在这一步之后补录”（第一步还可以选“在这一步之前补录”）：

1. 文件会切换到那一步完成时的状态。切换前会列出要改写的文件；不属于演示的代码会丢失，请先提交或另存再确认。
2. 和平常录制一样写代码，每写完一步运行 **Record Step**，可以连录几步。
3. 运行 **Finish Recording**，新步骤会插入原来的位置，后面的步骤自动调整。如果后面的步骤改了同一处，会弹窗显示两个版本由你决定。
   “撤销上一次修改”可以一次撤销所有新步骤。

补录期间不能使用“编辑步骤”的其他功能，完成或放弃录制后恢复。放弃时演示保持原样，你写的代码会留在文件里。
如果配置了 `workspace.initialDirectory`，演示之前没用过的文件也要放进该目录，内容与补录之前相同。

### 删除步骤

“删除这一步”会去掉不想演示的步骤和它写的代码，后面的步骤会自动调整，不用重录。

- 如果后面的步骤改过这段代码，会弹窗显示两个版本，由你决定那一步是否保留它。
- 没有内容可做的步骤会一并删除，例如只是撤回这段代码的那一步；删除后会告诉你是哪些。
- 如果后面的步骤仍在使用被删除步骤声明的变量、函数或类，也会提示。
- 不会改动你的工作文件。如果配置了 `workspace.finalDirectory`，需要自行更新该目录。

### 修正某一步的代码

录完才发现写错了，不用重录：选择写错的那一步，再选“修正代码”。会打开这一步前后的对比，在右侧修改并保存，
后面的步骤会自动带上修正。

- 如果后面的步骤也改了同样的词，会弹窗显示两个版本，由你决定那一步完成后保留哪个。
- 改名后，如果后面的步骤仍在使用旧名称，会提示是哪几步，点“那里也改为……”就能一次全部改掉。后面步骤代码里的整个单词都会替换，
  包括字符串、注释和其他文件；标题和目标说明不会改。只有新名称在演示里没用过时才提供。
- 不会改动你的工作文件。如果工作文件里还是旧版本，下次开始演示时会提示恢复检查点。
- 只能修正这一步新建或编辑的文件。如果配置了 `workspace.finalDirectory`，需要自行更新该目录。

如果第一步之前的代码就有错，在列表顶部选“修正起始文件”，修改后保存即可，规则与上面相同。改动会写入
`.better-live-coding/checkpoints/initial.json` 里记录的起始状态；如果配置了 `workspace.initialDirectory`，则修改该目录里的文件。
列表里只有演示用到的文件。

## 讲稿

在“编辑步骤”里选一步，再选“写讲稿”。各要点之间用“ / ”（两边有空格）隔开，每个要点显示为一行。然后运行
**Better Live Coding: Open Presenter View**（打开演讲者视图，步骤面板的工具栏里也有），它会在单独的窗口里显示：

- 刚讲过的步骤和下一步的讲稿；
- 再下一步的标题、当前进度和剩余打字时间；
- 已经讲了多久，以及与上次完整演示的对比。

把这个窗口移到观众看不到的屏幕上，只共享写代码的窗口。按 Enter 之前先点一下代码。代码不会打开到讲稿窗口里。

讲稿保存在 `presentation.json` 的 `notes` 字段，拿到这个文件的人都能看到。步骤面板、讲义和练习模式不会显示讲稿。

### 排练计时

打字只是演讲的一部分，所以插件会记录整场的用时，讲解和停顿都算在内。先从第一步到最后一步完整讲一遍，下次演示时，
演讲者视图会显示比上次快还是慢、上次一共用了多久，以及上次在下一步上花了多久。

- 从第一步开始、没有跳过步骤、也没有退回更早的步骤，才算一次完整演示。每次完整演示的用时会替换上一次的。最后一步打完之后的时间不计入。
- 用时跟着步骤走，修正代码或移动步骤后仍然保留；添加步骤后需要重新排练一次。
- 用时由 VS Code 保存在你的电脑上，不写入项目，也不会发送到任何地方。练习模式不计时。

## 导出讲义

运行 **Better Live Coding: Export Handout**（导出讲义，也可以从 Recording 面板打开），把演示保存成学员可以带走的 Markdown 文件，
包含起始文件、每一步的说明和代码改动，以及完成后的文件。不会上传任何内容。演示修改后讲义不会自动更新，需要重新导出。

## 手动编写：3 分钟快速开始

1. 在 VS Code 中打开项目文件夹。
2. 运行 **Better Live Coding: Initialize Presentation**。它会创建 `.better-live-coding/`，包含可直接运行的示例配置、
   JSON Schema 和说明文件；已有文件永远不会被覆盖。
3. 编辑 `.better-live-coding/presentation.json`：设置 `workspace.workingDirectory`，把示例章节替换为你自己的步骤
   （Schema 提供自动补全和字段说明）。
4. 把文件恢复到起始状态，运行 **Better Live Coding: Generate Checkpoints**（或用 `workspace.initialDirectory` 指向一份干净副本）。
5. 运行 **Better Live Coding: Validate Presentation**，直到 0 个错误。
6. 运行 **Better Live Coding: Start Presentation Mode**，点击编辑器，按 **Enter**。

想直接体验：把 [`examples/basic-typescript`](examples/basic-typescript) 作为文件夹打开并运行 *Start Presentation Mode*，
扩展会提示从 `initial/` 创建 `practice/` 工作副本。

## 配置格式

```jsonc
{
  "$schema": "./presentation.schema.json",
  "version": 1,
  "title": "My Live Coding Demo",
  "workspace": {
    "workingDirectory": "practice",   // 现场输入发生的目录（相对工作区）
    "initialDirectory": "starter",    // 可选：干净的起始状态
    "finalDirectory": "solution",     // 可选：预期最终状态（用于验证）
    "newFileEol": "lf"                // createFile 新建文件的行尾
  },
  "humanMode": { "enabled": true, "seed": "my-presentation" },
  "chapters": [
    {
      "id": "upload",
      "title": "Upload a file",
      "steps": [
        {
          "id": "upload-function",
          "title": "Implement upload function",
          "objective": "Upload a selected file and display the returned URL",
          "operations": [
            {
              "type": "insertBefore",
              "file": "src/app.ts",
              "anchor": { "text": "// upload" },
              "pace": "slow",
              "text": ["async function upload(file: File) {", "  // …", "}", ""]
            }
          ]
        }
      ]
    }
  ]
}
```

所有 `file` 都相对于 `workspace.workingDirectory`；绝对路径、`..` 以及敏感路径（`.env*`、密钥、`node_modules`、`.git` 等）会被拒绝。
完整参考见 [docs/configuration.md](docs/configuration.md)。

### 操作字段

| 字段 | 含义 |
| --- | --- |
| `type` | 十种操作类型之一 |
| `file` | 目标文件（相对路径） |
| `anchor` | `{ "text" }`、`{ "regex", "flags" }`、`{ "line", "column" }`、`{ "line", "column", "endLine", "endColumn" }`，或限定在某一 `line` 内的 `text`/`regex` |
| `text` | 字符串，或按 `\n` 连接的行数组（输入时使用文档自身的行尾） |
| `expectBefore` / `expectAfter` | 编辑前/后必须存在的文本 |
| `pace` | `fast`、`slow` 或 `auto`（默认） |
| `thinking` | 定位后显示为 `Thinking · …` |
| `effects` | `auto`、`suggestAfter`、`parameterHintsAfter` |
| `scroll` | `center`、`centerIfOutside`（默认）、`top`、`minimal`、`none` |
| `cursor` | `moveCursor` 的 `start`/`end` |
| `transient` | `replaceFile` 必须为 `true` |

## JSON Schema

扩展自带 `schemas/presentation.schema.json`，并自动关联到所有 `.better-live-coding/presentation.json`（自动补全、字段说明、
枚举建议、类型与路径格式检查、缺少字段提示）。*Initialize Presentation* 还会把它复制到配置旁边，方便其他编辑器使用。

## 语义步骤

一个步骤应当是**观众能说出名字的单元**：“定义选择状态”“创建 Upload 按钮”“实现 POST endpoint”。把组成这个单元的操作
（即使跨文件）放进同一个步骤。**不要**为了增加 Enter 次数，把函数头和函数体、按钮的标签和文本、endpoint 的校验和返回值拆开。
同一步骤的所有操作是一个 checkpoint 事务：任何一个无法执行，整个步骤停止，绝不猜测。

## Human Mode

Human Mode 默认开启，且完全确定（基于 seed、步骤、操作和字符的哈希，不使用 `Math.random`）。它加入标点、换行、空行、
代码块结束停顿，文件切换后的停顿，以及定位后的*思考*停顿（状态栏：`Thinking · Implement upload function`）。替换前先选中旧文本，
插入前先放置光标，步骤结束后光标停在所输入代码末尾。不会故意制造拼写错误。用 `betterLiveCoding.humanMode: false` 或
`"humanMode": { "enabled": false }` 关闭后，按 `betterLiveCoding.fixedTypingDelayMs` 固定速度输入。

### 快速档与慢速档

| 档位 | 默认值 | 用途 |
| --- | --- | --- |
| 快速 | `betterLiveCoding.fastTypingDelayMinMs` 12 – `fastTypingDelayMaxMs` 25 ms/字符 | 状态、类型、HTML、CSS、简单 UI、普通对象 |
| 慢速 | `betterLiveCoding.slowTypingDelayMinMs` 35 – `slowTypingDelayMaxMs` 60 ms/字符 | import、完整函数、GET/POST/DELETE endpoint、核心逻辑 |

`"pace": "auto"`（默认）时，import、函数定义和 endpoint 定义使用慢速，其余使用快速；可在步骤或操作上设置 `pace` 覆盖。

### 速度与时长

`Ctrl+Alt+.` 加快，`Ctrl+Alt+,` 放慢（macOS 用 `Cmd`），范围 0.5× 到 3×。正在打字时也能调，并按工作区记住。
**Better Live Coding: Set Playback Speed**（设置播放速度，步骤面板标题栏也有按钮）会列出每种速度下打字要花多久。
步骤面板显示当前步骤和剩余部分的打字时间，不包括你在步骤之间讲解的时间。
VS Code 输入每个字符本身要几毫秒，所以快节奏的代码在 3× 时可能比显示的时间长。

## VS Code 原生提示

输入时，扩展会在 `identifier.` 之后调用 `editor.action.triggerSuggest`，在 `identifier(` 之后调用
`editor.action.triggerParameterHints`；可用 `effects.suggestAfter`（如 `"request."`、`"Resp"`）和
`effects.parameterHintsAfter` 增加触发点。候选只*显示*，最终代码从不依赖语言服务给出的候选；提示框会在继续输入前、步骤完成前自动收起。
用 `betterLiveCoding.editorEffects: false` 或 `"effects": { "auto": false }` 关闭。

## 命令与快捷键

| 命令 | 中文界面中的名称 | 默认快捷键 |
| --- | --- | --- |
| Better Live Coding: Initialize Presentation | 初始化演示 | |
| Better Live Coding: Start Recording | 开始录制 | |
| Better Live Coding: Create Presentation from Git Commits | 从 Git 提交生成演示 | |
| Better Live Coding: Record Step | 记录这一步 | `Ctrl+Alt+N` / `Cmd+Alt+N`（录制中） |
| Better Live Coding: Undo Last Recorded Step | 撤销上一次记录 | |
| Better Live Coding: Finish Recording | 完成录制 | |
| Better Live Coding: Discard Recording | 放弃录制 | |
| Better Live Coding: Start Presentation Mode | 开始演示 | |
| Better Live Coding: Run Next Step | 播放下一步 | `Enter`（演示模式且编辑器获得焦点） |
| Better Live Coding: Pause or Resume | 暂停或继续 | `Ctrl+Alt+P` / `Cmd+Alt+P` |
| Better Live Coding: Set Playback Speed | 设置播放速度 | |
| Better Live Coding: Play Faster | 加快播放 | `Ctrl+Alt+.` / `Cmd+Alt+.` |
| Better Live Coding: Play Slower | 放慢播放 | `Ctrl+Alt+,` / `Cmd+Alt+,` |
| Better Live Coding: Skip Current Animation | 跳过当前动画 | `Ctrl+Alt+S` / `Cmd+Alt+S` |
| Better Live Coding: Restart Current Step | 重播当前步骤 | `Ctrl+Alt+R` / `Cmd+Alt+R` |
| Better Live Coding: Restart from Initial Checkpoint | 从头重新开始 | |
| Better Live Coding: Restore Checkpoint | 恢复检查点 | |
| Better Live Coding: Validate Presentation | 校验演示 | |
| Better Live Coding: Preview Steps | 预览步骤 | |
| Better Live Coding: Open Presenter View | 打开演讲者视图 | |
| Better Live Coding: Generate Checkpoints | 生成检查点 | |
| Better Live Coding: Generate Candidate Operations from Two Directories | 对比两个目录并生成候选操作 | |
| Better Live Coding: Edit Steps | 编辑步骤 | |
| Better Live Coding: Export Handout | 导出讲义 | |
| Better Live Coding: Start Practice Mode | 开始练习 | |
| Better Live Coding: Practice: Show a Hint | 练习：给我提示 | `Ctrl+Alt+H` / `Cmd+Alt+H`（练习中） |
| Better Live Coding: Practice: Compare with the Solution | 练习：对比答案 | |
| Better Live Coding: Practice: Write This Step for Me | 练习：帮我写这一步 | |
| Better Live Coding: Exit Presentation Mode | 退出演示 | `Ctrl+Alt+Q` / `Cmd+Alt+Q` |

**Enter** 只在演示模式开启*且*文本编辑器获得焦点时生效；在集成终端、补全框、重命名框和查找框中不会触发。步骤执行期间的 Enter
会被吞掉并忽略。*Exit Presentation Mode* 后 Enter 恢复正常。点击状态栏项也可以运行下一步。

## 即兴修改

观众问“换个写法行不行？”，直接在两步之间改代码，然后按 **Enter**。后面的步骤会放进你改过的文件里继续播放：

- 改在别处的内容都会保留，即使它让下一步要改的代码换了位置。
- 下一步要写的代码如果你已经一字不差地写好，就不会重复输入。
- 如果你和下一步改了同一处，弹窗会列出两个版本：*Keep Mine*（保留我的）跳过这一步的这个部分，*Use the Script*（使用脚本）
  用脚本内容替换你在该处的修改。

合并只看文本，不检查结果能否编译，例如你改了后续步骤会用到的变量名。请在两步之间修改，不要在输入过程中或暂停时修改，否则这一步会停止。
想放弃自己的修改，请用 *Restore Checkpoint*（恢复检查点）。只有演示声明过的文件参与合并，其他文件不会被改动。

## 练习模式

演示之后，可以让观众自己把同样的代码写一遍。把项目文件夹连同 `.better-live-coding` 目录一起发给他们，运行
**Better Live Coding: Start Practice Mode**（开始练习），或点击 Recording 面板里的*开始练习*。练习时 Enter 就是普通的换行。

- **步骤**面板显示这一步要写什么、哪些文件还不对。代码写对了就算完成，不需要保存，随后自动显示下一步。
- **提示**（`Ctrl+Alt+H` / `Cmd+Alt+H`）：第一次告诉你改哪里，第二次显示代码。
- **对比答案**打开差异对比；**帮我写这一步**像演示那样把这一步打出来；**重新写这一步**回到这一步的起点。后两项在替换你写的代码之前会先询问。
- 可以中途退出，下次接着练。如果文件里已经是写完的代码，会询问是否从头开始。

代码需要与演示逐行一致，包括命名；写法不同但同样正确的答案无法识别。空行、行尾空格和缩进宽度不影响判断，
很多语言还会忽略运算符两侧的空格和引号种类。Python、YAML 等语言会检查嵌套层级。

## Checkpoint 与恢复

- **Checkpoint 0** 是初始状态（来自 `workspace.initialDirectory` 或 `.better-live-coding/checkpoints/initial.json`）；
  checkpoint *N* 是第 *N* 步完成后的状态。
- `checkpoints/manifest.json` 保存每个 checkpoint 的 SHA-256 哈希（已规范化行尾）。
- 启动时会把当前文件与所有 checkpoint 比对。步骤执行中崩溃或 *Reload Window* 后，没有 checkpoint 能匹配，扩展会建议恢复最后保存的
  checkpoint，并列出将被改写的全部文件。
- 每个步骤开始前都会比对预期起点；如果你改过文件，这一步会[适配你的修改](#即兴修改)。
- **Skip** 写入正在运行步骤的完整终点 checkpoint；**Restart Current Step** 回滚到正在运行的步骤（空闲时为刚播完的步骤）
  的起点并重新执行，若期间手动改过声明的文件会先询问，这一步之前的修改会保留；**Restore Checkpoint** /
  **Restart from Initial Checkpoint** 会先显示将被修改的文件。
- 只会写入声明过的文件（操作目标和 `workspace.files`）。`.env*`、凭据、依赖目录和任何未声明文件都不会被修改。
- 保存使用 *Save without Formatting*，format-on-save、去除行尾空格、末尾换行等保存参与者都不会改写 checkpoint。支持 LF 与 CRLF；
  位置始终使用行列，从不使用原始 offset。

## 预览面板

**Preview Steps** 在独立的活动栏容器中打开只读的 *Better Live Coding* 视图（不会遮挡编辑器），显示标题、当前章节和步骤、教学目标、
涉及文件、操作数量、Pace、下一步、当前 checkpoint、大纲和快捷键。

## 候选操作

**Generate Candidate Operations from Two Directories** 比较起点和终点目录，生成 `.better-live-coding/candidates.json`：新增/删除文件，
以及带锚点的插入/替换/删除操作，按启发式类别（状态/标记/样式、函数、import、endpoint、删除）和文件分组。结果明确是**草稿**：
不会把每一行差异变成一个步骤，也不会决定教学顺序；请自行合并为语义步骤并安排顺序。二进制和非 UTF-8 文件会被跳过，并列在 `skipped` 中。

## 示例

| 示例 | 展示内容 |
| --- | --- |
| [`examples/basic-typescript`](examples/basic-typescript) | 变量、函数、多文件、新建与删除文件、最后补错误处理、CRLF 文件、Human Mode、checkpoint 恢复 |

## 常见问题

**按 Enter 插入了换行而不是执行步骤。** 演示模式未开启、编辑器没有焦点，或打开了补全/重命名/查找框。点击编辑器或状态栏项。

**提示“Anchor is not unique”。** 扩展锚点文本、添加 `"line"`，或使用正则。引擎拒绝猜测。

**提示“The presentation files do not match any checkpoint”。** 有人修改了声明文件，或步骤被中断。接受建议的恢复（对话框会列出所有将被改写的文件），或使用 *Restore Checkpoint*。

**能否保持节奏但整体更快？** 调低 `betterLiveCoding.*` 延迟即可，节奏依旧确定。

**支持任何语言吗？** 支持。扩展只编辑文本，语言功能来自你安装的其他扩展。

## 开发与测试

```bash
npm ci
npm run compile
npm test                      # 单元测试（node:test）
npm run validate:schema       # Ajv 编译 Schema 并校验示例
npm run validate:examples     # 对每个示例执行完整的 Validate Presentation
npm run replay -- examples/basic-typescript --scenario   # 无界面完整回放（含 Human Mode 计时）
npm run test:integration      # 真实 VS Code 扩展宿主集成测试
npm run test:ui               # 在真实 VS Code 窗口里按键、点击并回答弹窗
npm run scan                  # 敏感信息与本地路径扫描
npm run package               # 打包 VSIX
```

测试覆盖：配置解析、JSON Schema、无效 JSON、缺少字段、重复 ID、路径逃逸、锚点不存在/不唯一、所有操作类型、多操作事务、
非线性文件顺序、状态机、重复 Enter、Pause/Resume、Skip、Restart、checkpoint 恢复、意外修改检测、LF/CRLF、不格式化保存、
自身编辑事件抑制、确定性 Human Mode、快慢档及自动分类、最终目录验证、未声明文件不被修改、`.env.local` 隔离。
集成测试在开启激进保存参与者的真实 VS Code 中端到端运行示例和一次录制。CI 在 Windows 和 Linux 上运行全部检查。

## 架构

```
src/
├── config/        配置模型 + 无依赖校验器（与 JSON Schema 一致）
├── engine/        锚点、纯函数操作规划、节奏、状态机、步骤执行器、宿主接口
├── checkpoints/   checkpoint 构建/识别/清单、安全文件访问、生成
├── presentation/  会话编排、项目加载与验证、预览模型、候选差异、初始化模板
├── extension/     VS Code 适配层：宿主实现、控制器（命令/UI）、预览 Webview
├── testing/       内存与磁盘编辑器宿主 + 虚拟时钟（测试与无界面回放）
└── utilities/     文本/行尾/位置工具、路径安全
```

引擎不依赖 `vscode`，同一份代码运行在测试、无界面回放和扩展中。详见 [docs/architecture.md](docs/architecture.md)。

## 隐私

Better Live Coding 完全离线工作：无遥测、不发起网络请求、不上传或分享源代码、不执行 shell 命令、从不读取 `.env*` 或凭据、
从不写入演示未声明的文件（仅在你录制、比较目录或导入提交时读取）、不在日志中输出环境变量，并拒绝逃逸工作区的路径。详见 [SECURITY.md](SECURITY.md)。

## 已知限制

- 输入通过 `TextEditor.edit` 完成，因此编辑器的自动闭合括号、自动缩进和片段展开不会生效（结果严格等于配置文本）。
- 代码输入到一半时语言服务诊断可能闪烁，这是真实编辑器行为。
- IntelliSense 内容取决于用户的语言扩展；只显示、不依赖。
- 一个演示只能编辑其所在工作区文件夹内的文件，不支持跨多个根文件夹的演示。
- 不支持二进制文件作为演示文件。
- `Ctrl+Alt+P/S/R/Q` 可能与其他扩展冲突，可在“键盘快捷方式”中重新绑定。

## 许可证

[MIT](LICENSE)
