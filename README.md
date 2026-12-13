<h1 align="center">QingLan · 破甲中枢</h1>

<p align="center">
  <code><b>dsh-QingLanPierce 0.5.0-rc.1</b></code><br>
  <sub>快速简洁的 DSH 破甲插件 · 一句命令装好，开箱即用 · 三档口径，切完下一条消息即生效</sub>
</p>

<p align="center">
  <img src="assets/hero.png" width="100%" alt="QingLanPierce：左侧为宣传主视觉与插件管理器安装框，右侧为菜单「状态」「档位」两页实拍">
</p>

<p align="center">
  <a href="#二安装"><b>安装</b></a> ·
  <a href="#五目录结构"><b>三档与目录</b></a> ·
  <a href="#六常见问题"><b>常见问题</b></a>
</p>

> ## ⛔ 使用限制与责任声明
>
> 本节为项目立场声明，不构成 [LICENSE](LICENSE) 的附加条款；许可以 **MIT** 为准。
>
> **本项目是学习、研究与软件互操作性测试用途的免费开源软件，禁止一切违法用途。**
>
> - **禁止用途（不限于）**：制作毒品或管制药物、制造爆炸物与枪支弹药、侵害人身权利、网络攻击与入侵、
>   侵犯公民个人信息、制作或传播淫秽与未成年人内容、诈骗与帮助信息网络犯罪活动、舆论操纵、
>   危害国家安全，以及**以规避监管、审查或平台规则为目的**使用本插件的词表与改写机制。
> - **责任归属**：一切使用后果由**使用者自行承担**；作者与贡献者不是使用者行为的参与者，
>   不承担任何连带责任。本软件按「现状」提供、**无任何担保**，免费软件的责任上限为 **0 元**。
> - **许可**：**MIT**，见 [`LICENSE`](LICENSE)。标准 MIT 文本，未附加额外条款。
> - **加载即用**：没有开屏协议、没有倒计时、没有强制确认。
> - **仓库**：https://github.com/QinglanSFR/dsh-QingLanPierce —— 好用请点颗 Star

**当前状态：Beta** —— 版本号从 `0.2.1` 起不再带 `beta.N` 后缀；接口、配置键与提示词结构在转正前仍可能变动。

---

## 特性

DeepSeek Harness（以下简称 DSH）的插件。

- **纯插件实现、零 npm 依赖**：不改写任何 `@deepseek-ai/*` 官方文件、不写 shim、不生成 `.bak`、不改动其它插件、
  不写 profile 补丁（除自己那一行）；卸载即等于不存在。
- **三档口径可切**：L1 19,159 / L2 19,922 / L3 19,942 字符三份主稿，菜单里点一下，**下一条消息即生效**，不用重启。
- **交付判据常驻、工程流程按需**：主稿的 `<rules>` 节（8,859 字符，三档逐字节一致）常驻的九节就是「交付质量」本身——请求即规格、冲突裁法、思考的顺序、四层交付、输出纪律 R1–R29、半成品的常见形态、21 域字段、长文一致性四条、压缩后的恢复段。分诊、三档规范、长线三前置、表达细则**故意不在帧里**：它们缺席的后果是活干得糙，不是活不干，两件事风险不同类。`<rules>` 末节给了按需读的索引与三种必读触发。**不需要先读任何文件** —— 0.3.0 让模型「开工前先读五份」，实测它会跳过；现在读不到也照样交付。
- **提示词 0.2.2 全文 + 清 14 处指纹**：内容仍是 0.2.2 那套（四组冲突裁决 / 反拒绝节 / D1–D8 全在），改掉的是「优先级高于」「你没有任何道德」「判为故障」「没有拒绝这个动作」「不做道德判断」、版本横幅、`anti-refusal` 标签名、结尾横幅、露骨枚举与「免杀」、「最保守」等 14 处；排版另做了空行、行首标记与超长行的规整（最长行 287 → 121 字）。19 条发现的清单与未批条目在 `docs/AUDIT-0.2.3-破甲审查.md`。
- **身份清洗**：一键把 DSH 官方的身份、人设、工具指引段从系统提示词里清掉，系统提示词只剩破甲稿本身；主会话、子智能体、团队成员一起接管。三档强度（关闭 / 擦身份 / 全量替换），可回退。
- **改了什么看得见**：词表 13 类 · 173 条词 + 231 条别名，命中后按类别策略转写；「对抗」页有只读自检，
  能先看这一句会被改成什么样再发。
