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


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"


class ErrorDetails(BaseModel):
    code: str
    message: str
    retryable: bool
    retryAfterSeconds: int | None = None


class ErrorResponse(BaseModel):
    error: ErrorDetails
