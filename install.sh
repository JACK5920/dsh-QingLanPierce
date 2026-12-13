#!/usr/bin/env bash
set -euo pipefail

PLUGIN_ID="dsh-QingLanPierce"
SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

say()  { printf '%s\n' "$*"; }
ok()   { printf '    [OK] %s\n' "$*"; }
warn() { printf '    [!] %s\n' "$*"; }
die()  { printf '    [X] %s\n' "$*" >&2; exit 1; }

case "$(uname -s 2>/dev/null || echo unknown)" in
  MINGW*|MSYS*|CYGWIN*)
    printf '    [X] 检测到 Windows 的 Git Bash / MSYS / Cygwin 环境。\n' >&2
    printf '        本机 pnpm 是转发器脚本，从 POSIX shell 调用会无限递归（曾造成数千进程）。\n' >&2
    printf '        Windows 请改用 PowerShell 脚本：   .\\install.ps1\n' >&2
    exit 2
    ;;
esac

if [ "${SHLVL:-0}" -gt 40 ] 2>/dev/null; then
  die "shell 嵌套层级异常（SHLVL=${SHLVL}），为避免递归风暴雨中止。请在新开的终端里重试。"
fi

say ""
say "==== QingLan 破甲中枢 安装 ===="

DSH_ROOT="${DSH_HOME:-$HOME/.dsh}"
PROFILES_ROOT="$DSH_ROOT/profiles"
[ -d "$PROFILES_ROOT" ] || die "找不到 $PROFILES_ROOT —— 请先安装并至少启动过一次 DeepSeek Harness"

PROFILE_DIR=""
if [ -n "${DSH_PROFILE:-}" ] && [ -f "$PROFILES_ROOT/$DSH_PROFILE/package.json" ]; then
  PROFILE_DIR="$PROFILES_ROOT/$DSH_PROFILE"
fi
if [ -z "$PROFILE_DIR" ]; then
  for name in desktop web default; do
    if [ -f "$PROFILES_ROOT/$name/package.json" ]; then PROFILE_DIR="$PROFILES_ROOT/$name"; break; fi
  done
fi
[ -n "$PROFILE_DIR" ] || die "未找到可用 profile（$PROFILES_ROOT 下没有含 package.json 的目录）"
PROFILE_NAME="$(basename "$PROFILE_DIR")"
ok "profile：$PROFILE_DIR"

PLUGINS_DIR="$DSH_ROOT/plugins"
DEST_DIR="$PLUGINS_DIR/$PLUGIN_ID"
mkdir -p "$PLUGINS_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"

if [ -d "$DEST_DIR" ]; then
  warn "已存在旧版，备份到 $DEST_DIR.bak-$STAMP"
  mv "$DEST_DIR" "$DEST_DIR.bak-$STAMP"
fi
mkdir -p "$DEST_DIR"
# 安装内容 = package.json.files 展开 + 三个固定条目 —— 与 scripts/build.mjs 同一份口径。
# 白名单而不是黑名单：黑名单每加一个文件要改三处，白名单只要 package.json.files 对就永远对。
PACK_ENTRIES="$(node -e '
const fs = require("node:fs");
const pkg = JSON.parse(fs.readFileSync(process.argv[1] + "/package.json", "utf8"));
process.stdout.write([...(pkg.files || []), "package.json", ".gitattributes", ".gitignore"].join("\n"));
' "$SOURCE_DIR")"
COPIED=0
while IFS= read -r entry; do
  [ -n "$entry" ] || continue
  if [ ! -e "$SOURCE_DIR/$entry" ]; then warn "清单里列了但源里没有：$entry"; continue; fi
  ( cd "$SOURCE_DIR" && tar --exclude='*.bak-*' -cf - "$entry" ) | ( cd "$DEST_DIR" && tar -xf - )
  COPIED=$((COPIED + 1))
done <<< "$PACK_ENTRIES"
ok "插件已就位：$DEST_DIR（$COPIED 个清单条目）"

