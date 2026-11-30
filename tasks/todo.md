# 本地多画布 V1 任务清单

[实施计划](plan.md)记录任务依赖，[整体验收矩阵](../spec/capability-map.md)定义通过条件。下面的记录区分实际执行的场景和原计划列出的变体。复跑方法见[维护分支验证文档](../docs/VERIFICATION.md)。

## 交付核对

| 任务 | 已执行的核对 |
| --- | --- |
| T01、T06、T22 | 窗口测试覆盖新装和旧库升级，另测匿名稿关页后从目录恢复、刷新首笔写入失败和浏览器离开提示。不同原件、复制页和匿名页刷新，按标识读回原件及副本，逐图比对屏幕和图片内容。 |
| T02、T13、T23 | 同配置的两个窗口和两个独立浏览器上下文均建立真实房间。两位协作者与两个本地窗口同时绘制，关闭后重启协作与存储服务，用原链接在新配置中打开，核对几何尺寸及图片字节。 |
| T03–T05、T09 | 真实旧版继续编辑期间迁移会暂停，关闭旧页后读回最后一笔。复制一半时旧写入入口被拒，关页重开可续，两库原始记录保留。真实配额不足和事务中止保住旧版本，缺图及缺正文用例能定位受影响记录。 |
| T07、T08 | 改同一段文字分别让两个窗口先保存，检查原件和单份恢复副本。另测重命名、延迟切换、刷新、被拒写的恢复副本、取消含图导出并重试。拖动图形后重开比对最终尺寸。 |
| T10、T11 | 从界面删除、撤销和恢复。删除确认期间另窗改名会要求再确认，旧的待保存编辑不能复活原件，可在独立恢复稿找到。 |
| T12、T17 | 在界面生成并打开含图分享、另存并刷新、导出并导入文件。两人房间内由访客加图，房主在图片仍下载时得到重试提示，完成后另存并回到自己的副本，访客继续画，重开核对双方各自内容和图片。 |
| T14、T15 | 同一文本的竞争编辑、在线删除碰上离线修改、已删除场景遇旧端重连均检查双方和重进后的内容。保留冲突版本，顺序编辑和后续删除另有专项断言。服务端版本竞争与缺失前提分别由接口测试覆盖。 |
| T16、T21 | 拦截真实图片上传时不能显示已保存；重试后全新客户端能解码同一图片。退出确认失败时可留在原处。对本地写入故障实测了保留现场、撤销重做、重试及导出后重新导入。 |
| T18–T20、T24 | 在桌面及手机尺寸、深浅色下操作 40 张画布，检查固定工具栏、列表独立滚动、末行操作、搜索、键盘及焦点。横竖屏和键盘占用高度以浏览器模拟。 |

- [x] 多窗口、协作、分享、升级和长列表均有可复跑的浏览器用例。
- [x] 生产前端构建、类型检查、静态检查、本地补丁和上游应用测试。
- [ ] 实体手机系统输入法弹出后的操作。浏览器模拟已覆盖；系统文件选择器的取消由组件事件验证，读屏提示验证了界面语义。

## 原计划与检查点

以下保留规划时的顺序及场景设计。S 表示预计 1–2 个文件，M 表示 3–5 个。文件相对 `excalidraw-app/`，`services/` 相对仓库根目录。具体测试以本页上方记录及验证文档中的路径为准。

## 验证命令

从维护仓根目录执行。文中「存储」「界面」等指下列命令，浏览器用例在对应文件建立后执行。T01、T02 的夹具应接受测试前端地址（`CANVAS_TEST_BASE_URL`），缺少隔离地址时退出并提示，严禁自动连到用户已有实例。故障注入只存在于测试环境。

