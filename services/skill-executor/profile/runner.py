"""Trusted image supervisor. Never copied into the writable task directory."""
import base64
import hashlib
import json
import os
import selectors
import signal
import stat
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

SUPPORTED_OUTPUT_EXTENSIONS = ('.docx', '.pdf', '.xlsx', '.pptx')


def clean_processes():
    try:
        os.kill(-1, signal.SIGKILL)
    except ProcessLookupError:
        pass


def child_identity():
    os.setsid()
    os.setgroups([])
    os.setgid(65532)
    os.setuid(65532)


def collect(paths):
    files, failures = [], []
    root = Path('/workspace/output')
    total = 0
    for name in paths:
        try:
            if root.is_symlink() or not root.is_dir():
                raise ValueError('OUTPUT_ROOT_INVALID')
            parts = Path(name).parts
            if not parts or any(p in ('.', '..') for p in parts) or any(c in name for c in ('\\', ':', '\x00')) or Path(name).is_absolute() or not name.endswith(SUPPORTED_OUTPUT_EXTENSIONS):
                raise ValueError('OUTPUT_PATH_INVALID')
            path = root
            for part in parts:
                path = path / part
                if path.is_symlink():
                    raise ValueError('OUTPUT_LINK_REJECTED')
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            try:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 10 * 1024 * 1024:
                    raise ValueError('OUTPUT_SIZE_OR_TYPE_INVALID')
                with os.fdopen(fd, 'rb', closefd=False) as stream:
                    data = stream.read(10 * 1024 * 1024 + 1)
            finally:
                os.close(fd)
            total += len(data)
            if len(data) != info.st_size or total > 20 * 1024 * 1024:
                raise ValueError('OUTPUT_LIMIT')
            files.append({'path': name, 'bytes': base64.b64encode(data).decode(), 'sha256': hashlib.sha256(data).hexdigest()})
        except (OSError, ValueError) as error:
            failures.append(name + ':' + (str(error) if isinstance(error, ValueError) else 'OUTPUT_UNAVAILABLE'))
    return files, failures


def main():
    if os.geteuid() != 0 or not Path('/opt/lorehelm/profile.json').is_file() or Path('/proc/1/comm').read_text().strip() != 'sleep':
        raise PermissionError('SUPERVISOR_ONLY')
    request = json.load(sys.stdin)
    clean_processes()
    if Path('/workspace/output').is_symlink():
        raise ValueError('OUTPUT_ROOT_INVALID')
    Path('/workspace/output').mkdir(exist_ok=True)
    os.chmod('/workspace/output', 0o777)
    code = request['code']
    env = {'PATH': '/usr/local/bin:/usr/bin:/bin', 'HOME': '/tmp', 'LANG': 'C.UTF-8', 'MPLBACKEND': 'Agg', 'MPLCONFIGDIR': '/tmp/matplotlib', 'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONIOENCODING': 'utf-8', 'OPENBLAS_NUM_THREADS': '1', 'OMP_NUM_THREADS': '1', 'MKL_NUM_THREADS': '1', 'NUMEXPR_NUM_THREADS': '1'}
    child = subprocess.Popen(['/usr/local/bin/python', '-I', '-u', '-c', code], cwd='/workspace', env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, preexec_fn=child_identity)
    started_at = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
    output = {'stdout': bytearray(), 'stderr': bytearray()}
    poll = selectors.DefaultSelector()
    for stream, kind in [(child.stdout, 'stdout'), (child.stderr, 'stderr')]:
        os.set_blocking(stream.fileno(), False)
        poll.register(stream, selectors.EVENT_READ, kind)
    truncated = False
    deadline = time.monotonic() + 90
    timed_out = False
    while poll.get_map():
        if time.monotonic() > deadline:
            timed_out = True
            child.kill()
            clean_processes()
            break
        for key, _ in poll.select(0.1):
            chunk = os.read(key.fileobj.fileno(), 8192)
            if not chunk:
                poll.unregister(key.fileobj)
                continue
            dest = output[key.data]
            capacity = max(0, 16000 - len(dest))
            dest.extend(chunk[:capacity])
            truncated = truncated or len(chunk) > capacity
    try:
        child.wait(timeout=max(0.1, deadline - time.monotonic()))
    except subprocess.TimeoutExpired:
        timed_out = True
        child.kill()
        clean_processes()
        child.wait(timeout=5)
    clean_processes()
    files, failures = collect(request.get('outputs', []))
    print(json.dumps({'startedAt': started_at, 'finishedAt': datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'), 'exitCode': 124 if timed_out else child.returncode, 'stdout': output['stdout'].decode('utf-8', 'replace'), 'stderr': 'EXECUTION_TIMEOUT' if timed_out else output['stderr'].decode('utf-8', 'replace'), 'truncated': truncated, 'files': files, 'failures': failures}, ensure_ascii=True))


if __name__ == '__main__':
    main()
