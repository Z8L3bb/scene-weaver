"""Select the same supported Node runtime for startup and local checks."""
import os
from pathlib import Path
import re
import shutil
import subprocess


def _supported(binary):
    try:
        result = subprocess.run([str(binary), "-p", "process.versions.node"],
                                capture_output=True, text=True, timeout=5)
        return result.returncode == 0 and int(result.stdout.strip().split(".")[0]) >= 18
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return False


def node_environment(environ=None):
    env = dict(os.environ if environ is None else environ)
    current = shutil.which("node", path=env.get("PATH", ""))
    if current and _supported(current) and shutil.which("npm", path=env.get("PATH", "")):
        return env
    nvm = Path(env.get("NVM_DIR") or str(Path(env.get("HOME", str(Path.home()))) / ".nvm"))
    versions = []
    for folder in (nvm / "versions/node").glob("v*"):
        match = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", folder.name)
        if match:
            versions.append((tuple(map(int, match.groups())), folder / "bin"))
    for _, directory in sorted(versions, reverse=True):
        if (directory / "npm").is_file() and _supported(directory / "node"):
            env["PATH"] = str(directory) + os.pathsep + env.get("PATH", "")
            return env
    raise RuntimeError("需要 Node 18 或更新版本及 npm；请安装后重试，或将 nvm 的 bin 目录加入 PATH。")


if __name__ == "__main__":
    try:
        print(node_environment()["PATH"])
    except RuntimeError as error:
        raise SystemExit(str(error))