| 简称 | 命令 |
| --- | --- |
| 存储 | `npx --yes yarn@1.22.22 test:local-storage` |
| 来源 | `npx --yes yarn@1.22.22 test:local-canvas` |
| 界面 | `npx --yes yarn@1.22.22 test:app excalidraw-app/tests/LocalCanvases.test.tsx --watch=false` |
| 协作 | `npx --yes yarn@1.22.22 test:app excalidraw-app/tests/collab.test.tsx excalidraw-app/tests/firebase.test.ts --watch=false` |
| 服务 | `npx --yes yarn@1.22.22 test:local-store` |
| 双窗 | `node --test excalidraw-app/tests/browser/local-windows.node-test.mjs` |
| 双人 | `node --test excalidraw-app/tests/browser/room-editing.node-test.mjs` |
| 列表 | `node --test excalidraw-app/tests/browser/canvas-library.node-test.mjs` |
| 检查点构建 | `npx --yes yarn@1.22.22 test:typecheck` 和 `npx --yes yarn@1.22.22 build:app:docker` |
| 最终回归 | `npx --yes yarn@1.22.22 test:code`、`npx --yes yarn@1.22.22 test:local-patches`、`npx --yes yarn@1.22.22 test:app --watch=false` 和检查点构建 |

浏览器用例按 W、C、U 编号命名，阶段验证可用 Node 的 `--test-name-pattern` 选取已实现的小场景。对已知缺陷先在基线抓到失败、在对应修复后以相同断言转绿；没有复现的协作退出风险记录实际观测。终验运行全部用例，并核对实际执行数量，跳过或仅重试偶然通过不得作为该场景的通过证据。表述「重开」时，应从界面按目标打开并独立核对持久化内容。

### T01 　复现窗口串画布和延迟丢稿

建立同配置双窗和逐图逐附件的读回断言，分别记录 W1、W2 的复现。

依赖 无。预计 M。预计涉及 tests/browser/local-windows.node-test.mjs、tests/browser/fixtures.mjs（均拟新增），tests/localCanvasStorage.test.ts。

- A、B 分别打开第 40、39 张，能区分错误绑定与按标识读取的真实内容。
- 控制 A 待保存、B 先提交并交换顺序；断言原矩形、A 菱形、B 椭圆及图片的去向。
- 运行双窗；基线记录失败点和两窗口的标识，关闭重开再核对。

### T02 　建立双人房间与重进对照

分别观察广播和持久化，在测试容器内建立 C1、C4、C5 的对照。

依赖 无。预计 S。预计涉及 tests/browser/room-editing.node-test.mjs、tests/browser/room-fixtures.mjs（均拟新增）。

- 两位参与者各有本地原件；能分别控制断网、图片传输和退出顺序。
- 保留测试卷重启服务，全新上下文凭原链接加入，可验证两端退出后的真实图文。
- 运行双人、服务；测同配置双窗进房及两个独立上下文，基线实测记录已通过与待修部分。

### T03 　证明迁移时旧客户端能停止写入

用隔离环境加载真实旧版和新版候选，检验切换前提，先找能绕过切换的旧入口。

依赖 T01。预计 S。预计涉及 tests/browser/local-windows.node-test.mjs、tests/browser/fixtures.mjs。

- 覆盖旧命名／匿名画布、后台窗口恢复、复制中途旧页重开；分别观察两个旧数据库与匿名存储。
- 能给出可重复的安全切换条件；仍有旧写者时保持旧源可读、暂停切换并可重试。记录哪种条件做不到。
- 运行双窗；旧页在复制前后分别加图并刷新，核对旧源、新目标各自的版本和字节。

### 检查点 1

- 保存基线证据并构建基线版本。W1、W2 有可对照的失败现场；C1 记录在线互见与重开两种观测。T03 若无法证实阻止旧写入，阻止新库接管，仍可推进独立模块。

### T04 　在一次事务中提交含图画布

以一次完整的创建、保存、读取检验新库，先在隔离库验证写入边界。

依赖 T01。预计 M。预计涉及 data/localCanvasStorage.ts、data/localCanvasDatabase.ts（拟新增）、tests/localCanvasStorage.test.ts、tests/browser/local-windows.node-test.mjs。

- 同一版本的两个不同更新仅一个改原件；数据相同的重试不递增版本，缺失、已删除及冲突结果可区分。
- 正文、目录、图片、版本同时提交；缺图、写满或中途失败保留旧版本，只有事务完成后通知。
- 运行存储、双窗；两个真实数据库连接竞争，逐处注入失败并查目录、原件及共享附件。

