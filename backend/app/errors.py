from .schemas import ErrorDetails


class AnalysisError(Exception):
    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        *,
        retryable: bool = False,
        retry_after: int | None = None,
    ) -> None:
        super().__init__(code)
        self.status = status
        self.details = ErrorDetails(
            code=code,
            message=message,
            retryable=retryable,
            retryAfterSeconds=retry_after,
        )


class InvalidStructuredResponse(AnalysisError):
    def __init__(self) -> None:
        super().__init__(
            502,
            "INVALID_STRUCTURED_RESPONSE",
            "The analysis service returned an incomplete or invalid result.",
            retryable=True,
        )
