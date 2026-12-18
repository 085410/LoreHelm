"""Check Docling model readiness without downloading or modifying artifacts."""

import os

# Defense in depth: even an accidental downstream Hugging Face import must stay local.
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"

from app.docling_models import check_docling_models, format_readiness


def main() -> int:
    readiness = check_docling_models()
    print(format_readiness(readiness))
    return 0 if readiness.ready else 1


if __name__ == "__main__":
    raise SystemExit(main())