### T05 　迁入旧画布并在中断后续跑

按旧标识迁移目录、正文、匿名旧稿及可用图片，持久保存逐张核对进度。

依赖 T03、T04。预计 M。预计涉及 data/localCanvasMigration.ts（拟新增）、data/localCanvasStorage.ts、data/LocalData.ts、tests/localCanvasStorage.test.ts、tests/browser/local-windows.node-test.mjs。

- 重复运行保留名称、时间、顺序、删除信息、状态及图片字节，已迁过的匿名稿只出现一次。
- 半途关闭可续；缺正文、损图或只有单边记录时保留可读部分，交代受影响项与导出，整体验证前保留旧源。
- 运行存储、双窗；完整／缺损／中断／双窗口升级四种样本逐张对账。

### T06 　同一窗口刷新后回到自己的稿

保存每个窗口的来源和返回位置，独立跟踪匿名稿与命名画布。

依赖 T04。预计 M。预计涉及 App.tsx、data/localCanvasStorage.ts、data/localStorage.ts、tests/local-canvas-active-source.node-test.mjs、tests/browser/local-windows.node-test.mjs。

- 刷新保持本窗口绑定；复制页后各自改选，首次打开的第三窗只取初始值。
- 两个匿名窗口各有草稿归属；显式外部链接优先，取消后回到正确原稿。
- 运行来源、双窗 W1；交换焦点和窗口启动顺序，按标识重开。

### 检查点 2

- 运行存储、来源和检查点构建。实际比较一次完整提交、一次事务回滚及一次迁移中断；在独立新库和两窗口核对身份及数据。

### T07 　竞争保存时留下两份完整作品

为当前编辑持久保留带所有者、基础版本的草稿；远端变更到达时先保住待保存内容。

依赖 T04、T06。预计 M。预计涉及 App.tsx、data/localCanvasStorage.ts、data/localCanvasDrafts.ts（拟新增）、tests/localCanvasStorage.test.ts、tests/browser/local-windows.node-test.mjs。

- 先提交者留在原件，另一方的含图恢复副本可打开并继续编辑；重试和通知重复不生成多份。
- 提交中再编辑、普通刷新、有／无跨窗通知都不丢稿；副本写失败时保留屏幕、撤销和未保存状态。
- 运行存储、双窗 W2；保留旧测试对原件的保护，同时断言菱形及图片从副本重开可见。

### T08 　切换前保住原稿并识别主动清空

手动保存、自动保存、切换和新建走同一确认路径，控制异步返回的归属。

依赖 T07。预计 M。预计涉及 App.tsx、components/LocalCanvases.tsx、data/localCanvasStorage.ts、tests/LocalCanvases.test.tsx、tests/browser/local-windows.node-test.mjs。

- 只接受就绪画布的主动清空；旧读取、载入空场景或单纯回到前台不清空原件。
- 慢写间再次绘制或连点切换时不串稿；失败或取消导出不清队列、不改撤销，重试或导出含图文件可读。
- 运行界面、来源、双窗 W3/W4；注入慢读慢写、空间不足及导出取消，直接打开导出文件核图。

### T09 　从日常入口完成旧库切换

连接启动、保存与旧单画布升级入口；在满足迁移前提后一次性接管读写。

依赖 T05、T08。预计 M。预计涉及 App.tsx、data/localCanvasStorage.ts、data/localCanvasMigration.ts、data/LocalData.ts、tests/browser/local-windows.node-test.mjs。

- 新安装直接创建同格式画布；升级用户关闭旧客户端后能续跑、打开每张旧图并继续编辑。
- 阻塞时可读、可导出、可重试；成功后新编辑只写新库，手动和自动保存的旧入口均已对照核查。
- 运行存储、来源、双窗；检查升级后新改动、重开内容和旧源原始字节。

### 检查点 3

- 运行存储、来源、界面和检查点构建。从旧库升级后两窗口完成 W1、W2 和 W4 本地分支，原件及副本可重开；写失败时验证含图导出。

