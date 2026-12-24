"""Runs the Stacktape CLI release this package was built for.

The first run downloads the release archive for this machine from GitHub, checks it against the SHA256SUMS file
shipped in this package and unpacks it into ~/.stacktape/pypi/<version>/<platform>. Later runs start the cached binary.
"""

from __future__ import annotations

import hashlib
import http.client
import json
import os
import platform
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import zipfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Iterator, List, Optional

from ._release import RELEASE_VERSION

try:
    # Python 3.14 and later decompress zstd.
    import compression.zstd  # noqa: F401

    CAN_UNPACK_ZSTD = True
except ImportError:
    CAN_UNPACK_ZSTD = False

RELEASES_URL = "https://github.com/stacktape/stacktape/releases/download"
CHECKSUMS_FILE_NAME = "SHA256SUMS"
INSTALL_MARKER_FILE_NAME = ".stacktape-install.json"

ARCHIVES = {
    "linux-x64": "linux.tar.gz",
    "linux-x64-musl": "alpine.tar.gz",
    "linux-arm64": "linux-arm.tar.gz",
    "darwin-x64": "macos.tar.gz",
    "darwin-arm64": "macos-arm.tar.gz",
    "win32-x64": "windows.zip",
    "win32-arm64": "windows-arm.zip",
}

REQUIRED_HELPER_LAMBDA_PREFIXES = (
    "stacktapeServiceLambda",
    "cdnOriginRequestLambda",
    "cdnOriginResponseLambda",
    "batchJobTriggerLambda",
)

DOWNLOAD_ATTEMPTS = 3
DOWNLOAD_TIMEOUT_SECONDS = 60
# The lock covers only the final check and rename, which take milliseconds.
LOCK_WAIT_SECONDS = 60
STALE_LOCK_SECONDS = 120


class LauncherError(Exception):
    pass


class UnusableArchiveError(LauncherError):
    """An archive that can't be downloaded or unpacked here. Another archive of the release may still work."""


def archive_name_for(platform_key: str) -> str:
    """Every release also publishes the same files compressed with zstd, about a fifth smaller."""
    archive_name = ARCHIVES[platform_key]
    return f"{archive_name.split('.', 1)[0]}.tar.zst" if CAN_UNPACK_ZSTD else archive_name


def info(message: str) -> None:
    # stdout belongs to the CLI: `--json` output and the MCP protocol must not contain launcher messages.
    print(message, file=sys.stderr, flush=True)


def normalize_machine(machine: str) -> Optional[str]:
    machine = machine.lower()
    if machine in ("x86_64", "amd64", "x64"):
        return "x64"
    if machine in ("aarch64", "arm64", "armv8l"):
        return "arm64"
    return None


def is_musl_libc() -> bool:
    libc_name, _ = platform.libc_ver()
    if libc_name == "glibc":
        return False
    try:
        result = subprocess.run(["ldd", "--version"], capture_output=True, text=True, timeout=10, check=False)
    except (OSError, subprocess.SubprocessError):
        return False
    return "musl" in (result.stdout + result.stderr).lower()


def detect_platform_key(system: str, machine: str, musl: bool) -> str:
    """`system` is `sys.platform`, `machine` is `platform.machine()`."""
    os_name = "linux" if system.startswith("linux") else system
    arch = normalize_machine(machine)
    # Alpine and other musl distributions get their own build; there is no musl build for ARM.
    key = f"{os_name}-{arch}-musl" if os_name == "linux" and musl else f"{os_name}-{arch}"
    if key not in ARCHIVES:
        supported = ", ".join(ARCHIVES)
        raise LauncherError(f"{system} on {machine} isn't supported. Supported platforms: {supported}.")
    return key


def current_platform_key() -> str:
    machine = platform.machine()
    return detect_platform_key(sys.platform, machine, sys.platform.startswith("linux") and is_musl_libc())


def parse_checksums(content: str) -> Dict[str, str]:
    checksums: Dict[str, str] = {}
    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        parts = line.split("  ")
        if (
            len(parts) != 2
            or len(parts[0]) != 64
            or any(character not in "0123456789abcdef" for character in parts[0])
            or not parts[1]
            or any(character.isspace() or character in "/\\" for character in parts[1])
        ):
            raise LauncherError(f"Invalid release checksum line: {raw_line}")
        checksum, file_name = parts
        if file_name in checksums:
            raise LauncherError(f"Duplicate release checksum entry: {file_name}")
        checksums[file_name] = checksum
    return checksums


