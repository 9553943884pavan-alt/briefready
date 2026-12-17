import os
from collections.abc import Awaitable, Callable

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException
from starlette.responses import Response

from .errors import AnalysisError
from .provider import extract, groq_lifespan
from .schemas import (
    AnalysisRequest,
    AnalysisResponse,
    ErrorResponse,
    HealthResponse,
    ReconcileRequest,
    ReconcileResponse,
)
from .validation import validate_analysis, validate_reply

MAX_BODY_BYTES = 64 * 1024
MAX_TEXT_CHARACTERS = 8000
DEFAULT_FRONTEND_ORIGINS = "http://localhost:5173,http://127.0.0.1:5173"
ERROR_RESPONSES = {
    status: {"model": ErrorResponse} for status in (400, 413, 422, 429, 502, 503, 504)
}

app = FastAPI(title="BriefReady API", version="0.1.0", lifespan=groq_lifespan)


@app.middleware("http")
async def normalize_body_limit_error(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    response = await call_next(request)
    # The receive-side body limit can emit 413 directly, bypassing handlers.
    if response.status_code == 413:
        response = error_response(
            AnalysisError(413, "INPUT_TOO_LARGE", "The request is larger than 64 KiB.")
        )
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; "
        "object-src blob:; "
        "script-src 'self' https://apis.google.com; style-src 'self' 'unsafe-inline'; "
        "font-src 'self'; img-src 'self' data: https:; "
        "connect-src 'self' blob: https://identitytoolkit.googleapis.com "
        "https://securetoken.googleapis.com https://firestore.googleapis.com; "
        "frame-src 'self' blob: https://briefready-19.firebaseapp.com https://apis.google.com"
    )
    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        origin.strip()
        for origin in os.getenv(
            "BRIEFREADY_FRONTEND_ORIGINS", DEFAULT_FRONTEND_ORIGINS
        ).split(",")
        if origin.strip() and origin.strip() != "*"
    ],
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


def error_response(error: AnalysisError) -> JSONResponse:
    delay = error.details.retryAfterSeconds
    return JSONResponse(
        status_code=error.status,
        content=ErrorResponse(error=error.details).model_dump(exclude_none=True),
        headers={"Retry-After": str(delay)} if delay is not None else None,
    )


@app.exception_handler(AnalysisError)
async def analysis_error(_request: Request, error: AnalysisError) -> JSONResponse:
    return error_response(error)


@app.exception_handler(RequestValidationError)
@app.exception_handler(400)
async def invalid_body(
    request: Request, _error: HTTPException | RequestValidationError
) -> JSONResponse:
    message = (
        "Check the reply and its project context. Use 1 to 2,000 characters for the reply."
        if request.url.path == "/reconcile"
        else "Send a JSON object with requestText."
    )
    return error_response(AnalysisError(400, "INVALID_INPUT", message))


@app.get("/health")
async def health() -> HealthResponse:
    return HealthResponse()


@app.post("/analyze", max_body_size=MAX_BODY_BYTES, responses=ERROR_RESPONSES)
async def analyze(payload: AnalysisRequest, request: Request) -> AnalysisResponse:
    source = payload.requestText
    if not source.strip():
        raise AnalysisError(422, "EMPTY_INPUT", "Enter a request to analyze.")
    if len(source) > MAX_TEXT_CHARACTERS:
        raise AnalysisError(422, "TEXT_TOO_LONG", "Use 8,000 characters or fewer.")
    try:
        source.encode("utf-8")
    except UnicodeEncodeError:
        raise AnalysisError(
            400, "INVALID_INPUT", "The request contains invalid Unicode."
        ) from None

    output, limited = await run_analysis(request, payload)
    return validate_analysis(
        source, output, token_limit_reached=limited, language=payload.outputLanguage
    )


@app.post("/reconcile", max_body_size=MAX_BODY_BYTES, responses=ERROR_RESPONSES)
async def reconcile(payload: ReconcileRequest, request: Request) -> ReconcileResponse:
    if len({item.itemId for item in payload.targets}) != len(payload.targets):
        raise AnalysisError(400, "INVALID_INPUT", "A project item was repeated.")
    size = len(payload.reply.text) + sum(
        len(item.description) + sum(map(len, item.quotes)) for item in payload.targets
    )
    if size > 12_000:
        raise AnalysisError(
            422, "TEXT_TOO_LONG", "The reply and context exceed 12,000 characters."
        )
    output, limited = await run_analysis(request, payload)
    return validate_reply(payload, output, token_limit_reached=limited)


async def run_analysis(
    request: Request, payload: AnalysisRequest | ReconcileRequest
) -> tuple[str, bool]:
    gate = request.app.state.demo_gate
    retry_after = await gate.acquire(
        request.client.host
        if request.client and os.getenv("BRIEFREADY_DIRECT_PEERS") == "1"
        else None
    )
    if retry_after is not None:
        raise AnalysisError(
            429,
            "DEMO_BUSY",
            "The public demo is busy. Try again shortly.",
            retryable=True,
            retry_after=retry_after,
        )
    try:
        return await extract(getattr(request.app.state, "groq", None), payload)
    finally:
        await gate.release()