### T10 　删除前确认正确原件并可撤销

删除绑定目标标识及版本，仅在事务完成后移出列表。

依赖 T09。预计 M。预计涉及 data/localCanvasStorage.ts、components/LocalCanvases.tsx、tests/localCanvasStorage.test.ts、tests/LocalCanvases.test.tsx。

- 显示全名和最近修改时间，取消为默认；同名项或确认期间版本改变不能误删。
- 撤销恢复同一标识和附件；失败不移除，删非当前项保留视图，删最后一项进入新空白稿。
- 运行存储、界面；操作两个同名画布、清空列表后继续画，再撤销核对目标。

### T11 　恢复已删除项并保住其他窗口草稿

提供「最近删除」，处理另一窗口正在编辑、重命名或重复恢复同一项。

依赖 T10、T07。预计 M。预计涉及 App.tsx、components/LocalCanvases.tsx、data/localCanvasStorage.ts、tests/LocalCanvases.test.tsx、tests/browser/local-windows.node-test.mjs。

- 已删除项重载后可见、无自动过期。并发恢复仅得一个原件；连续删两张再恢复第一张不抢当前选择。
- 删除撞上延迟写或写副本失败时原件不复活；本端草稿可另存或导出，恢复后原件和草稿的图片均能打开。
- 运行界面、双窗 W2/W3/W4；交换删除与保存顺序，重开核对原标识和副本。

### T12 　从本地打开分享快照再安全返回

从生成、确认、取消、失败到后退，保证分享快照的写入与本地原件隔离。

依赖 T09。预计 M。预计涉及 App.tsx、data/localCanvasStorage.ts、tests/local-canvas-active-source.node-test.mjs、tests/browser/local-windows.node-test.mjs。

- 原件含矩形、链接含椭圆；打开、刷新或取消分享时，另一窗口刷新仍打开矩形原件。
- 打开链接前本地未保存时先保稿，外部加载失败或迟到不写回本地；生成分享和取消均保留原绑定。
- 运行来源、双窗 W1/W4 及 C4 的分享部分；实际从链接进入并回读原件和快照。

### 检查点 4

- 运行界面、双窗和检查点构建。实际走通 W3 的删除与迟到保存、W4 的分享切换；重新打开恢复原件和草稿。

### T13 　房主和加入者进退只影响该房间

对创建、加入、取消、退出和重进建立会话归属，区分新房间与现有房间读取中。

依赖 T02、T09。预计 M。预计涉及 App.tsx、collab/Collab.tsx、collab/Portal.tsx、tests/collab.test.tsx、tests/browser/room-editing.node-test.mjs。

- 本地创建只初始复制一次，已有房间慢读、读失败或暂时为空不能拿本地场景初始化；主动清空已见元素仍可生效。
- 发起者和加入者轮流先离开；快速切换两个房间时晚到场景或上传不能写入另一房间或本地原件。
- 运行协作、双人 C3/C4；对照双方私有画布，并在离开后一端继续编辑。

### T14 　协作修改同一元素仍能找回各自版本

在上游协调应用结果前保全竞争编辑，给本人提供找回本端版本的路径。

依赖 T13、T07。预计 M。预计涉及 collab/Collab.tsx、data/localCanvasDrafts.ts、tests/collab.test.tsx、tests/browser/room-editing.node-test.mjs。

- 同时改同一文本、删除撞上离线修改均收敛；未胜出的本端版本含图片可导出，只归本浏览器及该房间。
- 分别验证同时改、前次已确认后另一端携旧版重连、双方按顺序编辑；正常后续删除不复活，重复消息不生成重复稿。
- 运行协作、双人 C2/C3；交换赢家，逐端打开恢复记录并比对，检查本地目录及房间无意外副本。

### T15 　服务端版本变化后仍保留并发修改

复用现有房间条件请求与元素协调，模拟慢响应、旧快照、重试和竞争创建。