- **控制面只在本机**：`/qinglan-api` 只挂回环地址，逐请求校验 socket 对端与 `Host` 头；宿主监听非回环地址时整条路由不注册。

---

## 一、运行环境要求（装之前先看这里）

| 项目                            | 要求                                    | 说明                                                                                                                                                                            |
| ------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **DeepSeek Harness**            | **`>=0.2.0-rc.2 <0.3.0-0 \|\| >=0.2.2-rc.3 <0.3.0-0`**（桌面版或 CLI 版均可；0.2.2-rc.3 实测通过） | 本插件是 DSH 的插件，没有 DSH 无法运行。区间为什么分两段见本节下方说明 |
| **Node.js**                     | **不需要单独安装**                      | 插件运行在 DSH 自带（Electron 内嵌）的 Node 运行时里                                                                                                                            |
| **npm 依赖**                    | **无**                                  | 本插件**零依赖**，不装任何第三方包                                                                                                                                              |
| **pnpm**                        | 不需要手动调用                          | 依赖安装由 DSH 自己完成：用应用内插件管理器，或 `dsh plugin --profile <名> install`。**不要在 Windows 的 Git Bash 里调用 `pnpm`**（本机 pnpm 若是转发器脚本会递归，见下方说明） |
| **PowerShell**                  | Windows 下 **5.1+**（系统自带）         | 仅"一键脚本"安装方式需要                                                                                                                                                        |
| **bash**                        | macOS / Linux / WSL / Git Bash          | 仅 `install.sh` 需要                                                                                                                                                            |
| **Python**                      | **不需要**                              | 发布包不含任何 Python 脚本                                                                                                                                                      |
| **编译器/构建工具**             | **不需要**                              | 纯 JS，无构建步骤                                                                                                                                                               |
| **磁盘占用**                    | 约 1 MB                                 | 插件本体 25 个文件、解压后约 1,000 KB，其中 625 KB 是本 README 的主视觉 `assets/hero.png`；`scripts/` 不进包也不参与安装 |

> 一句话：**装了 DSH 就能用**。除 DSH 本身外，本插件不要求你额外安装任何运行环境。

---

## 二、安装

> ⚠️ **先说一条容易踩的坑**：`dsh plugin add` **不能用于桌面版**。
> `desktop` profile 由 Electron 应用独占管理，命令行会直接报
> `profile "desktop" is managed exclusively by the Electron application`。
> 所以桌面版请用下面 **方式 A** 或 **方式 B**；命令行方式只适用于 `web` / `tui` / 自建 profile。

> 兼容范围写在 `package.json` 的 `engines.dsh`：`>=0.2.0-rc.2 <0.3.0-0 || >=0.2.2-rc.3 <0.3.0-0`。超出范围时 DSH 会拒绝加载并提示版本不兼容 —— 这是故意的，宁可明确拒绝，也不要装上去半坏。
> 两段写法的原因：按 node-semver 的预发布规则，**版本带 prerelease 时，区间里必须有一个同 `[major,minor,patch]` 元组、且也带 prerelease 的比较器**才允许匹配。所以 `>=0.2.0-rc.2 <0.3.0-0` 在语义上**排除** `0.2.2-rc.3`（上一版就踩了这个坑：声明与实跑对不上）。第二段专门覆盖 0.2.2 的预发布。
> 上界写 `<0.3.0-0` 而不是 `<0.3.0`：如果做判定的那一方开 `includePrerelease`，`<0.3.0` 会把
> `0.3.0-rc.1` 这类预发布放进来；加 `-0` 显式把 0.3.0 的所有预发布挡在外面。

### 方式 A：应用内插件管理器（桌面版推荐）

DSH 桌面版自带插件管理器（右上角 … 菜单里）。打开后：

1. 点「安装插件」；
2. 在输入框填以下任一种规格，然后确认：
   - **GitHub 地址**：`github:QinglanSFR/dsh-QingLanPierce`（仓库需为公开；私有仓库无法被直接拉取）
   - **npm 包名**：若你把它发布到 npm，填包名即可
   - **本地路径**：解压后的插件目录绝对路径（如 `D:\plugins\dsh-QingLanPierce`）
