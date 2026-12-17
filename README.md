# dsh-pet-remielle · 蕾米埃尔桌宠

[![npm version](https://img.shields.io/npm/v/dsh-pet-remielle)](https://www.npmjs.com/package/dsh-pet-remielle)
[![awesome dsh plugin](https://awesome-dsh-plugin.com/badge.svg)](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

由 **DSH 真实会话事件**驱动的多宠物网页桌宠：桌宠实时跟随 DeepSeek Harness 的任务进展，以贴纸动画 + 状态气泡呈现。

- 多宠物注册表 + 状态气泡（项目 / 阶段 / 待办 / 进度实时汇报）
- SSE 实时推送 + 可选的桌面悬浮窗（Electron 运行时按需下载并缓存在包外，透明置顶）
- 双击画画联动：粗笔刷揭示作品图（绘制中 → 得意中 → 淡出）
- 一键版本检查 + 增量更新
- 设置页与插件详情页共用设置（外观 / 宠物 / 行为 / 桌面悬浮 / 关于）

> 兼容 DeepSeek Harness（含其分支）的 web profile。**要求 DSH `>0.2.0 <0.4.0-0`，含 `0.3.0-rc.1`，Node.js `>=24.22.3`**。桌面悬浮模式默认关闭，可按需开启。

---

## 特性一览

| 能力 | 说明 |
|---|---|
| 状态来源 | DSH `session/event` 真实事件，非 DOM 抓取 |
| 状态机 | `PetReducer` 纯函数（含 mood 映射，可单测） |
| 消息协议 | 类型化协议（protocol.js） |
| 配置 | schemastery 持久化 + DSH 设置页 / 插件详情页 |
| 多 Session 优先级 | 审批 > 计划审核 > 等待回答 > 完成提醒 > 等待/错误 > 当前会话 > 状态优先级 > 更新时间。同级仅稳定前两名，第三名及以后仍随更新时间轮转 |
| 实时推送 | SSE 流（断线自动重连 + 轮询兜底） |
| 状态气泡 | 页面内与桌面悬浮均使用自适应两层牌叠：顶层状态卡 + 带 `+N` 的汇总背板；message + detail（项目 · 已完成 x/y · 阶段） |
| 会话操作 | 点卡片、`?` 或 `!` 打开对应会话。没有网页客户端在线时，桌面卡片会用系统浏览器打开 DSH |
| 普通审批 | `✓` 仅允许当前请求一次。优先使用 DSH 官方审批接口，旧版宿主兼容原生面板。请求被替换或回答失败时，请在会话里检查 |
| 电脑操作提醒 | Computer Use 首次使用说明（DSH 0.3.0-rc.3 起）、应用访问和系统输入授权均可提醒。单击桌宠可回到对应会话，确认说明或授权需在 DSH 中完成 |
| 未读提醒 | 支持 `sessionStatus` 的 DSH 会同步网页和桌面提醒。后台完成或中止显示绿点，失败显示粉圈。中止只提示有未读消息。旧版宿主沿用本地完成提醒 |
| 已读与手动未读 | 前台打开会话并加载内容后，DSH 会确认已读。后台标签页不会抢先清除。手动标记的未读会保留到重新进入会话或手动标为已读 |
| 余额 | 状态与用量都开启时，点气泡左侧圆点或在气泡上滚轮切换余额页（60s 自动刷新、数字滚动动画、网络抖动沿用最近余额）；停在当前页，不自动回落 |
| 今日已用 | 双模式任选：小鲸鱼记账（免令牌，余额差值累计）/ 实时·令牌（平台费用接口直接返回真实金额，精确） |
| 桌面悬浮 | Electron 透明置顶窗口（运行时按需下载/缓存，可选，默认关） |
| 多宠物 | 插件 → 蕾米埃尔桌宠 → 宠物（注册表 + 切换当前宠物） |
| 版本更新 | 内置检查 + 一键增量更新 |

---

## 贴纸（mood）→ 状态映射

| 贴纸 | 展示 | 触发场景 |
|---|---|---|
| 01 绘制中 | <img src="assets/pets/remielle/01.gif" width="56" alt="01 绘制中"/> | THINKING + streaming：流式输出（正在写回复）、双击画画 |
| 02 摸鱼中 | <img src="assets/pets/remielle/02.gif" width="56" alt="02 摸鱼中"/> | WORKING / ERROR：调用工具（查找/编辑/测试/命令） |
| 03 得意中 | <img src="assets/pets/remielle/03.gif" width="56" alt="03 得意中"/> | PULSE SUCCESS：回合完成、绘制完成、点击互动 |
| 04 思考中 | <img src="assets/pets/remielle/04.gif" width="56" alt="04 思考中"/> | THINKING：回合/步骤开始、推理、结果整理 |
| 05 等待中 | <img src="assets/pets/remielle/05.gif" width="56" alt="05 等待中"/> | WAITING：提问回答、审批等待、计划待审、回合挂起（blocked） |
| 06 待机中 | <img src="assets/pets/remielle/06.gif" width="56" alt="06 待机中"/> | IDLE / DISCONNECTED：空闲、回合结束之后 |

多 Session 同时运行时按 `审批 > 计划审核 > 等待回答 > 完成提醒 > 等待/错误 > 当前会话 > 状态优先级 > 更新时间` 选择顶层任务；其余会话由可点击的 `+N` 汇总背板表示。子 Agent 默认忽略（可在设置开启）。

### 宠物定义约定

```
assets/pets/<id>/01.gif  绘制中（输出/画画）
assets/pets/<id>/02.gif  摸鱼中（工具/错误）
assets/pets/<id>/03.gif  得意中（完成/互动）
assets/pets/<id>/04.gif  思考中
assets/pets/<id>/05.gif  等待中
assets/pets/<id>/06.gif  待机中
```

可选扩展（不影响完整性校验）：
```
assets/pets/<id>/07.gif           额外贴纸槽位
assets/pets/<id>/pet-manifest.json  每贴纸对齐偏移 + 作品图数量
assets/pets/<id>/pics/<n>.png      作品图（双击宠物随机弹出，n 从 1 起）
```

`id` 只能含字母、数字、下划线、连字符。内置宠物：**蕾米埃尔**（remielle，素材版权见 `NOTICE`）。

---

## 安装

适用于 **DSH / DeepSeek Harness**（含 Fairy 等基于 DSH 的分支）的 web profile。

```powershell
# 方式一：npm 注册表（推荐，可一键增量更新）
dsh plugin --profile web add dsh-pet-remielle

# 方式二：GitHub 仓库（构建安装，无版本校验）
dsh plugin --profile web add github:Gin-7/dsh-pet-remielle

# 方式三：本地目录（开发调试，link 安装）
dsh plugin --profile web add D:\path\to\dsh-pet-remielle

# 方式四：GitHub Release tgz
dsh plugin --profile web add "C:\Users\you\Downloads\dsh-pet-remielle-<version>.tgz"
```

插件行 id：`dsh-pet-remielle`。卸载即复原，无残留。

---

## 更新

插件内置「宠物管理 → 更新」页 + 右下角更新气泡。注册表安装优先通过 DSH 官方插件管理器检查兼容版本并执行一键更新；管理器负责替换失败时的恢复，也可打开 DSH 插件页面操作。

| 安装形态 | 版本 | 更新方式 |
|---|---|---|
| 本地链接（link） | ≥ 0.3.0 | 一键 `git pull`（增量） |
| npm 注册表（registry） | ≥ 0.3.0 | 官方 `pluginManager.listVersions` / `updateBundle`；旧宿主保留 `pnpm update --latest` |
| 任意形态 | < 0.3.0 | **不支持自动更新**：0.3.0 起包名已变更，需彻底卸载旧版本后重新安装 |

> 说明：0.3.0 之前存在**包名/行 id 变更**（0.2.0 之前为 `@dsh-external/dsh-client-ui-pet-remielle`，0.2.0–0.3.0 为 `dsh-pet-remielle`）。直接 `git pull`/`pnpm update` 无法跨过该变更，所以低于 0.3.0 **必须先卸载旧版再重装新版**（否则会出现 `loaded without registering … via __ModuleLoader__.load` 之类的加载报错）。命令如下：

```powershell
# 按实际安装的旧行 id 卸载（以下两条按需执行）
dsh plugin --profile web remove @dsh-external/dsh-client-ui-pet-remielle   # 0.2.0 及之前
dsh plugin --profile web remove dsh-pet-remielle                            # 0.2.0 之后

# 重新安装最新版（npm 或 GitHub 均可）
dsh plugin --profile web add dsh-pet-remielle
# 或： dsh plugin --profile web add github:Gin-7/dsh-pet-remielle
```

> 在「插件 → 蕾米埃尔桌宠 → 关于」中，低于 0.3.0 的版本点击「一键更新」也会给出同样的卸载/重装指引，不会直接覆盖升级。

---

## 桌面悬浮模式（可选）

`desktopMode` 默认关闭。开启后使用 Electron 运行时拉起**透明、置顶、无边框**的独立窗口显示宠物。

- 开关记录显示偏好。桌面窗口确认可见后，网页宠物才会隐藏。右键网页宠物或打开「桌面悬浮」设置即可查看状态、手动重试或关闭桌面模式。
- 启动超时或窗口意外退出时，插件最多自动重试两次，依次等待 1 秒、3 秒。窗口稳定运行 30 秒后恢复两次重试机会，避免反复崩溃时不断重开。手动关窗不会触发重试。
- 宿主确认更新已生效或已回滚时会恢复桌面模式。需要重启时，网页宠物继续显示，重启 DSH 后再启动桌面窗口。
- 窗口支持拖动（位置自动记忆）、滚轮缩放、双击画画、右键菜单。
- 独立窗使用每窗私有本地通道加载素材、状态和配置，不依赖网页登录 Cookie；首帧加载且窗口可见后才隐藏网页宠物，启动失败时保留网页宠物。
- 状态/余额气泡与网页一致：堆叠会话卡、单圆点切换、提示文字与点击行为同网页；`✓` 需要网页客户端在线才能执行「允许一次」，离线时不补发审批。
- 已知限制：「有待处理内容」的绿点信息来自网页侧边栏，仅在**网页端在线时**同步给桌面窗。网页关闭期间出现的新提醒可能不出现在桌面气泡里，下次打开网页即可看到；日常保持网页开启则不受影响。
- 桌面窗按系统缩放自动补偿 UI 尺寸，与网页端视觉大小一致。
- 双击画画：作品显示在**桌面右上角**的独立小窗，粗笔刷沿对角来回揭示，完成后「得意中→淡出」。
- 右键菜单与网页端完全一致（见下方「使用」）。
- 关闭/切换后自动回到页面内；随 DSH host 退出自动关闭（宿主退出后最多 1 秒内消失）。
- 桌面窗的 Electron 数据目录固定在系统应用数据目录（Windows `%APPDATA%\dsh-pet-remielle`，macOS / Linux 落在各自的应用数据目录），**不放临时目录**——`%TEMP%` 会被系统磁盘清理连缓存一起删掉。同一时刻只允许一个桌面窗持有它：检测到另一个存活实例（宿主刚重启、旧窗口还没退完）时自动退避到带 pid 的兄弟目录，两者不共用同一份 Chromium 缓存。

**Electron 运行时来源（按顺序探测）**：`DSH_PET_ELECTRON` 环境变量 → **包外缓存**（`%LOCALAPPDATA%\dsh-pet-remielle\electron\v<版本>-<platform>-<arch>`；macOS/Linux 用各自缓存目录；插件更新不会再清掉）→ 旧 `vendor/electron-<platform>-<arch>/`（升级兼容：缓存为空时首次启动会自动迁移到包外）→ 系统已安装的 Electron → 均无则仅页面内展示。

如果 Windows 上非默认目录的 Electron 在窗口就绪前以 `0x80000003` 退出，桌宠会改用默认缓存重试一次。默认缓存缺失时，手动开启桌面模式会提示下载。取消后仍可使用网页宠物。重启 DSH 后会重新按配置探测。

> **首次运行**：若开启桌面悬浮模式但本机找不到 Electron 运行时，会**提示下载并安装**（需你确认，因 Electron 运行时约 100–220MB，Windows 最大）；下载并解压到包外缓存；失败则自动回落页面内展示，不会影响其他功能。也可手动把任一对应平台的 Electron 发行包解压到 `vendor/electron-<platform>-<arch>/`（下次启动会迁移到缓存），或设置 `DSH_PET_ELECTRON` 指向现有 electron 可执行文件（Windows：`electron.exe`；macOS：`Electron.app/Contents/MacOS/Electron`；Linux：`electron`）。

> **运行时占用与清理**：设置 → 宠物管理 → 桌面悬浮 页底部有「桌面运行时」区块，显示 Electron 缓存与窗口数据目录的路径、占用和文件数，可分别「清除」。清理运行时后，下次开启桌面悬浮会重新下载约 220 MB；桌面悬浮窗正在运行时不允许清理运行时缓存与窗口数据。

### 平台能力

| 平台 | 桌面悬浮窗 | 页面内桌宠 |
|---|---|---|
| Windows x64 | ✓（Electron 透明置顶窗口） | 桌面窗就绪后隐藏 |
| macOS（arm64 / x64） | ✓（自动下载对应 darwin Electron） | 桌面窗就绪后隐藏 |
| Linux x64 | ✓（自动下载对应 linux Electron） | 桌面窗就绪后隐藏 |

---

## 使用

- **单击桌宠**可打开最上方待处理请求的会话，支持审批、计划审核、提问和电脑操作提醒。跳转不会批准请求。气泡收起时先展开，没有请求时随机换表情。网页和桌面悬浮窗共用「行为」中的「单击桌宠跳转待处理会话」开关。
- **桌面悬浮窗**通过 `dsh://open` 唤起 DSH Desktop。使用 DSH Web 时，已连接的网页会切换会话，没有连接时尝试打开网页。切到其他应用后，桌宠会停止尝试置前。
- **Windows 窗口恢复**仅在连接一个网页时启用。随包提供的 PowerShell 脚本通过临时标题标记识别原窗口，无需浏览器扩展。Firefox 恢复后若缺少焦点事件，桌宠会核对前台窗口和待处理状态，再决定是否跳转。
- **后台标签页**隐藏且找不到原窗口时，桌宠会尝试用标准安装的 Edge、Chrome 或 Firefox 开新窗口。此功能需要本机回环地址和相同的浏览器配置。旧页仅在确认目标会话已在前台显示后尝试关闭，Chrome 还会通过 Windows 复核。存在编辑记录、草稿、弹窗或多条浏览历史时保留旧页。系统限制脚本或浏览器拒绝关页时，请手动切换或关闭标签。
- **双击桌宠**：进入画画动画，绘制完成后在屏幕（右上角）弹出作品图，随后淡出。
- **右键桌宠**：页面内与桌面窗**同一套菜单**（同宽同序，滑块左右对齐）—— 角色大小 / 透明度 / 左右镜像 / 锁定位置 / 暂停动画 / 显示气泡 / 画画 / 重置位置 / 桌面悬浮模式。「重置位置」一次清掉页面内与桌面窗两个位置；「暂停动画」冻在**当前这一帧**（不是起始帧），需要安全上下文（`127.0.0.1` / `localhost` / https）才精确，纯 http 局域网地址退回首帧；取消暂停会让 GIF 从第 0 帧重播（浏览器重设 `src` 的固有行为，`<img>` 无法定位到指定帧）。
- **换屏幕/改窗口大小保持同一位置**：记住的是宠物贴着的那条边与边距（例如「离左 118px、离下 33px」），换屏后边距不变——宽屏上贴左下角，竖屏上还是同样留 118/33；放不下时以「能放下」为界钳住。旧版存的绝对像素或相对比例会在首次加载时自动折算成锚点，无需重拖。
- **完整设置页（设置 → 宠物管理 / 插件详情页）**：启用 / 隐藏桌宠、宠物管理、响应子 Agent、用量模式与平台令牌、气泡子项与气泡缩放细项——低频，或者关掉之后连入口一起消失（所以不进右键）。
- **两端主题同源**：菜单与气泡在页面内和桌面窗用**同一套色值**，也跟随同一个主题来源——网页端把宿主主题（`body[data-ds-dark-theme]`）上报给宿主，桌面窗据此着色；没有网页在线（或上报过期）时桌面窗回落**系统**深浅色，独立窗口跟系统仍是合理默认。条目、顺序、几何参数同样逐项一致（开关行的勾选符不改变行高），两端色值另有跨文件断言钉住。
- **气泡翻页**：状态与用量都开启时，点左侧圆点或在气泡上滚轮，在状态卡与余额页之间切换；停在当前页，不会自动回落。
- **滚轮（桌宠）**：调整角色大小。
- 页面内宠物菜单也可反向拉起桌面窗。

---

## 余额与今日已用

状态与用量都开启时，点气泡左侧圆点或在气泡上滚轮即可查看 DeepSeek 账户余额与今日消耗（气泡显示「DeepSeek 余额 ¥X」+「今日已用 ¥X · 空闲/高峰时段」，时段用颜色标识：空闲绿、高峰红）。只开用量时气泡直接显示余额页。停在当前页，不会自动回到状态。

- **余额**：优先取 DSH 登录账号（与设置页「账号与余额」同源，充值余额 + 赠金余额相加）；未登录或查询失败时回落官方接口 `api.deepseek.com/user/balance`（凭据 `DEEPSEEK_API_KEY`）。60 秒自动刷新；切到余额页时会拉一次；余额变化时有数字滚动动画；网络瞬时抖动自动沿用最近余额不报错。`/balance` 响应里的 `balanceSource` 会标明当前来源（`account` / `apikey`）。
- **今日已用 · 小鲸鱼记账（默认，免令牌）**：每次观测余额后用余额差值自动累计，持久化到 `$DSH_HOME/.dshp-usage.json`，跨天自动归零归档。无需额外令牌，但属于估算——DSH 关闭期间的消耗会漏记。
- **今日已用 · 实时·令牌（精确）**：登录 DSH 后优先直接用登录会话令牌（`deepseekAccount.getPlatformSession()`）；未登录或令牌被拒时，再用凭据中心里的平台会话令牌 `DEEPSEEK_PLATFORM_TOKEN`（可手工粘贴）。直连平台费用接口（`platform.deepseek.com/api/v0/usage/by_api_key/cost`），直接取平台按小时统计的**真实金额**——无需本地定价表，DeepSeek 调价自动跟随：
  - 气泡里同时显示当前所处时段（空闲 / 高峰）：工作日高峰为 9:00–12:00 与 14:00–18:00（北京时间），**周六周日与中国法定节假日全天空闲**（调休上班的周末同样按空闲计费，与官方口径一致）。节假日日历以内置表兜底、后台静默刷新公共日历数据（缓存到 `$DSH_HOME/.dshp-holidays-<年份>.json`），仅在首次/过期时发一次只含年份的请求
  - 令牌缺失或失效时自动回落记账模式

**切换用量模式**：插件 → 蕾米埃尔桌宠 → 行为 →「用量模式」（小鲸鱼记账 / 实时·令牌）。也可从「设置 → 宠物管理 → 行为」修改同一配置。

> `DEEPSEEK_PLATFORM_TOKEN` 获取方式：登录 platform.deepseek.com → F12 开发者工具 → Network → 打开「用量」页面 → 复制 `api/v0/usage/...` 请求的 `Authorization` 请求头值 → 在设置页保存，写入 DSH 凭据中心（`~/.dsh/.credentials.yaml`），不写进插件配置。
>
> 早期版本把令牌存在插件配置里；升级后插件启动时会自动把它迁进凭据中心并清空配置里的明文。受支持的 DSH 版本（> 0.2.0）均提供凭据中心接口，设置页不再保留写进插件配置的旧输入；接口缺失时只提示无法配置。

---

## 配置（插件 → 蕾米埃尔桌宠）

| 字段 | 默认 | 说明 |
|---|---|---|
| enabled | true | 显示桌宠（关闭立即隐藏，重新启用恢复；插件管理器的组合包启停另行管理） |

其余外观/行为项（角色大小、透明度、镜像、锁定、气泡、用量模式、桌面悬浮、暂停、隐藏……）通过「设置 → 宠物管理」和插件详情页共同提供，不再重复展示在「内置插件」清单里；其中**即时可见且高频**的那几项同时出现在右键菜单（清单见「使用」一节）——两端菜单同骨架同名，改一端必须同步另一端。

> **本地访问与公开地址**：插件注册的 HTTP 端点只接受来自**同一台机器**的请求（回环地址；或 DSH 绑定到非回环的 LAN/具体地址时，经该绑定地址发起的本机连接）；跨机客户端一律拒绝，`/check`、`/update`、`/info` 等带副作用的端点仍严格限制回环。若用 `--public-url` 配置了对外地址，「在浏览器打开 DSH」会使用该地址并附带本进程的登录 token——该链接等同于登录凭证，不要分享给他人。

## 设置页与插件详情页

在「宠物管理 → 外观」中，状态、待机和余额气泡共用宽高设置。宽度和高度可分别切换自适应或固定模式，网页和桌面同步生效。

- 自适应宽度从 150 px 起，随内容增长，默认上限为 440 px。可将上限调到 200–600 px。上下各留白 10 px，可调到 4–24 px。
- 固定宽度可选 200–600 px，固定高度可选 50–150 px。数值按缩放前计算，空间不足时气泡会收窄，内容放不下时会增高。长标题和详情仍各占一行。
- 「恢复气泡宽高默认值」会重置这两组设置，保留角色大小和气泡缩放比例。

宠物注册表独立标签页，与**外观 / 行为 / 桌面悬浮 / 关于**并列为五个标签页。DSH 新版同时提供「设置 → 宠物管理」和「插件 → 蕾米埃尔桌宠」两个入口，共用同一套组件和配置端点；从任一入口保存后，重新打开另一入口即可读取相同配置。未提供插件管理器配置 slot 的旧版 DSH 继续使用「设置 → 宠物管理」。

- 启用/禁用宠物、设为当前、改名、添加新宠物；目录缺失或缺图的宠物会在卡片上显示原因（启用开关同时禁用）。
- 行为页可设置启用、锁定、单击跳转待处理会话、暂停动画、隐藏、响应子 Agent、显示气泡和**用量模式**。
- 「更新」：显示当前版本，检查更新、一键更新、查看升级说明。
- 「反馈」：显示桌宠版本号，提交 Bug / 功能建议。

---

## 开发

```powershell
npm install
node scripts/build-client.mjs    # 构建 lib/client.js（版本号从 package.json 注入）
npm test                          # 日常检查 DSH 适配、会话状态、气泡审批和桌面通信
npm run test:all                  # 全量回归，构建一次，包含日常、单元和平台测试
npm run test:unit                 # 只跑单元测试
npm run test:platform             # 只跑平台测试
npm run check                     # 语法检查
```

### 目录结构

```
src/
├── index.js          # 宿主：配置、事件接线、config/state/balance/pets/assets/desktop 端点、自更新路由
├── balance.js        # 余额服务：余额拉取（重试/缓存/抖动容错）、今日已用双模式（记账/平台费用接口）
├── holidays.js       # 节假日日历：峰谷时段判定（周末/法定节假日全天空闲），内置表 + 远程刷新 + 磁盘缓存
├── self-update.js    # 版本检查 + 一键更新（GitHub 直连 + HTTP 代理回退；git pull / pnpm update）
├── pet-reducer.js    # 纯状态机：会话事件 → state/pulse/task（可单测）
├── protocol.js       # 类型化协议：PetState / PetMood / PetMessageKind
├── pets.js           # 宠物注册表：目录发现/合并/校验（可单测）
├── status-copy.js    # 蕾米埃尔风格状态文案（可整体替换）
├── turn-watchdog.js  # 回合挂起看门狗：兜底「强杀会话后卡在分析阶段」
├── desktop-window.js # 桌面模式：Electron 发现 + 窗口进程管理（可单测）
├── electron-fetch.mjs # 按当前平台/架构下载、解压并缓存 Electron 运行时（包外，升级不重下）
├── pet-window.cjs    # 桌面模式：Electron main（透明置顶窗口 + 屏幕右上角作品窗）
├── pet-window-paths.cjs # 桌宠窗 userData 目录决策（与宿主 Electron 隔离）
├── pet-preload.cjs   # 桌宠窗 preload：页面 ↔ 主进程桥（点击穿透、拖拽、命中矩形、菜单展开）
├── pet-view.html     # 桌面模式：宠物窗口页面（GIF + 气泡 + SSE + 画画 + 余额气泡）
├── balance-widget.js # 余额控制器（客户端）：取数/滚动动画，渲染进宠物自带气泡
└── client.core.js    # 浏览器端：宠物 UI + 设置（构建时包装）

# 两端共用的 .cjs（包是 "type":"module"，宿主经 createRequire 取导出）。
# 网页端由 scripts/build-client.mjs 拼在 client.core.js 之前，桌面端由宿主注册
# 路由提供 <script src>——同一份实现，避免两端文案/几何漂移。
├── session-order.cjs # 牌叠排序（审批 > 计划待审 > 等待回答 > 完成卡 > attention …）
├── pet-tip.cjs       # 翻页圆点悬停文案、tip 视口钳位、气泡缩放口径
├── pet-pos.cjs       # 页面内桌宠的位置锚点（最近那条边 + 像素边距，换屏幕不越界、边距不变）
├── gif-frame.cjs     # 取动图「此刻那一帧」（右键暂停用，canvas 只画首帧）
├── bubble-title.cjs  # 气泡会话卡呈现层：标题节流、宽度测量、审批/待审/完成的文案与类名
└── markdown.cjs      # release 说明的 markdown 渲染（先转义再变换，链接只放行 http(s)/mailto）

lib/client.js         # 构建产物（版本号注入，安装即用）
assets/pets/remielle/ # 蕾米埃尔素材（GIF + 作品图）
scripts/build-client.mjs
test/                 # node --test
```

> `.cjs` 后缀是为了让宿主 ESM 能 `createRequire` 拿到导出；对外 URL 仍是 `.js`
> （浏览器 script 不认 `.cjs` 扩展语义）。新增两端共用模块时记得同时补进
> `scripts/build-client.mjs` 的拼接列表**和**宿主的路由注册。用
> `test/platform/desktop-channel.integration.test.js` 按页面引用加载实际路由返回的脚本并检查导出，
> 再用 `test/desktop-window-ui.test.js` 验证共享模块在窗口中的行为。

### 发布到 npm

首次配置时，在 npm 包设置的 Trusted Publishing 中选择 GitHub Actions，填写上游仓库 `Gin-7/dsh-pet-remielle` 和工作流文件名 `release.yml`，允许 `npm publish`。工作流使用 OIDC，无需保存 npm 令牌。

1. 更新 `package.json` 版本和 `CHANGELOG.md` 的对应章节，运行 `npm run build:client` 和 `npm pack --dry-run`，将改动和 `lib/client.js` 一起合入上游 `main`。
2. 等待 CI 通过，在上游给该提交打 `v<版本号>` 标签。仅正式版标签（如 `v0.4.9`）触发发布。
3. 在 Actions 中确认「发布」成功，核对 `npm view dsh-pet-remielle@latest version` 和 GitHub Release 附件。工作流先跑全量测试，再将同一个压缩包发布到两处。若发布中断，可重跑该工作流，已有同版本的包必须通过摘要校验。

> 发布内容由 `files` 字段限定：`src/`、`lib/client.js`、`assets/`、`scripts/`、`test/`、`cordis.patch.yml`、`NOTICE`、`README.md`。`vendor/`（旧版 Electron 运行时位置）不发布；新安装把运行时缓存在插件包外，桌面模式按需下载一次后跨更新复用。

---

## 许可与素材版权

代码以 MIT 许可分发；蕾米埃尔形象与 GIF/作品素材版权归米哈游（HoYoverse）所有，
**禁止商业使用与再分发素材**。详见 `NOTICE`。