依赖 T02、T13。预计 M。预计涉及 data/firebase.ts、tests/firebase.test.ts、services/local-store/server.node-test.mjs、tests/browser/room-editing.node-test.mjs。

- 不同元素在双端、服务端重开后都存在；迟到的旧版本不能撤销删除、清空或恢复已删除图形。
- 对 409、412 按真实版本读取并协调；缺失条件的 428 有可见失败结果，重复提交保持幂等。
- 运行服务、协作、双人 C1/C2/C3；记录网络完成顺序，重进检查图形内容和删除状态。

### 检查点 5

- 运行服务、协作、双人阶段用例和检查点构建。C2、C3 含交换先后手、迟到空场景和顺序编辑对照；双端结果与服务端重开一致。

### T16 　确认房间图片已保存并恢复离线编辑

分别追踪实时可见、场景提交、引用图片上传；离开前保全未确认稿。

依赖 T14、T15。预计 M。预计涉及 collab/Collab.tsx、collab/Portal.tsx、data/firebase.ts、tests/collab.test.tsx、tests/browser/room-editing.node-test.mjs。

- 场景成功但图片失败时有准确状态，可重试；全新客户端解码图像且字节与原图相符后才通过。
- 离线新增与另一端在线新增均保留；确认前退出可取消或保稿导出，连本地写入也失败时保留屏幕和撤销。
- 运行协作、双人 C1/C5；实测断开、重连及交换退出顺序，保留卷重启后验证。

### T17 　把分享或房间内容显式另存为本地画布

新增本地标识、确认写入、切换来源和清除外部路由按顺序完成。

依赖 T12、T13、T16。预计 M。预计涉及 App.tsx、components/LocalCanvases.tsx、collab/Collab.tsx、tests/LocalCanvases.test.tsx、tests/browser/room-editing.node-test.mjs。

- 分享和房间都能用同一入口另存图文；成功后刷新仍是该副本，另一个窗口、原件和房间保持各自内容。
- 引用图片未齐、事务失败或取消时保留外部现场，可重试；重复点击只创建一个副本。
- 运行界面、双人 C4；用快照和房间各做一次，比较地址栏、画布标识及图片字节。

### T18 　桌面与手机都能滚到第 40 张

由 agy 主做固定工具栏和剩余可视高度内的独立滚动，保留桌面停靠偏好。

依赖 T01。预计 M。预计涉及 components/AppSidebar.scss、components/AppSidebar.tsx、components/LocalCanvases.tsx、tests/browser/canvas-library.node-test.mjs（拟新增）。

- 滚轮、触控板、可拖滚动条及触屏均可达末行并操作，工具栏可见；滚到边界不会平移或缩放背景。
- 手机滑动不误开、不误删。桌面／手机、浅／深色各测单张与 40 张，当前项在末行也能定位。
- 运行列表 U1；记录末行控件边界、列表滚动位置与画布缩放和平移。

### 检查点 6

- 运行协作、界面、列表阶段用例和检查点构建。C4、C5 验证房间重进和另存身份；U1 要亲手或以真实浏览器手势把末行滚入视口。

### T19 　按标题找到画布并稳定定位

由 agy 处理搜索、空状态、长名和当前项显示；存储侧负责并发默认命名。

依赖 T09、T18。预计 M。预计涉及 components/LocalCanvases.tsx、data/localCanvasStorage.ts、tests/LocalCanvases.test.tsx、tests/localCanvasStorage.test.ts、tests/browser/canvas-library.node-test.mjs。

- 搜索忽略首尾空格与英文大小写，清除后恢复列表；长名可读全、同名按标识打开，空库与无匹配可辨。
- 两窗同时新建时默认名不同。创建时间倒序，同时间按标识；编辑不跳行，重新打开侧栏可定位当前项。
- 运行界面、存储、列表 U1；当前项在末行时搜索、重命名、清除搜索，记录位置和焦点。

### T20 　用键盘和手机完成行操作

由 agy 主做当前项语义、键盘焦点、手机更多菜单和对话框返回路径。