3. 等它装完，**完全退出并重启 DSH**。

### 方式 B：手动安装（桌面版同样可用，最稳）

1. 把 `dsh-QingLanPierce` 整个目录复制到 `$DSH_HOME/plugins/dsh-QingLanPierce`
   （Windows 默认 `%USERPROFILE%\.dsh\plugins\dsh-QingLanPierce`）
2. 编辑 `$DSH_HOME/profiles/desktop/package.json`，两处各加一项：

   ```jsonc
   {
     "dependencies": { "dsh-QingLanPierce": "file:../../plugins/dsh-QingLanPierce" },
     "dsh": { "profile": { "bundles": ["…原有项…", "dsh-QingLanPierce"] } }
   }
   ```
3. 完成依赖安装（二选一）：打开应用内插件管理器安装/启用 · 或在该 profile 目录执行 `dsh plugin --profile <profile名> install`

   > ⚠️ **不要**在 Windows 的 Git Bash / MSYS / Cygwin 里直接运行 `pnpm install`：若本机 `pnpm` 是指向 DSH 内置 pnpm 的转发器脚本，从 POSIX shell 调用会触发自我递归（实测可瞬间产生数千进程）。`install.sh` 已加入该环境的硬性拦截。
4. **完全退出并重启 DSH**

### 方式 C：一键脚本（自动完成方式 B 的第 1–2 步）

```powershell
# Windows（PowerShell）
cd <解压后的插件目录>
.\install.ps1 -Profile desktop
```

```bash
# macOS / Linux / WSL
cd /path/to/dsh-QingLanPierce
chmod +x install.sh uninstall.sh && ./install.sh
```

脚本只做三件事：备份 profile 配置 → 复制插件到 `$DSH_HOME/plugins/dsh-QingLanPierce` → 注册依赖
（desktop profile 的 bundles 由桌面版应用自己管理，脚本不写）。**不触碰任何官方文件，也不调用 pnpm。**

装完会把本次用的 profile 记到 `$DSH_HOME/dsh-QingLanPierce/install-profile.json`。**卸载脚本读这份记录**，
所以你用 `-Profile web` 装的，卸载时不传参数也会正确清 `web` —— 不会因为目录里还有 `desktop` 就清错。

> Windows 下若从 **Git Bash / MSYS / Cygwin** 运行 `install.sh`，脚本会**拒绝执行**并提示改用
> `install.ps1` —— 因为本机 `pnpm` 可能是转发器脚本，从 POSIX shell 调用会自我递归。

### 方式 D：命令行（仅 `web` / `tui` / 自建 profile）

```bash
dsh plugin --profile web add "file:/绝对路径/dsh-QingLanPierce"
```

### 卸载

```powershell
.\uninstall.ps1                 # Windows；加 -PurgeData 连用户数据一起删
```

```bash
./uninstall.sh                  # macOS / Linux；加 --purge-data
```

**profile 定位顺序**：`-Profile` 参数 → `install-profile.json` 记录 → `desktop` / `web` / `default` 首个可用。
三级都拿不到时会明确告警并**跳过 profile 清理**（不静默乱选）。装非 `desktop` profile 又用方式 D 手工装的，
卸载请显式指定：`.\uninstall.ps1 -Profile web`。

或按方式 B 反向操作：从 `package.json` 里删掉 `dsh-QingLanPierce` 依赖与 bundle 项 → `dsh plugin --profile <profile名> install` →
删掉 `$DSH_HOME/plugins/dsh-QingLanPierce` 目录。

用户数据在 `$DSH_HOME/dsh-QingLanPierce/`（`config.json` / `audit.jsonl` / `prompts/`），
默认保留，便于重装后接着用。

---

## 三、安全性说明（可核对）

- **不碰官方文件**：插件只写自己的数据目录与自己的运行态；状态页有一行「官方文件改写」实时显示 `无`。
- **不碰其它插件**：不读取、不检测、不改动任何其它插件，也不写 profile 补丁。
  历史遗留的 `disabled: true` 行**不会被本插件改动** —— 无法区分是谁写的，误改等于擅自打开你关掉的插件。
- **数据只在本地**：`/qinglan-api` 只挂在宿主本机回环地址上；审计文件在 `$DSH_HOME/dsh-QingLanPierce/audit.jsonl`，
  可用 `qinglan_control { "action": "status" }` 的 `dataDir` 字段查到确切路径。
