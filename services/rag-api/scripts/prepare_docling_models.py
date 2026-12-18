"""Prepare the persistent Docling artifacts used by the RAG API."""

from app.docling_models import (
    DoclingModelPrepareError,
    format_readiness,
    prepare_docling_models,
)


def main() -> int:
    try:
        readiness = prepare_docling_models()
    except DoclingModelPrepareError as error:
        print("DOCLING_MODEL_PREPARE_FAILED")
        print(f"errorType={type(error.__cause__ or error).__name__}")
        print(f"failedFamily={error.failed_family}")
        print(f"sanitizedReason={error.sanitized_reason}")
        return 1
    print(format_readiness(readiness))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
