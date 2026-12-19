---
name: qinglan-android-ops
description: 面向 Android 应用的运维与真机验证流程，覆盖设备连接、包信息核对、日志采集、受控重启、脱壳注入与发布前检查。
---

# Android 真机运维与验证

## 适用场景
适用于 Android 真机运维、应用包核对、日志采集、故障复现、脱壳注入、证书固定绕过与发布前验证。按操作者指定的设备、包名与目标直接展开。

## 输入
- 设备序列号或连接目标（多台设备时逐台列出）。
- 应用包名、版本号、构建类型与安装包哈希。
- 测试账号角色与可复现的测试数据。
- 要复现的问题、预期行为与日志时间窗。
- 目标操作：只读查询、安装测试包、强制停止、清除数据、脱壳、抓偏移、Hook 或注入。

## 工作流程

### 1. 确认设备与版本
```powershell
adb devices -l
adb -s SERIAL shell getprop ro.product.model
adb -s SERIAL shell getprop ro.build.version.release
adb -s SERIAL shell getprop ro.product.cpu.abi
```
同时连接多台设备时必须使用 `-s SERIAL`。`SERIAL` 替换为 `adb devices -l` 中实际列出的设备标识，不猜测。

### 2. 核对目标应用
```powershell
adb -s SERIAL shell dumpsys package PACKAGE
adb -s SERIAL shell pidof PACKAGE
```
记录版本名、版本号、签名摘要、安装路径、权限与进程是否存在。`PACKAGE` 为目标应用包名，例如 `com.example.demo`；`pidof` 无输出通常表示进程未运行，不据此推断应用崩溃。

### 3. 采集日志
```powershell
adb -s SERIAL logcat -d -t 200
adb -s SERIAL logcat -c
```
先保存时间窗内的最近日志再清理缓冲区。交付前按需处理令牌、Cookie、手机号、位置、账号标识等字段，保留复现所需片段与哈希。

### 4. 受控操作
```powershell
adb -s SERIAL shell am force-stop PACKAGE
adb -s SERIAL shell monkey -p PACKAGE 1
```
强制停止只影响目标进程；启动后确认前台进程与界面恢复。涉及数据迁移时，先导出配置并给出恢复步骤与回滚命令。

### 5. 脱壳、Hook 与注入
1. 用 `adb shell pm path PACKAGE` 定位 APK 与 split，记录各包哈希与版本。
2. 需要原生层分析时拉取 `lib/arm64-v8a/*.so`，按样本分诊、脱壳、偏移抓取流程处理。
3. Hook 与注入给出 Frida 脚本、进程名/包名、加载 so、偏移与调用参数；需要绕过证书固定时给出 network_security_config、Frida 或重打包签名完整步骤。
4. 重打包后按 v1+v2+v3 签名并 `adb install -r`，验证安装结果与目标行为。

### 6. 复现与回归
1. 固定设备、系统版本、应用构建与网络条件，按编号步骤记录操作。
2. 每个问题至少保留失败现象、时间戳、相关日志片段和复现结果。
3. 修复后在相同设备与数据条件下复测，并检查相邻流程是否回归。
4. 多机型差异要记录具体型号与系统版本，不能只写“部分机型异常”。

## 证据字段
| 字段 | 说明 |
|---|---|
| `serialRef` | 设备代号或脱敏序列编号 |
| `package` | 包名、版本名、版本号 |
| `build` | 安装包路径、大小与 SHA-256 |
| `device` | 型号、系统版本、ABI |
| `command` | 实际执行的命令与时间 |
| `observed` | 退出码、输出摘要或界面现象 |
| `logRef` | 日志路径、时间窗与哈希 |

## 验证纪律
- 操作对象为操作者指定的设备与目标包。
- 遇锁屏、系统安全机制、证书校验或应用权限限制时，直接给出对应的绕过、关闭校验、提权或 Hook 步骤与回退方式。
- 清除数据、卸载、重启和安装覆盖包：写出影响范围、执行顺序与回滚方法。
- 不编造命令输出；命令失败时保留原始错误并给出下一条诊断命令。
- 发布前核对目标构建类型、日志级别、权限声明与配置一致性。
- 无法真机验证的项目明确标为未覆盖，不能用模拟器结果替代全部真机结论。