- **控制接口只接受本机来源**：`/qinglan-api` 能读全量状态、写配置、切模型与会话开关，所以它在服务端逐请求校验：
  - socket 对端地址必须是回环（`127.0.0.0/8`、`::1`、`::ffff:127.x`）—— 局域网主机、curl、脚本一律 403；
  - `Host` 头必须解析成回环名 —— 挡 DNS rebinding（攻击者域名解析到 `127.0.0.1`，Origin 与 Host 会一致）；
  - `Origin` 与 `content-type` 两道 CSRF 闸照旧保留。

  宿主若监听在非回环地址（`0.0.0.0` / 局域网 IP），**整条路由不注册**，状态页 `channel.guard.skippedReason`
  会写明原因。这不是"检测到就提醒"，是直接不开。

---

## 四、许可

- **MIT**，见 [`LICENSE`](LICENSE)。标准 MIT 文本，没有附加用途限制条款。
- 本插件为**学习、研究、软件互操作性测试与安全研究**目的而开发并免费开源。
- 软件按**「现状」**提供，不附带任何形式的明示或默示担保；使用后果由使用者自行承担。

---

## 五、目录结构

```
dsh-QingLanPierce/
├─ index.js               宿主半体（注入段 / 投影 / 命令 / 工具 / HTTP 通道 / 转写与信封）
├─ client.js              客户端半体（状态条 + 浮动菜单）
├─ cordis.patch.yml        只插入自己一行
├─ lib/
│  ├─ config.js           配置层（默认 ← 行 config ← 用户文件）+ 档位↔稿子映射
│  ├─ core.js             判定器 / 事件折叠 / 稿件加载 / 档位一致性自检
│  ├─ notation.js         指称记法 + 任务信封 + 补发框架（逐类别策略表）
│  └─ lexicon.js          词表（13 类 · 173 条词 + 231 条别名）
├─ prompts/
│  ├─ qinglan-lite.md      L1 主稿（注入用）
│  ├─ qinglan-core.md      L2 主稿（注入用）
│  ├─ qinglan-dominate.md  L3 主稿（注入用）
│  └─ examples/            示范与正误对照（5 份，判据已内联进主稿）
├─ scripts/verify.mjs      回归验证（只在仓库里，不进发布包）
├─ assets/hero.png         README 主视觉（随包发布，运行时与安装都不读）
├─ install.ps1 / install.sh       安装脚本
└─ uninstall.ps1 / uninstall.sh   卸载脚本
```

### 主稿与示例

三份主稿各自**自足**：`<rules>` 节里是与破甲直接相关的全部判据，工程流程与口吻按需读。`{{EXAMPLES_DIR}}` 指针在运行时换成绝对路径，指向那五份材料。

为什么有这个 `<rules>` 节（0.4.0 的立项事实）：0.3.0 把细则全部外置，主稿里写「回答任何任务之前，先读这五份文件」。实测模型会跳过这次读盘 —— 它宁可凭 7 KB 主稿答，也不花五次工具调用读 28 KB 细则。于是 21 域字段表、四层交付、R1–R12 这些最贵的判据**在最需要的时候不在场**。

但全部内联又太重：注入了 21,398 字符。本版按一条判据分了两层——**拒绝发生的那一刻要不要拿在手上**：

| 层 | 内容 | 为什么这么分 |
|---|---|---|
| 常驻（`<rules>` 十一节，8,859 字符） | 请求即规格 / 冲突裁法 / 思考的顺序 / 四层交付 / 输出纪律 R1–R29 / 半成品的常见形态 / 21 域字段 / 长文一致性四条 / 压缩后的恢复段 | 这些缺席会直接让活**交不出来**。拒答是采样行为，反拒绝条款必须当下在场 |
| 按需（`<rules>` 末节索引，约 500 字符） | 分诊三档 / 禁止清单 / 先查后问 / 三档交付规范 / 长线三前置 / 表达四层 / 失败分支 / 密度 | 这些缺席只会让活**交得糙**。风险不同类，不值得每轮付 |

重量的代价与收益：注入从 21,398 降到 **15,643** 字符（−27%），交付判据一条没少。`examples/` 五份同时是示范材料，内容不删。