def release_checksums() -> Dict[str, str]:
    manifest_path = Path(__file__).with_name(CHECKSUMS_FILE_NAME)
    if not manifest_path.is_file():
        raise LauncherError(f"The Stacktape package is missing {CHECKSUMS_FILE_NAME}, so nothing was installed.")
    return parse_checksums(manifest_path.read_text(encoding="utf-8"))


def print_progress(downloaded: int, total: int) -> None:
    if total <= 0 or not sys.stderr.isatty():
        return
    width = 40
    percent = min(100, downloaded * 100 // total)
    filled = percent * width // 100
    sys.stderr.write(f"\r{'#' * filled}{'-' * (width - filled)} {percent}%")
    sys.stderr.flush()


def download(url: str, destination: Path) -> str:
    """Downloads `url` to `destination` and returns the file's SHA-256 checksum."""
    last_error: Optional[BaseException] = None
    for attempt in range(1, DOWNLOAD_ATTEMPTS + 1):
        try:
            digest = hashlib.sha256()
            request = urllib.request.Request(url, headers={"User-Agent": f"stacktape-pypi/{RELEASE_VERSION}"})
            with urllib.request.urlopen(request, timeout=DOWNLOAD_TIMEOUT_SECONDS) as response:
                total = int(response.headers.get("Content-Length") or 0)
                downloaded = 0
                with destination.open("wb") as file:
                    while True:
                        chunk = response.read(1024 * 1024)
                        if not chunk:
                            break
                        file.write(chunk)
                        digest.update(chunk)
                        downloaded += len(chunk)
                        print_progress(downloaded, total)
            if total > 0 and sys.stderr.isatty():
                sys.stderr.write("\n")
            if total > 0 and downloaded != total:
                raise OSError(f"{downloaded} of {total} bytes arrived")
            return digest.hexdigest()
        # URLError and HTTPError are OSErrors. A Content-Length that isn't a number is a ValueError.
        except (OSError, http.client.HTTPException, ValueError) as error:
            last_error = error
            if attempt < DOWNLOAD_ATTEMPTS:
                info(f"Retrying download ({attempt + 1}/{DOWNLOAD_ATTEMPTS})...")
                time.sleep(attempt)
    raise UnusableArchiveError(f"The download from {url} didn't finish ({last_error}). Run the command again.")


def extract(archive_path: Path, destination: Path) -> None:
    if archive_path.name.endswith(".zip"):
        with zipfile.ZipFile(archive_path) as archive:
            archive.extractall(destination)
        return
    with tarfile.open(archive_path, "r:zst" if archive_path.name.endswith(".zst") else "r:gz") as archive:
        if hasattr(tarfile, "data_filter"):
            archive.extractall(destination, filter="data")
            return
        # Pythons without extraction filters: refuse entries that would land outside the destination.
        root = destination.resolve()
        for member in archive.getmembers():
            target = (destination / member.name).resolve()
            if (root != target and root not in target.parents) or member.issym() or member.islnk() or member.isdev():
                raise LauncherError(f"The archive has an unexpected file ({member.name}), so nothing was installed.")
        archive.extractall(destination)


def binary_name() -> str:
    return "stacktape.exe" if sys.platform == "win32" else "stacktape"


def is_install_complete(directory: Path, platform_key: str) -> bool:
    try:
        marker = json.loads((directory / INSTALL_MARKER_FILE_NAME).read_text(encoding="utf-8"))
        helper_lambdas = os.listdir(directory / "helper-lambdas")
    except (OSError, ValueError):
        return False
    return (
        isinstance(marker, dict)
        and marker.get("version") == RELEASE_VERSION
        and marker.get("platformKey") == platform_key
        and (directory / binary_name()).is_file()
        and all(
            any(name.startswith(f"{prefix}-") and name.endswith(".zip") for name in helper_lambdas)
            for prefix in REQUIRED_HELPER_LAMBDA_PREFIXES
        )
    )


def make_executable(directory: Path) -> None:
    if sys.platform == "win32":
        return
    for path in (directory / "stacktape", directory / "esbuild" / "exec"):
        if path.is_file():
            path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def install_directory(platform_key: str) -> Path:
    # Per platform too: a glibc and a musl Python can share one home directory, for example in a mounted volume.
    return Path.home() / ".stacktape" / "pypi" / RELEASE_VERSION / platform_key


def stage_archive(archive_name: str, checksum: str, platform_key: str, staging: Path) -> None:
    """Downloads a release archive, checks it and unpacks it into `staging`, which then is a complete installation."""
    archive_path = staging / f".download-{archive_name}"
    actual = download(f"{RELEASES_URL}/{RELEASE_VERSION}/{archive_name}", archive_path)
    if actual != checksum:
        raise LauncherError(f"{archive_name} didn't match its checksum, so nothing was installed. Run the command again.")
    try:
        extract(archive_path, staging)
        archive_path.unlink()
        make_executable(staging)
        (staging / INSTALL_MARKER_FILE_NAME).write_text(
            json.dumps(
                {
                    "version": RELEASE_VERSION,
                    "platformKey": platform_key,
                    "installedAt": datetime.now(timezone.utc).isoformat(),
                },
                indent=2,
            ),
            encoding="utf-8",
        )
    except Exception as error:
        raise UnusableArchiveError(f"Couldn't unpack {archive_name} ({error}).") from error
    if not is_install_complete(staging, platform_key):
        raise UnusableArchiveError(f"The {archive_name} archive was incomplete. Run the command again.")


def install(directory: Path, platform_key: str) -> None:
    checksums = release_checksums()
    fallback = ARCHIVES[platform_key]
    if fallback not in checksums:
        raise LauncherError(f"{CHECKSUMS_FILE_NAME} has no checksum for {fallback}, so nothing was installed.")
    preferred = archive_name_for(platform_key)
    archive_names = [preferred, fallback] if preferred != fallback and preferred in checksums else [fallback]
    directory.parent.mkdir(parents=True, exist_ok=True)
    info(f"Installing Stacktape CLI {RELEASE_VERSION} for {platform_key}...")
    for archive_name in archive_names:
        # Unpack beside the final directory and rename it into place, so a concurrent or interrupted run never sees a
        # half-installed release. Each archive gets a directory of its own.
        staging = Path(tempfile.mkdtemp(prefix=f".{RELEASE_VERSION}-", dir=directory.parent))
        try:
            stage_archive(archive_name, checksums[archive_name], platform_key, staging)
            # The lock keeps a run from deleting an incomplete directory that another run has just replaced with a
            # complete installation.
            with install_lock(directory):
                if not is_install_complete(directory, platform_key):
                    if directory.exists():
                        shutil.rmtree(directory)
                    os.replace(staging, directory)
            break
        except UnusableArchiveError as error:
            if archive_name == fallback:
                raise
            info(f"{error} Trying {fallback} instead.")
        finally:
            shutil.rmtree(staging, ignore_errors=True)
    info(f"Installed Stacktape CLI {RELEASE_VERSION}.")


@contextmanager
def install_lock(directory: Path) -> Iterator[None]:
    lock = directory.with_name(f"{directory.name}.lock")
    deadline = time.monotonic() + LOCK_WAIT_SECONDS
    while True:
        try:
            lock.mkdir()
            break
        except FileExistsError:
            try:
                if time.time() - lock.stat().st_mtime > STALE_LOCK_SECONDS:
                    lock.rmdir()
                    continue
            except OSError:
                continue  # The holder released it between the two calls.
            if time.monotonic() > deadline:
                raise LauncherError(f"Another install didn't finish in time. If none is running, delete {lock} and run it again.")
            time.sleep(0.2)
    try:
        yield
    finally:
        try:
            lock.rmdir()
        except OSError:
            pass


def ensure_binary() -> Path:
    platform_key = current_platform_key()
    directory = install_directory(platform_key)
    if not is_install_complete(directory, platform_key):
        install(directory, platform_key)
    return directory / binary_name()


def run(binary: Path, args: List[str]) -> int:
    if sys.platform != "win32":
        # The CLI replaces this process, so signals and the exit status reach it directly.
        os.execv(str(binary), [str(binary), *args])
    # Windows has no exec: wait for the CLI, which receives Ctrl+C from the console itself.
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    return subprocess.call([str(binary), *args])


def main() -> None:
    try:
        binary = ensure_binary()
    except LauncherError as error:
        info(f"Couldn't start Stacktape: {error}")
        sys.exit(1)
    except OSError as error:
        info(f"Couldn't install Stacktape CLI {RELEASE_VERSION}: {error}")
        sys.exit(1)
    try:
        sys.exit(run(binary, sys.argv[1:]))
    except OSError as error:
        info(f"Couldn't run Stacktape at {binary}: {error}")
        sys.exit(1)
