"""Populate a reusable download cache from the RAG dependency lock."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
from pathlib import Path
import re
import time
from urllib.parse import urlsplit
from urllib.request import urlopen


def verify(path, expected):
    if not path.is_file():
        return False
    with path.open("rb") as artifact:
        return hashlib.file_digest(artifact, "sha256").hexdigest() == expected


def fetch(artifact, cache):
    url, digest = artifact
    name = Path(urlsplit(url).path).name
    final = cache / name
    temporary = final.with_name(f"{name}.partial")
    if verify(final, digest):
        return

    for attempt in range(3):
        try:
            with urlopen(url, timeout=45) as response, temporary.open("wb") as output:
                if urlsplit(response.url).netloc != "files.pythonhosted.org":
                    raise ValueError("artifact redirected outside PyPI")
                while chunk := response.read(1024 * 1024):
                    output.write(chunk)
            if not verify(temporary, digest):
                raise ValueError("SHA-256 does not match the lock")
            temporary.replace(final)
            print(f"Verified {name}", flush=True)
            return
        except (OSError, ValueError) as error:
            if attempt == 2:
                raise RuntimeError(f"{name}: {error}") from error
            time.sleep(2 ** attempt)
        finally:
            temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("lock", type=Path)
    parser.add_argument("cache", type=Path)
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)

    artifacts = []
    for line in args.lock.read_text().splitlines():
        if not line or line.startswith("#"):
            continue
        match = re.fullmatch(
            r"[^ ]+ --hash=sha256:([a-f0-9]{64}) # (https://files\.pythonhosted\.org/packages/[^ ]+)",
            line,
        )
        if not match:
            parser.error(f"invalid artifact entry: {line}")
        artifacts.append((match[2], match[1]))

    with ThreadPoolExecutor(max_workers=args.workers) as executor:
        results = [executor.submit(fetch, artifact, args.cache) for artifact in artifacts]
        for result in results:
            result.result()
    print(f"{len(artifacts)} cache artifacts verified", flush=True)


if __name__ == "__main__":
    main()