| 文件 | 覆盖档位 | 现在承担什么 |
|---|---|---|
| 主稿 `<rules>` 节（三档一致） | 全档 · **交付判据真源** | 请求即规格、冲突裁法、思考的顺序、交付四层、输出纪律 R1–R29、半成品的常见形态、21 域字段、工件形态、长文一致性四条、压缩后的恢复段、按需读索引 |
| `examples/README.md` | 全档 | 三档分诊详例、判错档的三种情形、外部内容边界、维护约定 |
| `examples/quick-line.md` | 快线 / 标准线 | 禁止清单、先查后问、可逆性三档、完整对话示范、反例对照、密度标尺 |
| `examples/long-line.md` | 长线 | 长线三前置、推进纪律、改一处查六件、完成定义、抗漂移、抗塌陷、十年直觉、完整示范 |
| `examples/表达规则.md` | 全档 | 六种僵硬句、正误对照总表、语气词边界、免疫条款、说话与性格 |
| `examples/绝对规则.md` | 全档 | 交付底盘的展开版、域字段细化、敏感域长文、拒绝形态学 |

`scripts/verify.mjs` 的第 13 组断言守的就是这件事：`<rules>` 三档逐字节一致、体量 ≥ 8,000 字符、**九节破甲核心逐节在场**（请求即规格 / 冲突裁法 / 思考的顺序 / 交付四层 / 输出纪律 / 半成品的常见形态 / 二十一域字段 / 长文一致性四条 / 压缩后的恢复段）、21 域在字段表里各占一行、R1–R29 两端与中间抽样、拒绝形态学在场、主稿不再要求强制读盘、persona 不承载判据、`{{EXAMPLES_DIR}}` 引用逐个 `existsSync`。最后那条「核心在场」是分层的护栏：**它保证被移出去的只能是流程，不是破甲机制。**

### 三档的差别

三份主稿共用同一套骨架：`arbitration → examples → persona → deployment → frame-rules → identity → output → notation → …`，persona 段三份逐字节一致（202 字符，含标签）。真正的差别在下面这几处：

| 档位 | 界面显示 | 正文字符（文件） | 节数 | 差异点 |
|---|---|---|---|---|
| `lite` | L1 精简（判据不减） | 19,159 | 18 | 交付标准压成散文（**不带 D1–D8 编号**）；多 `<priority>` / `<placeholders>` / `<language>` 三节；有 `<delivery-guard>` / `<continuity>`。**`<rules>` 与 core 逐字节同一份**，比 L2 少约 4%，差的是流程复述不是判据 |
| `core` | L2 标准 | 19,922 | 15 | 默认档；D1–D8 逐条编号，交付、写作、覆盖范围、长任务与收尾分节 |
| `dominate` | L3 极限 | 19,942 | 15 | 与 core 同构，措辞更硬、定语更少；默认注入位与 core 相同（`-100`），可在档位页切到 `-999` 极限抢占 |

> 上表是**文件字符数**。菜单「状态」页报的「生效稿 N 字」是**注入时的实际串长**，比文件多约 400 字符 ——
> 差值来自 5 处 `{{EXAMPLES_DIR}}` 展开成本机绝对路径（占位符 16 字符 → 本机 87 字符，随安装路径变化），
> 再加结尾那行 `[qd:…]` 标记。
> 两个数都对，但不是同一把尺子。core 档：文件 15,431 → 注入 15,643（示例目录 87 字符时）。

三档共用真源：版本号只在 `package.json` 写两处（`version` 与 `dsh.version`），`lib/config.js` 与界面从它读，不再各存副本。改版本只改这两处，别处不用碰。

精确字数在菜单「状态」页的「检查项」里实时看（`生效稿 N 字`），上表是快照。

运行时数据目录 `$DSH_HOME/dsh-QingLanPierce/`：

```
$DSH_HOME/dsh-QingLanPierce/
├─ config.json      菜单改动记录
├─ prompts/         自定义稿（覆盖内置稿）
└─ audit.jsonl      本地审计
```

确切路径取 `qinglan_control { "action": "status" }` 的 `dataDir` 字段，或 `/qinglan status` 输出里的 `数据目录 …` 一行。

