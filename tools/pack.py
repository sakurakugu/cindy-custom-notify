"""把本插件的源码目录打成可安装的 .cindy 包。

.cindy 就是 zip：ghost.json 在包根，其余文件按原相对路径排列。本脚本不依赖 Cindy，
离线也能出包，用来替代/对照 Forge 的打包结果。

    python tools/pack.py            # 校验 + 打包，输出 custom-notify-<version>.cindy
    python tools/pack.py --check    # 只校验，不打包
    python tools/pack.py --out tmp/x.cindy
    python tools/pack.py --deterministic
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import sys
import zipfile

REPO_ROOT = Path(__file__).resolve().parents[1]

# 不进包的东西：VCS、缓存、依赖、以及上一次的产物
# 注意：Forge 只跳过 .git / node_modules / 隐藏文件 / *.cindy，这里保持一致，
# 因此 tools/pack.py 本身也会进包——两边打出来的文件清单才对得上。
EXCLUDE_DIRS = {".git", ".githooks", ".github", "node_modules", "__pycache__", ".venv"}
EXCLUDE_SUFFIXES = {".cindy", ".pyc", ".pyo", ".zip", ".log"}
EXCLUDE_NAMES = {".gitignore", ".DS_Store", "Thumbs.db", "desktop.ini"}

# ghost.json 里指向包内文件的字段（除下面通用扫描之外的兜底检查）
REQUIRED_KEYS = ("id", "name", "version", "entry")

VERSION_RE = re.compile(r"^\d+\.\d+\.\d+$")
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,31}$")

PATH_SUFFIXES = (
    ".js", ".cjs", ".mjs", ".html", ".css", ".json", ".png", ".jpg", ".jpeg",
    ".webp", ".gif", ".md", ".txt", ".svg", ".woff", ".woff2", ".wasm",
)


class Problem(Exception):
    """校验失败，直接结束。"""


def fail(message: str) -> "Problem":
    return Problem(message)


# ───────────────────────────── 校验 ─────────────────────────────


def load_manifest(root: Path) -> dict:
    path = root / "ghost.json"
    if not path.is_file():
        raise fail(f"找不到插件清单：{path}")
    try:
        manifest = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise fail(f"ghost.json 不是合法 JSON：{exc}") from exc
    if not isinstance(manifest, dict):
        raise fail("ghost.json 顶层必须是对象")
    return manifest


def iter_manifest_paths(node, trail="$"):
    """遍历清单里所有像包内相对路径的字符串。"""
    if isinstance(node, dict):
        for key, value in node.items():
            yield from iter_manifest_paths(value, f"{trail}.{key}")
        return
    if isinstance(node, list):
        for index, value in enumerate(node):
            yield from iter_manifest_paths(value, f"{trail}[{index}]")
        return
    if not isinstance(node, str):
        return
    if "://" in node or not node.strip():
        return
    if node.lower().endswith(PATH_SUFFIXES):
        yield trail, node


def check_manifest(root: Path, manifest: dict) -> list[str]:
    """返回警告列表；硬错误直接抛。"""
    warnings: list[str] = []

    for key in REQUIRED_KEYS:
        if not str(manifest.get(key) or "").strip():
            raise fail(f"ghost.json 缺少必填字段：{key}")

    if not ID_RE.match(str(manifest["id"])):
        raise fail(f"插件 id 不合法（小写字母、数字、连字符，1–32 位）：{manifest['id']}")

    if not VERSION_RE.match(str(manifest["version"])):
        raise fail(f"版本号必须是 x.y.z：{manifest['version']}")

    if manifest.get("schemaVersion") != 3:
        warnings.append(f"schemaVersion 是 {manifest.get('schemaVersion')}，当前惯例为 3")

    locales = manifest.get("locales")
    if isinstance(locales, dict):
        if "en" not in locales:
            raise fail("声明了 locales 就必须提供 en")
        for tag, rel in locales.items():
            if not isinstance(rel, str):
                raise fail(f"locales.{tag} 必须是包内相对路径")
            if not (root / rel).is_file():
                raise fail(f"locales.{tag} 指向的文件不存在：{rel}")

    tools = manifest.get("tools")
    if tools is not None:
        if not isinstance(tools, list):
            raise fail("tools 必须是数组")
        seen = set()
        for item in tools:
            if not isinstance(item, dict):
                raise fail("tools 里每一项都必须是对象")
            name = str(item.get("name") or "").strip()
            if not name:
                raise fail("tools 里有缺 name 的条目")
            if name in seen:
                raise fail(f"tools 里 name 重复：{name}")
            seen.add(name)
            params = item.get("parameters")
            if params is not None and not isinstance(params, dict):
                raise fail(f"tools.{name}.parameters 必须是对象")
            if "required" in (params or {}) and not isinstance(params["required"], list):
                raise fail(f"tools.{name}.parameters.required 必须是数组")

    node = manifest.get("node")
    if isinstance(node, dict):
        entry = node.get("entry")
        if entry and not str(entry).rstrip().endswith((".js", ".cjs")):
            raise fail(f"node.entry 只认 .js / .cjs：{entry}")
        if not node.get("protocol"):
            warnings.append("声明了 node 但没有 protocol")

    # 清单里所有看起来是包内路径的值，都得真的有文件
    missing: list[str] = []
    for trail, rel in iter_manifest_paths(manifest, "$"):
        if not (root / rel).is_file():
            missing.append(f"{trail} → {rel}")
    if missing:
        raise fail("ghost.json 引用的文件不存在：" + "；".join(missing))

    # icon 扩展名限制
    icon = manifest.get("icon")
    if icon:
        suffix = Path(str(icon)).suffix.lower()
        if suffix not in {".png", ".jpg", ".jpeg", ".webp", ".gif"}:
            raise fail(f"icon 只接受 png/jpg/jpeg/webp/gif：{icon}")

    # 包内 JSON 都要能解析
    for path in sorted(root.rglob("*.json")):
        if any(part in EXCLUDE_DIRS for part in path.relative_to(root).parts):
            continue
        try:
            json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            raise fail(f"{path.relative_to(root).as_posix()} 不是合法 JSON：{exc}") from exc

    return warnings


def collect_files(root: Path) -> list[Path]:
    files: list[Path] = []
    for current, dirnames, filenames in os.walk(root):
        current_path = Path(current)
        if current_path == root:
            dirnames[:] = [name for name in dirnames if name not in EXCLUDE_DIRS and not name.startswith(".")]
        else:
            dirnames[:] = [name for name in dirnames if name not in EXCLUDE_DIRS]
        for name in filenames:
            if name in EXCLUDE_NAMES or name.startswith("."):
                continue
            path = current_path / name
            if path.suffix.lower() in EXCLUDE_SUFFIXES:
                continue
            files.append(path.relative_to(root))
    # Forge 的包按不区分大小写的字典序排列，这里保持一致，方便逐字节对照
    return sorted(files, key=lambda item: (item.as_posix().lower(), item.as_posix()))


# ───────────────────────────── 打包 ─────────────────────────────


def zip_timestamp(deterministic: bool) -> tuple[int, int, int, int, int, int]:
    if deterministic:
        return (1980, 1, 1, 0, 0, 0)
    epoch = os.environ.get("SOURCE_DATE_EPOCH")
    if epoch and epoch.isdigit():
        import time

        return time.gmtime(int(epoch))[0:6]
    import time

    return time.localtime()[0:6]


def build_package(root: Path, files: list[Path], out_path: Path, deterministic: bool) -> tuple[int, int]:
    stamp = zip_timestamp(deterministic)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    raw_bytes = 0
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for rel in files:
            source = root / rel
            data = source.read_bytes()
            raw_bytes += len(data)
            info = zipfile.ZipInfo(rel.as_posix(), date_time=stamp)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            info.create_version = 30
            info.extract_version = 10
            info.external_attr = 0o100666 << 16
            archive.writestr(info, data)
    return len(files), raw_bytes


def verify_package(out_path: Path, root: Path, expected: list[Path]) -> None:
    with zipfile.ZipFile(out_path) as archive:
        names = archive.namelist()
        broken = archive.testzip()
        if broken:
            raise fail(f"打包产物损坏：{broken}")
    if "ghost.json" not in names:
        raise fail("打包产物里没有 ghost.json")
    if any(name.startswith("/") or ".." in Path(name).parts for name in names):
        raise fail("打包产物里出现了越界路径")
    missing = {rel.as_posix() for rel in expected} - set(names)
    if missing:
        raise fail("打包产物缺文件：" + "、".join(sorted(missing)))


# ───────────────────────────── 入口 ─────────────────────────────


def main(argv: list[str] | None = None) -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass

    parser = argparse.ArgumentParser(description="把插件源码打成 .cindy 包")
    parser.add_argument("--root", default=str(REPO_ROOT), help="插件源码目录（含 ghost.json）")
    parser.add_argument("--out", default="", help="输出文件路径，缺省 <id>-<version>.cindy")
    parser.add_argument("--check", action="store_true", help="只校验，不打包")
    parser.add_argument("--deterministic", action="store_true", help="固定时间戳，便于比对产物")
    options = parser.parse_args(argv)

    root = Path(options.root).expanduser().resolve()
    if not root.is_dir():
        print(f"目录不存在：{root}", file=sys.stderr)
        return 1

    try:
        manifest = load_manifest(root)
        warnings = check_manifest(root, manifest)
        files = collect_files(root)
        if not files:
            raise fail("目录里没有可打包的文件")
    except Problem as exc:
        print(f"✗ 校验失败：{exc}", file=sys.stderr)
        return 1

    print(f"✓ 清单：{manifest['id']} v{manifest['version']}（{manifest.get('name', '')}）")
    print(f"✓ 文件：{len(files)} 个")
    for rel in files:
        print(f"    {rel.as_posix()}")
    for warning in warnings:
        print(f"  ! {warning}")

    if options.check:
        print("只校验，未打包。")
        return 0

    out_name = options.out or f"{manifest['id']}-{manifest['version']}.cindy"
    out_path = Path(out_name)
    if not out_path.is_absolute():
        out_path = root / out_path

    try:
        count, raw_bytes = build_package(root, files, out_path, options.deterministic)
        verify_package(out_path, root, files)
    except Problem as exc:
        print(f"✗ 打包失败：{exc}", file=sys.stderr)
        return 1

    size = out_path.stat().st_size
    ratio = (size / raw_bytes * 100) if raw_bytes else 0
    print()
    print(f"✓ 产物：{out_path}")
    print(f"  体积：{size / 1024:.1f} KB（原始 {raw_bytes / 1024:.1f} KB，压缩到 {ratio:.0f}%）")
    print(f"  内容：{count} 个文件，ghost.json 在包根")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
