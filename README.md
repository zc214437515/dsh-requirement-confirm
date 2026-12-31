# 需求澄清确认官（`dsh-requirement-confirm`）

DSH 网页端插件，在「发消息前」和「模型动手前」各加一道确认：

1. **发前优化**：聊天输入框右侧有两个图标按钮——**星形图标**（优化提示词）和**滑块图标**（模型与开关，悬停有提示）。点星形图标，插件用**当前会话的模型**（或你在面板里指定的其它 provider/模型）产出一版结构化的需求描述，并**直接替换输入框内容**。你检查后点「确认发送」才会发出；可「撤回原文」「重新优化」或「取消优化」。
2. **逐项建议式提问**：优化时若发现关键歧义，会逐题给出 2–4 个选项（第一个是推荐项）和「其他」，点选或跳过即可；答完自动重新优化。
3. **干前确认**：发送后的消息末尾会带一段「执行协议」，要求模型先输出「我理解的：目标 / 范围 / 步骤 / 不做的事 / 假设」，并通过 `clarity_confirm_understanding` 工具等你点「确认开始实施」；在确认前不得动手。
4. **Agent 工具**：`clarify_ask`（一次一个问题 + 带推荐选项）与 `clarity_confirm_understanding`（提交理解并请求确认）。

## 边界（设计约束）

- 不替换原生输入框、不拦截 Enter、不向应用根节点注入 DOM（只注册输入框槽位的两个图标按钮、侧边栏入口，以及浮层用 portal 挂到 body 的临时节点）。
- 输入以 `/` 开头或含 `@` 引用时不自动优化（保护命令/引用的原样与可调用性），优化稿发送时也不会改动这些内容。
- 只有用户点「确认发送」才提交；未点确认不会自动发送。
- 不改全局 system prompt；协议只随本插件的优化消息附带，其它会话与 skill 调用不受影响。
- 停用插件（面板内或侧边栏开关）后，该会话的按钮与功能隐藏；卸载后无残留。

## 安装

本地已有此文件夹时，在 DSH 插件管理器里把本目录作为本地 bundle 安装（包名 `dsh-requirement-confirm`），或由开发者执行等价于 `dsh plugin --profile <profile> add <本目录>` 的操作。安装后刷新 Web GUI，输入框右侧会出现星形与滑块两个图标按钮。

### 分享到其他电脑 / 给他人安装

本插件是纯 JavaScript（Host `index.js` + Client `client.js` + manifest），不需要编译，也没有需要另外安装的 npm 依赖；打包整个目录即可分发。发布包 `dsh-requirement-confirm-0.1.0.tgz`（执行 `npm pack` 生成）已包含全部 6 个运行所需文件。安装完成后进入 **插件** 页确认出现「需求澄清确认官」，刷新 Web GUI 后输入框右侧出现星形和滑块图标。

三种分发方式，按方便程度排列：

1. **直接发 `.tgz` 文件（最适合给朋友/自己的另一台电脑）**
   把 `dsh-requirement-confirm-0.1.0.tgz` 通过网盘、聊天工具或 U 盘发过去；对方在 DSH 里打开 **插件 → 添加插件**（若界面支持选择本地包/目录），或者直接对该电脑上的 DSH Agent 说：「用 plugin_manager 的 install_bundle 安装 `/绝对路径/dsh-requirement-confirm-0.1.0.tgz`」。命令行等价形式：
   ```bash
   dsh plugin --profile <profile> add /绝对路径/dsh-requirement-confirm-0.1.0.tgz
   ```
   也可以让对方解压 tgz 后，把安装源指向解压出来的目录绝对路径。安装源必须是绝对路径（tar 包或目录均可）。
2. **从 GitHub 安装（已发布，公开可下载）**
   - 仓库：<https://github.com/zc214437515/dsh-requirement-confirm>
   - Release：<https://github.com/zc214437515/dsh-requirement-confirm/releases/tag/v0.1.0>
   - 在 DSH 里添加插件，安装源填 `github:zc214437515/dsh-requirement-confirm`
   - 或填 Release 的 tgz 直链：
     `https://github.com/zc214437515/dsh-requirement-confirm/releases/download/v0.1.0/dsh-requirement-confirm-0.1.0.tgz`
   - 不想用 Git 安装时，可在 Release 页直接下载 `dsh-requirement-confirm-0.1.0.tgz`（或 `.zip`），解压后用目录/包文件的绝对路径安装。
   从 Git 安装需要对方电脑能访问 GitHub 且装有 git。
3. **发布到 npm（安装源只需一个包名）**
   在仓库根目录执行 `npm publish`（需已有 npm 账号并登录，包名 `dsh-requirement-confirm` 必须未被占用；已被占用时改成自己的作用域名，例如 `@yourname/dsh-requirement-confirm`，同时修改 `package.json` 的 `name` 与 `cordis.patch.yml` 的 `name`）。发布后对方安装源直接填包名即可。

> 提示：DSH 的插件安装发生在目标电脑的当前 profile，不会自动同步；发给别人的 `.tgz` 不包含你在本机 localStorage 里的模型选择与停用状态，对方首次安装后默认跟随会话模型。

## 已知限制

- 模型是否严格遵守「先确认再实施」取决于模型对协议的执行；工具与文案已强约束，但未在服务端强制阻断。
- 发送前自动优化（按 Enter 先优化）默认不做：原生 Enter 直接发送，强行拦截会影响 `/` 命令与 skill。
- 无独立配置页；模型覆盖保存于本浏览器 localStorage。
- `clarify_ask` / `clarity_confirm_understanding` 两个工具注册在全局工具表里，不会按会话的开关隐藏；只有带执行协议的消息才会引导模型使用它们。会话停用状态保存在浏览器 localStorage。