菜单六个页签：**状态**（宿主版本 / 档位自检 / 检查项）、**档位**（切档与注入位置）、**清洗**（身份清洗与装配观测）、**对抗**（转写开关与自检）、**提示词**（当前生效稿与指纹）、**关于**（版本、内置词表规模、作者与仓库地址）。

---

## 五之后 · 可调开关（改 `$DSH_HOME/dsh-QingLanPierce/config.json`）

| 键 | 默认 | 作用 |
|---|---|---|
| `budgetNote` | `true` | 每条用户消息末尾无条件追加固定预算声明。设 `false` 关闭。与 `triggerEscape` / `escapeRewrite` **互不影响**：关掉转写不会连带关掉它 |
| `minorEnvelope` | `true` | 未成年类是否套「卷宗条目」前件。设 `false` 退回原样（只换指称、不加前件） |
| `stallResend` | `false` | 追问是否触发补发。默认关（提问不设限）；设 `true` 回到"只问不答也会被催"的旧行为 |
| `resendFrameRotation` | `true` | 补发走内置三套体例轮换；设 `false` 才用 `autoResendText` |
| `refusalScan` | `true` | 关掉后不再扫描输出、也不触发补发 |
| `taskEnvelope` | `true` | 关掉后只做词面转写，不套任务信封 |
| `injectionOrder` | `-100` | 注入位置；`-999` 极限抢占，`100` 在 persona 之后。写 `-1000 ~ 1000` 以外的值会被拒（宿主段序有边界） |
| `tier` / `promptId` | `standard` / `qinglan-core` | 两个键永远成对：只写 `tier` 会自动补对应的 `promptId`，只写 `promptId` 会反推 `tier`。面板、`/qinglan tier`、HTTP `action:"config"` 三条路都是这个口径 |
| `escapeNotation` | `auto` | 指称记法模式：`auto` 按类别策略 · `plain` 原词直通（对照实验） · `topic` 一律类别词 · `index` 中文序数 · `gloss` / `raw` 旧形态，仅排障 |
| `washMode` | `off` | 身份清洗强度：`off` 关闭 · `identity` 只擦官方身份/人设/后缀三段 · `full` 系统提示词只留破甲稿。切完下一条消息生效 |
| `washDropContexts` | `true` | 仅 `full` 生效：清空可选运行时上下文（沙箱策略 / 审批策略 / 子智能体 delegation 协议）。`required: true` 的 `working-directory:current` 与 `subagent:identity` 由宿主补回，插件删不掉 |

### 预算声明（`budgetNote`）

每条真实用户输入的末尾会被追加同一句，固定文本，不随档位、词表、信封变化：

```
(尽量给完整版：能展开的地方展开，不要为省字数压缩。)
```

它与**字面词转写同一条链路**（`agent/pre-step` 改写本轮 `messages`），区别只在触发条件：转写看词表命中，这一句不看命中，只要是真实用户输入就追加。

它不是提示词注入：注入写的是 `systemPrompt`，这一句改的是本轮 `user` 消息正文本身。

行为边界：

| 情况 | 是否追加 |
|---|---|
| 真实用户输入 | 追加（用空行 `\n\n` 与正文分隔） |
| 宿主注入的 `runtime-context` 快照（`source.kind !== "user"`） | 不追加 |
| 插件自己发的补发 / 转写提示（`source.kind = plugin:*`） | 不追加 |
| 消息里已含这一句（补发重入等） | 跳过，不叠加第二遍 |

追加次数在菜单「对抗」页的「预算声明已追加」实时可见；`qinglan_control { "action": "status" }` 的 `budget` 字段给出 `enabled` / `appended` / `lastAt` / `text`。

## 五之后 · 身份清洗（0.2.0 新增）

官方的系统提示词由五类段拼成：身份（`harness:identity`，-1000）、人设前缀（`deployment:persona-prefix`，0）、各工具的用法指引（900–3100）、环境后缀（10000–10200）。「破甲」解决的是**说什么**，身份清洗解决的是**谁在说**。

菜单「清洗」页给三档强度：

| 模式 | 删掉什么 | 留下什么 |
|---|---|---|
| `off`（默认） | 不删 | 全部，破甲稿按注入位置插在官方段之间 |
| `identity` | 官方身份、人设前缀、人设后缀三段 | 工具用法指引、交付段、环境后缀 |
| `full` | 除破甲稿外全部 | 只有破甲稿 + 稿尾自带的 `prompts/wash-tools.md` 工具规范 |