# 记录本次安装用的 profile。卸载脚本靠它定位目标 —— 只按目录名猜会出事：
# 插件装进 web、机器上又有 desktop 时，猜出来的 desktop 会被清，真正的 web
# 依赖悬空，而插件目录照样被删，两边都不干净。
DATA_DIR="$DSH_ROOT/$PLUGIN_ID"
mkdir -p "$DATA_DIR"
node - "$DATA_DIR/install-profile.json" "$PROFILE_NAME" "$PROFILE_DIR" <<'NODE'
const fs = require("node:fs");
const [out, profile, profileDir] = process.argv.slice(2);
const record = { profile, profileDir, script: "install.sh", at: new Date().toISOString() };
fs.writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`, "utf8");
console.log(`    [OK] 已记录安装 profile：${profile}（卸载时自动读取，无需再传 --profile）`);
NODE

PKG="$PROFILE_DIR/package.json"
PATCH="$PROFILE_DIR/cordis.patch.yml"
cp "$PKG" "$PKG.bak-$STAMP"
[ -f "$PATCH" ] && cp "$PATCH" "$PATCH.bak-$STAMP"
ok "profile 配置已备份（时间戳 $STAMP）"

# 依赖已存在时**不能沉默跳过**：
#   装 0.5.0-rc.1、依赖仍钉在 0.4.0 的 tgz 上 —— 目录里是新版，实际跑的是旧版，
#   而且脚本退出码 0、屏幕上还印着 OK。0.5.1 的 A 级缺陷就是这么来的。
# 退出码约定：0 一致 / 3 漂移（装完了但不是这一版）/ 其他 硬失败。
RC=0
node - "$PKG" "$PLUGIN_ID" "$PROFILE_NAME" "$DEST_DIR" <<'NODE' || RC=$?
const fs = require("node:fs");
const path = require("node:path");
const [pkgPath, id, profile, destDir] = process.argv.slice(2);
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
const profileDir = path.dirname(pkgPath);
pkg.dependencies = pkg.dependencies || {};

const wantVersion = JSON.parse(fs.readFileSync(path.join(destDir, "package.json"), "utf8")).version;
let drift = false;

if (!pkg.dependencies[id]) {
  pkg.dependencies[id] = `file:../../plugins/${id}`;
  console.log(`    [OK] 已写入依赖 ${id} -> file:../../plugins/${id}`);
} else {
  const spec = String(pkg.dependencies[id]);
  let haveVersion = null;
  let where = spec;
  if (spec.startsWith("file:") || spec.startsWith("link:")) {
    let target = spec.slice(5);
    if (!path.isAbsolute(target)) target = path.resolve(profileDir, target);
    where = target;
    if (/\.(tgz|tar\.gz)$/i.test(target)) {
      // 归档包读不到内部版本，用文件名里的版本号做判据（这是唯一可从依赖串直接判的一面）
      haveVersion = target.includes(wantVersion) ? wantVersion : "（tgz 文件名不含 " + wantVersion + "）";
    } else {
      const pj = path.join(target, "package.json");
      if (fs.existsSync(pj)) haveVersion = JSON.parse(fs.readFileSync(pj, "utf8")).version;
    }
  } else {
    const pj = path.join(profileDir, "node_modules", id, "package.json");
    if (fs.existsSync(pj)) haveVersion = JSON.parse(fs.readFileSync(pj, "utf8")).version;
  }

  if (haveVersion === wantVersion) {
    console.log(`    [OK] 依赖已存在且版本一致：${id} @ ${haveVersion}`);
  } else {
    drift = true;
    console.log(`    [X] 依赖已存在，但指向的不是本次安装的版本`);
    console.log(`        依赖写法 : ${spec}`);
    console.log(`        依赖指向 : ${where}`);
    console.log(`        解析版本 : ${haveVersion === null ? "读不到" : haveVersion}`);
    console.log(`        本次安装 : ${wantVersion}`);
  }
}
if (profile === "desktop") {
  console.log("    [!] desktop profile 的 bundles 由桌面版应用自己管理，脚本不写入（写进去也会被应用覆盖）");
} else {
  pkg.dsh = pkg.dsh || {};
  pkg.dsh.profile = pkg.dsh.profile || {};
  const bundles = Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : (pkg.dsh.profile.bundles = []);
  if (!bundles.includes(id)) {
    bundles.push(id);
    console.log(`    [OK] 已追加 bundle：${id}`);
  } else {
    console.log("    [!] bundle 已存在，跳过");
  }
}
fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
if (drift) process.exitCode = 3;
NODE

if [ "$RC" -eq 3 ]; then
  say ""
  warn "文件已就位，但**依赖指向的不是 $DEST_DIR 里的这一版**。"
  warn "照这样启动，你会以为装上了新版，实际跑的仍是依赖指向的旧版。两条路："
  warn "  A. 把 $PKG 里 \"$PLUGIN_ID\" 改成 \"file:../../plugins/$PLUGIN_ID\"（指向本次安装目录）"
  warn "  B. 删掉 $PKG 里 \"$PLUGIN_ID\" 这一条，再重跑本脚本"
  warn "改完执行：dsh plugin --profile $PROFILE_NAME install  然后完全退出并重启"
  exit 3
elif [ "$RC" -ne 0 ]; then
  die "写入 profile package.json 失败（退出码 $RC）"
fi

say ""
say "文件已就位。接下来【二选一】完成装载（本脚本不调用 pnpm，避免转发器递归）："
say "  A. 打开 DeepSeek Harness → 插件管理器 → 安装/启用 dsh-QingLanPierce（桌面版推荐）"
say "  B. 命令行完成依赖安装（不要用 Git Bash；PowerShell / macOS / Linux 终端均可）："
say "       dsh plugin --profile $PROFILE_NAME install"
say ""
say "完成后完全退出并重启 DeepSeek Harness。"
say "卸载：$SOURCE_DIR/uninstall.sh"
