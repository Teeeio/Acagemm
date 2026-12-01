#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf 'Node 离线安装失败：%s\n' "$*" >&2
  exit 1
}

print_install_dir=false
case "${1:-}" in
  '') ;;
  --print-install-dir) print_install_dir=true ;;
  --help)
    printf '用法：bash scripts/install-bundled-node.sh [--print-install-dir]\n'
    printf '按本机 Linux 架构校验并安装固定 Node；--print-install-dir 只输出已校验安装的路径。\n'
    exit 0
    ;;
  *) fail "未知参数：$1" ;;
esac
[[ $# -le 1 ]] || fail '只接受一个可选参数'
[[ "$(uname -s)" == 'Linux' ]] || fail '需要 Linux 容器或主机；不会运行其他系统的二进制'
host_arch="$(uname -m)"
case "$host_arch" in
  x86_64|amd64)
    NODE_VERSION='24.19.0'
    NODE_PLATFORM='linux-x64'
    EXPECTED_SHA256='14b342e71204f811bde6153be8e04b62aef63c236fef92b55f9c83154b409647'
    EXPECTED_ELF_MACHINE='3e00'
    ;;
  aarch64|arm64)
    NODE_VERSION='24.21.0'
    NODE_PLATFORM='linux-arm64'
    EXPECTED_SHA256='6ad1325edbdb5649c379b75a237147a666c95d4f9ae8d340fef2d1575d289ad2'
    EXPECTED_ELF_MACHINE='b700'
    ;;
  *) fail "当前架构 $host_arch 没有已登记的离线包；请提供该架构的官方包和校验值，不能使用 x64/ARM64 包替代" ;;
esac