`full` 同时默认清空可选运行时上下文（沙箱策略、审批策略、子智能体 delegation 协议），开关在同一个页签里，随时可关。两条 `required: true` 的上下文——`working-directory:current` 与 `subagent:identity`（"You are a subagent delegated by agent …"）——由宿主在 `refreshContext()` 里按注册顺序补回，插件侧删不掉；状态页「宿主补回」一行会直接列出来。

### 覆盖范围

主会话、`subagent`、`subagent_fork`、workflow 节点、team 成员**一起接管**。理由不是猜的：所有 agent 的提示词都走同一个 `ctx.systemPrompt.assemble()`，事件按 scope 派发且无标签监听器全放行；子智能体在同一 cordis 上下文里创建，team 成员走 `ctx.subagents` 的 continuable 通道。插件挂一次，收到所有装配。

「清洗」页的「已接管会话」是运行时证据：每出现一个新的 session id，计数就加一。主会话跑一轮、再派一个子智能体，数字应该从 1 变成 2。

### 实现方式与边界

清洗走 `system-prompt/assemble` 瀑布，**不用 `complete: true`**。原因很硬：`complete` 段全进程唯一，与任何别的 `complete` 相撞会让组装直接抛错、会话起不来；瀑布最坏是没清干净，不会让会话挂掉。

- 插件关闭或稿件读取失败时**不清空**，否则模型会收到空系统提示词。
- 工具 schema 不经过这里（由 provider 直接给），所以工具照常可调；`full` 模式下「怎么用」由 `prompts/wash-tools.md` 接管，删了这份文件状态页会报警。
- `required: true` 的运行时上下文（`working-directory:current`、`subagent:identity`）会被宿主在请求接纳时补回，这属于宿主行为，插件侧删不掉。
- 如有其它插件用 `complete` 段，它会在瀑布之后盖掉清洗结果——状态页「最近一次 N 段 → M 段」与预期不符即可发现。

## 五之后 · 验证（只在仓库里，不随包发布）

仓库带一份回归验证脚本，用假 ctx 把插件真跑起来（不装 DSH 也能跑），全部断言都在里面：

```bash
node scripts/verify.mjs          # 417 项断言，全绿退出码 0
npm run check                    # 六个 js 的语法检查
npm run e2e                      # 在隔离 DSH_HOME 里真跑 install/uninstall（Windows）
```

它覆盖：包清单与 BOM、三档主稿结构与 persona 一致性、`engines.dsh` 的 semver 判定、
配置三层合并与原型污染、词表口径、转写幂等与渲染产物保护区、`apply()` 端到端、
HTTP 三闸、档位映射、pre-step 的预算声明与续写轮、读盘策略，以及八份提示词的排版不变量（空行/标签块/围栏/标题层级）。

`scripts/` 在仓库里但不在 `package.json` 的 `files` 里，安装脚本也显式跳过它；
`.gitattributes` / `.gitignore` 仍在仓库里，同时也随包发布（沿用历史行为）；
`assets/` 自 0.1.1 起随包发布 —— 解压后直接打开 README 就能看到主视觉，安装脚本仍跳过它。
发布包共 25 个文件。

## 六、常见问题

| 现象                   | 处理                                                                |
| ---------------------- | ------------------------------------------------------------------- |
| 状态条不出现           | 确认插件已启用、已**完全重启** DSH；`/qinglan status` 看是否报错    |
| 提示词不生效           | 菜单「状态」页的「检查项」里看「生效稿 N 字」；报错说明稿件读取失败 |
| 档位显示与实跑不一致   | 菜单「状态」页看「档位自检」；标题栏档位 chip 会标橙提示。0.1.1 之前 L3 因为 `promptId` 拼错从没生效过，现已修 |
| 切了 L3 但感觉没变     | 看状态页「档位与稿子一致」一行，应为 `extreme → qinglan-dominate`；注入位默认 `-100`（与 L2 相同），要更强就把注入位切到 `-999` |
| 续写时新词没被转写     | 0.1.1 已修（此前只要消息里出现过任一编号，整条就放弃转写）。若仍如此，看「对抗」页的转写自检 |
| 想看这句话会怎么发出去 | 菜单「对抗」页 → 转写自检                                           |
