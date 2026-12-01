"""Fixed Linux stdio bootstrap. No shell, network, devices, or task cleanup."""
import json
import os
from pathlib import Path
import stat
import sys

def main():
    import fcntl
    # Arguments come only from the already validated Node launcher.
    if sys.platform != "linux" or len(sys.argv) != 8:
        raise ValueError("ASCEND_STDIO_LOCK_CONFIG")
    worker_root, node, serve, config, config_digest, inspection, inspection_digest = sys.argv[1:]
    root = Path(worker_root)
    if not root.is_absolute() or root.resolve(strict=True) != root or root.is_symlink():
        raise ValueError("ASCEND_STDIO_LOCK_CONFIG")
    info = root.stat()
    if info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("ASCEND_STDIO_LOCK_CONFIG")
    lock = root / "stdio.lock"
    fd = os.open(lock, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("ASCEND_STDIO_LOCK_CONFIG")
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise ValueError("ASCEND_STDIO_BUSY") from None
    # Locks survive exec; the inherited fd is verified through Linux fdinfo.
    os.set_inheritable(fd, True)
    env = dict(os.environ, OPERATOR_ASCEND_STDIO_LOCK_FD=str(fd))
    os.execve(node, [node, serve, "--stdio", config, config_digest, inspection, inspection_digest], env)

if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        code = str(error) if str(error).startswith("ASCEND_") else "ASCEND_STDIO_LOCK_FAILED"
        sys.stderr.write(json.dumps({"code": code[:128]}) + "\n")
        sys.exit(1)