依赖 T11、T18、T19。预计 M。预计涉及 components/LocalCanvases.tsx、components/AppSidebar.tsx、components/AppSidebar.scss、tests/LocalCanvases.test.tsx、tests/browser/canvas-library.node-test.mjs。

- 入口有可访问名称，方向键移动焦点，Enter 打开，选中状态独立于焦点和颜色。手机主要目标至少 44×44 CSS 像素，选择后返回编辑。
- 菜单可达末项，重命名只有确认或 Enter 提交。弹窗焦点循环，取消、Esc、遮罩和删除后均回到有效位置，输入不会触发画布快捷键。
- 运行界面、列表 U1；测试长名、连续删除、取消、横竖屏和软键盘出现后的确认按钮。

### T21 　在界面准确告知保存和恢复结果

由 agy 主做反馈。接入原件、副本、恢复、房间场景和图片提交的实际结果。

依赖 T07、T11、T16、T17、T20。预计 M。预计涉及 components/LocalCanvases.tsx、App.tsx、collab/Collab.tsx、tests/LocalCanvases.test.tsx、tests/collab.test.tsx。

- 自动保存安静，手动保存或恢复完成后才报成功；冲突可打开对应原件／副本，失败可重试或含图导出。
- 房间待同步、同伴可见、已持久化可区分，关键提示读屏可获知；错误反馈和操作不抢走当前编辑焦点。
- 运行界面、协作；注入满盘、断网及上传失败，用键盘走通恢复出口，打开导出文件核对。

### 检查点 7

- 运行界面、存储、协作及检查点构建。在 40 项的末行从打开操作菜单走到失败、恢复和读屏反馈；核对 agy 交付的实际行为。

### T22 　终验同一浏览器的多个窗口

按能力图逐项跑 W1–W4，用原件标识和副本逐图确认两套作品。

依赖 T09、T11、T12、T17、T21。预计 S。预计涉及 tests/browser/local-windows.node-test.mjs、tests/browser/fixtures.mjs。

- 新装、真实旧库升级各走一次；复制页、不同原件、同名项、相同文字竞争、重复或缺失通知都交换先后顺序。
- 主动清空、删除、失败保存、刷新、导出取消及分享交接均有读回证据；拒写且强制关闭单列可恢复边界。
- 运行双窗全量、存储、来源；分别记录屏幕场景、持久化原件、可恢复稿和图片摘要。

### T23 　终验真实双人协作及同配置双窗协作

按能力图跑 C1–C5，全程保留两位参与者各自的本地原件作为对照。

依赖 T14、T15、T16、T17、T21。预计 S。预计涉及 tests/browser/room-editing.node-test.mjs、tests/browser/room-fixtures.mjs。

- 两个独立上下文交换提交、退出和重连顺序；同配置双窗重复 C1、C3、C4，含双方同时编辑同房间和本地稿。
- 新装、升级两轮都从确认保存走到双方关闭、测试服务重启、全新上下文重进。元素、删除状态和图片字节一致，私有画布无串写，恢复稿可找回。
- 运行双人全量、服务、协作；屏幕互见、服务端确认、重进、图片解码各自留证，屏蔽链接密钥。

### T24 　终验列表体验及维护分支回归

按 U1 跑完整列表，在同一候选版本核对本地补丁、上游基础功能与项目构建。

依赖 T19、T20、T21、T22、T23。预计 S。预计涉及 tests/browser/canvas-library.node-test.mjs；交付结果勾选本清单。

- 桌面手机各两种主题，40 张逐项走通打开、查找、重命名、删除和撤销。实际手机软键盘无法核实时记录未验，保留该项。
- 新装和升级后，从普通入口绘图、撤销、导出再导入、分享含图快照、创建及加入房间；全量回归、构建和隔离服务健康检查均通过。
- 运行列表全量、最终回归；对照 W/C/U 全表并核查与基线差异，收尾仅清理本次资源。

### 检查点 8

- 运行最终回归。核查新装及升级两轮的 W1–W4、C1–C5、U1 实际结果，核对三个测试服务健康与相关日志，失败、跳过和真机未验单列。仅将通过的项目勾选；交付位置为本地维护分支。
