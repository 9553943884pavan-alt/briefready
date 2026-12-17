from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

Category = Literal[
    "deliverable",
    "feature",
    "constraint",
    "date",
    "responsibility",
    "acceptance",
    "other",
]
ImpactArea = Literal[
    "deliverable", "responsibility", "scope", "schedule", "acceptance", "other"
]
Status = Literal["Confirmed", "Unclear", "Missing"]
OutputLanguage = Literal["en", "hi", "hi-Latn"]


def require_visible_text(value: str) -> str:
    if not value.strip():
        raise ValueError("Text must contain a non-whitespace character")
    return value


ProposalText = Annotated[
    str, Field(max_length=400), AfterValidator(require_visible_text)
]
ModelRef = Annotated[int, Field(ge=1)]


class StrictRecord(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", hide_input_in_errors=True)


class AnalysisRequest(StrictRecord):
    requestText: str
    outputLanguage: OutputLanguage = "en"


class ModelEvidence(StrictRecord):
    quote: Annotated[
        str, Field(min_length=1, max_length=8000), AfterValidator(require_visible_text)
    ]
    occurrence: Annotated[int, Field(ge=0)]


class ModelItemCandidate(StrictRecord):
    ref: ModelRef
    description: ProposalText
    category: Category
    status: Status
    evidence: list[object]
    conflictsWithRefs: list[ModelRef]
    impact: ProposalText | None


class ModelItem(ModelItemCandidate):
    evidence: list[ModelEvidence]


class ModelQuestion(StrictRecord):
    text: ProposalText
    itemRefs: list[ModelRef]
    impactArea: ImpactArea
    impactReason: ProposalText


class ModelEnvelopeCandidate(StrictRecord):
    # Parse each collection entry independently to preserve valid siblings.
    items: list[object]
    questions: list[object]


class ModelEnvelope(ModelEnvelopeCandidate):
    items: list[ModelItem]
    questions: list[ModelQuestion]


class Span(BaseModel):
    start: int
    end: int


class Evidence(BaseModel):
    messageId: Literal["m0"]
    quote: str
    occurrence: int
    span: Span


class Item(BaseModel):
    itemId: str
    description: str
    category: Category
    status: Status
    origin: Literal["Source"] = "Source"
    reviewState: Literal["Needs review", "Evidence error"] = "Needs review"
    evidence: list[Evidence]
    conflictsWith: list[str] = Field(default_factory=list)
    impact: str | None


class Question(BaseModel):
    questionId: str
    text: str
    itemIds: list[str]
    impactArea: ImpactArea
    impactReason: str
    order: int


class ViewRow(BaseModel):
    itemId: str
    text: str
    copyEligible: bool


class View(BaseModel):
    rows: list[ViewRow]


class AnalysisResponse(BaseModel):
    schemaVersion: Literal[2] = 2
    analysisStatus: Literal["complete", "partial"]
    providerUsed: Literal["groq"] = "groq"
    modelUsed: str
    sourceText: str
    items: list[Item]
    questions: list[Question]
    brief: View
    checklist: View
    validationWarnings: list[str]


ReplyId = Annotated[str, Field(pattern=r"^m[1-8]$")]


class Reply(StrictRecord):
    messageId: ReplyId
    text: Annotated[str, Field(max_length=2000), AfterValidator(require_visible_text)]


class Target(StrictRecord):
    itemId: Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")]
    description: ProposalText
    category: Category
    status: Status
    quotes: list[Annotated[str, AfterValidator(require_visible_text)]]


class ReconcileRequest(StrictRecord):
    outputLanguage: OutputLanguage = "en"
    operationId: Annotated[str, Field(pattern=r"^[0-9-]{1,64}$")]
    baseRevision: Annotated[int, Field(ge=0)]
    reply: Reply
    targets: Annotated[list[Target], Field(max_length=24)]


class ModelProposal(StrictRecord):
    targetItemId: str | None
    relation: Literal[
        "answer", "partial", "unanswered", "new", "correction", "conflict", "unrelated"
    ]
    description: ProposalText
    category: Category
    impact: ProposalText
    evidence: ModelEvidence


class ModelReplyCandidate(StrictRecord):
    proposals: Annotated[list[object], Field(max_length=12)]


class ModelReply(StrictRecord):
    proposals: list[ModelProposal]


class ReplyEvidence(ModelEvidence):
    messageId: ReplyId
    span: Span


class Proposal(ModelProposal):
    evidence: ReplyEvidence


class ReconcileResponse(BaseModel):
    operationId: str
    baseRevision: int
    replyMessageId: ReplyId
    analysisStatus: Literal["complete", "partial"]
    validationWarnings: list[str]
    proposals: list[Proposal]


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"


class ErrorDetails(BaseModel):
    code: str
    message: str
    retryable: bool
    retryAfterSeconds: int | None = None


class ErrorResponse(BaseModel):
    error: ErrorDetails