SCRIPT_DIR="$(cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
PROJECT_ROOT="$(cd -P -- "$SCRIPT_DIR/.." && pwd -P)"
ARCHIVE="$PROJECT_ROOT/vendor/node/node-v${NODE_VERSION}-${NODE_PLATFORM}.tar.xz"
INSTALL_BASE="${OPERATOR_BUNDLED_NODE_HOME:-$PROJECT_ROOT/.local-c500-node}"
if [[ "$INSTALL_BASE" != /* ]]; then INSTALL_BASE="$PROJECT_ROOT/$INSTALL_BASE"; fi
command -v realpath >/dev/null 2>&1 || fail '缺少 realpath；需要它在写入或执行前校验项目物理路径'
project_path() {
  local physical
  physical="$(realpath -m -- "$1")" || fail "无法规范化安装路径：$1"
  case "$physical" in
    "$PROJECT_ROOT"|"$PROJECT_ROOT"/*) printf '%s\n' "$physical" ;;
    *) fail "安装路径越界：$1 -> $physical；OPERATOR_BUNDLED_NODE_HOME 必须位于项目内，未写入或执行外部文件" ;;
  esac
}
INSTALL_BASE="$(project_path "$INSTALL_BASE")"
INSTALL_DIR="$INSTALL_BASE/node-v${NODE_VERSION}-${NODE_PLATFORM}"
check_install_paths() {
  local entry
  for entry in "$INSTALL_DIR" "$INSTALL_DIR/bin" "$INSTALL_DIR/bin/node"; do
    [[ ! -L "$entry" ]] || fail "安装目录/bin/node 是符号链接，已拒绝执行并保留：$entry"
    project_path "$entry" >/dev/null
  done
}
check_install_paths
OFFICIAL_URL="https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-${NODE_PLATFORM}.tar.xz"

if [[ ! -f "$ARCHIVE" ]]; then
  fail "缺少 $NODE_PLATFORM 离线包：$ARCHIVE
请在可联网环境从官方固定地址下载原始 tar.xz：
  $OFFICIAL_URL
将文件传到上述 vendor/node 路径后重跑本脚本。
SHA-256 必须为：$EXPECTED_SHA256
脚本不会自动联网下载，也不会借用其他架构的安装。"
fi

if command -v sha256sum >/dev/null 2>&1; then
  actual_sha256="$(sha256sum "$ARCHIVE" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
  actual_sha256="$(shasum -a 256 "$ARCHIVE" | awk '{print $1}')"
else
  fail '缺少 sha256sum/shasum；请在获准环境提供校验工具后重试'
fi
[[ "$actual_sha256" == "$EXPECTED_SHA256" ]] || fail "$NODE_PLATFORM 压缩包校验不符；保留文件供检查，不解包。实际 SHA-256：$actual_sha256；预期：$EXPECTED_SHA256"
command -v od >/dev/null 2>&1 || fail '缺少 od；需要它在执行 Node 前检查 ELF 架构'
command -v tr >/dev/null 2>&1 || fail '缺少 tr；需要它读取 ELF 架构'

verify_node() {
  local executable="$1" header version
  [[ ! -L "$executable" ]] || fail "Node 是符号链接，已拒绝执行并保留：$executable"
  project_path "$executable" >/dev/null
  header="$(od -An -tx1 -N20 "$executable" | tr -d '[:space:]')"
  [[ "${header:0:12}" == '7f454c460201' ]] || fail "Node 不是已登记的 64 位小端 ELF：$executable；保留现有目录，使用新的 OPERATOR_BUNDLED_NODE_HOME 重试"
  [[ "${header:36:4}" == "$EXPECTED_ELF_MACHINE" ]] || fail "Node 架构不匹配：本机 $host_arch 需要 $NODE_PLATFORM；未执行 $executable。保留目录，使用新的 OPERATOR_BUNDLED_NODE_HOME 重试"
  version="$("$executable" --version)"
  [[ "$version" == "v$NODE_VERSION" ]] || fail "Node 版本不符合锁定值：$version；需要 v$NODE_VERSION，现有文件保留"
}

if [[ -x "$INSTALL_DIR/bin/node" ]]; then
  verify_node "$INSTALL_DIR/bin/node"
else
  [[ ! -e "$INSTALL_DIR" && ! -L "$INSTALL_DIR" ]] || fail "现有安装不完整，已保留：$INSTALL_DIR；将 OPERATOR_BUNDLED_NODE_HOME 指向新的项目内目录后重试"
  command -v tar >/dev/null 2>&1 || fail '缺少 tar；需要支持 xz 的归档工具后重试'
  INSTALL_BASE="$(project_path "$INSTALL_BASE")"
  check_install_paths
  mkdir -p "$INSTALL_BASE"
  INSTALL_BASE="$(cd -P -- "$INSTALL_BASE" && pwd -P)"
  INSTALL_DIR="$INSTALL_BASE/node-v${NODE_VERSION}-${NODE_PLATFORM}"
  temporary_dir="$(mktemp -d "$INSTALL_BASE/.node-install.XXXXXX")"
  cleanup() {
    if [[ -n "${temporary_dir:-}" && -d "$temporary_dir" && ! -L "$temporary_dir" ]]; then
      case "$temporary_dir" in
        "$INSTALL_BASE"/.node-install.*)
          if ! rm -rf -- "$temporary_dir"; then
            printf '临时安装目录清理失败，已保留供后续处理：%s\n' "$temporary_dir" >&2
          fi
          ;;
        *) printf '临时路径不在本次安装范围，已保留：%s\n' "$temporary_dir" >&2 ;;
      esac
    fi
  }
  trap cleanup EXIT
  tar -xJf "$ARCHIVE" -C "$temporary_dir" --strip-components=1
  [[ -x "$temporary_dir/bin/node" ]] || fail '压缩包未提供可执行 bin/node'
  verify_node "$temporary_dir/bin/node"
  mv -- "$temporary_dir" "$INSTALL_DIR"
  temporary_dir=''
  trap - EXIT
fi

check_install_paths
# npm/npx links shipped by the official archive are accepted only within this
# installation. Never execute an existing npm link whose target is outside it.
for npm_entry in "$INSTALL_DIR/lib/node_modules/npm/bin/npm-cli.js" "$INSTALL_DIR/bin/npm" "$INSTALL_DIR/bin/npx"; do
  [[ -f "$npm_entry" ]] || fail "安装缺少必需 npm/npx 入口，已保留：$npm_entry"
    npm_physical="$(realpath -e -- "$npm_entry")" || fail "npm 链接无效，已保留：$npm_entry"
    case "$npm_physical" in
      "$INSTALL_DIR"/*) ;;
      *) fail "npm 链接越界，已拒绝执行：$npm_entry -> $npm_physical" ;;
    esac
done
[[ -x "$INSTALL_DIR/bin/npm" && -x "$INSTALL_DIR/bin/npx" ]] || fail "npm/npx 入口不可执行，现有安装已保留：$INSTALL_DIR"
[[ -f "$INSTALL_DIR/lib/node_modules/npm/bin/npm-cli.js" ]] || fail "安装缺少 npm-cli.js，现有文件保留：$INSTALL_DIR"
npm_version="$("$INSTALL_DIR/bin/node" "$INSTALL_DIR/lib/node_modules/npm/bin/npm-cli.js" --version)"
if $print_install_dir; then
  printf '%s\n' "$INSTALL_DIR"
else
  printf 'Node 离线安装已校验：%s\n' "$INSTALL_DIR"
  printf '架构：%s；node：v%s；npm：%s\n' "$NODE_PLATFORM" "$NODE_VERSION" "$npm_version"
  printf '使用项目内 Node（不修改系统安装）：\n'
  printf '  bash scripts/with-bundled-node.sh npm ci --include=dev --include=optional\n'
  printf '910B 已完成设备/Agent 准入后再启动：\n'
  printf '  bash scripts/with-bundled-node.sh npm run tester:ascend910b\n'
fi
