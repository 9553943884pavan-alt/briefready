import re
from collections import Counter

from pydantic import ValidationError

from .errors import InvalidStructuredResponse
from .provider import GROQ_MODEL
from .schemas import (
    AnalysisResponse,
    Evidence,
    Item,
    ModelEnvelopeCandidate,
    ModelEvidence,
    ModelItemCandidate,
    ModelQuestion,
    Question,
    Span,
    View,
    ViewRow,
)

MAX_QUESTIONS = 5
COUNT_WORDS = {
    word: count
    for count, word in enumerate(
        (
            "zero",
            "one",
            "two",
            "three",
            "four",
            "five",
            "six",
            "seven",
            "eight",
            "nine",
            "ten",
        )
    )
}
COUNT_TOKEN = rf"[0-9]{{1,6}}|{'|'.join(COUNT_WORDS)}"
PAGE_COUNT = re.compile(rf"\b({COUNT_TOKEN})[ -]+pages?\b", re.IGNORECASE)
PAGE_LIST_INTRO = re.compile(
    rf"\b(?:(?<![0-9.,])(?:{COUNT_TOKEN})[ -]+page[ \t]+(?:website|site)"
    r"[ \t]+(?:with|including|containing)|"
    rf"(?:website|site)[ \t]+(?:with|of)[ \t]+(?:{COUNT_TOKEN})"
    r"[ \t]+pages?[ \t]*(?:including|:))[ \t]+",
    re.IGNORECASE,
)
PAGE_NAME_SEPARATOR = re.compile(
    r",[ \t]*(?:and[ \t]+)?|[ \t]+(?:and|&)[ \t]+", re.IGNORECASE
)
PAGE_WORD = re.compile(r"\b(?:web)?pages?\b", re.IGNORECASE)
PAGE_NAME_SUFFIX = re.compile(r"[ \t]+pages?$", re.IGNORECASE)
PAGE_OR_SITE = re.compile(r"\b(?:pages?|(?:web)?sites?)\b", re.IGNORECASE)
OPEN_PAGE_CUE = re.compile(
    r"\b(?:which|what|name[ds]?|naming|identit(?:y|ies)|list|remain\w*|other|additional|"
    r"missing|unnamed|unspecified|another|last|final|titles?|first|second|third|fourth|fifth|sixth|seventh|"
    r"eighth|ninth|tenth|[0-9]+(?:st|nd|rd|th))\b",
    re.IGNORECASE,
)
QUALIFIED_TOTAL = re.compile(
    r"\b(?:or|at least|at most|up to|minimum|maximum|roughly|about)\b", re.IGNORECASE
)
NEGATION = re.compile(
    r"\b(?:no|not|never|without|exclude[sd]?|omit(?:ted)?|skip(?:ped)?|cannot|can['’]t|don['’]t)\b",
    re.IGNORECASE,
)
CONDITION = re.compile(
    r"\b(?:if|unless|provided that|subject to|only after|depends on)\b",
    re.IGNORECASE,
)
CLAUSE_BOUNDARY = re.compile(r"[.!?;\r\n]")


def locate_evidence(source: str, raw_evidence: object) -> Evidence:
    evidence = ModelEvidence.model_validate(raw_evidence)
    start = -1
    for _ in range(evidence.occurrence + 1):
        # Advancing one code point preserves overlapping literal matches.
        start = source.find(evidence.quote, start + 1)
        if start == -1:
            raise ValueError("Evidence occurrence is absent")
    end = start + len(evidence.quote)
    if source[start:end] != evidence.quote:
        raise ValueError("Evidence does not match its source slice")
    return Evidence(
        quote=evidence.quote,
        occurrence=evidence.occurrence,
        span=Span(start=start, end=end),
    )


def page_counts(text: str) -> set[int]:
    counts = set()
    for match in PAGE_COUNT.finditer(text):
        value = match.group(1).lower()
        counts.add(COUNT_WORDS[value] if value in COUNT_WORDS else int(value))
    return counts


def all_names_have_page_records(
    source: str, start: int, end: int, names: list[str], items: list[Item]
) -> bool:
    page_evidence = [
        (item.itemId, evidence)
        for item in items
        if item.status == "Confirmed"
        and item.category in {"deliverable", "feature"}
        and PAGE_WORD.search(item.description)
        for evidence in item.evidence
        if not PAGE_COUNT.search(evidence.quote)
    ]
    if any(
        not (start <= entry.span.start < entry.span.end <= end)
        for _, entry in page_evidence
    ):
        return False
    by_position = {
        (entry.span.start, PAGE_NAME_SUFFIX.sub("", entry.quote.strip())): item_id
        for item_id, entry in page_evidence
    }
    cursor = start
    matched_ids: set[str] = set()
    for name in names:
        position = source.find(name, cursor, end)
        item_id = by_position.get((position, name))
        if item_id is None or item_id in matched_ids:
            return False
        matched_ids.add(item_id)
        cursor = position + len(name)
    return True


def add_incomplete_page_list_gap(
    source: str, items: list[Item], questions: list[Question]
) -> None:
    totals = list(PAGE_COUNT.finditer(source))
    intro = PAGE_LIST_INTRO.search(source)
    if (
        len(totals) != 1
        or intro is None
        or not intro.start() <= totals[0].start() < intro.end()
    ):
        return
    total_match = totals[0]
    value = total_match.group(1).lower()
    total = COUNT_WORDS[value] if value in COUNT_WORDS else int(value)
    left = CLAUSE_BOUNDARY.split(source[: intro.start()])[-1]
    enumeration = CLAUSE_BOUNDARY.split(source[intro.end() :], maxsplit=1)[0]
    end = intro.end() + len(enumeration)
    clause = left + intro.group() + enumeration
    if (
        CONDITION.search(clause)
        or NEGATION.search(clause)
        or QUALIFIED_TOTAL.search(left + intro.group())
    ):
        return
    if PAGE_OR_SITE.search(source[: intro.start()]) or PAGE_OR_SITE.search(
        source[end:]
    ):
        return
    if not any(
        item.status == "Confirmed"
        and item.category == "deliverable"
        and any(
            entry.span.start <= total_match.start()
            and total_match.end() <= entry.span.end
            for entry in item.evidence
        )
        for item in items
    ):
        return

    names = [
        PAGE_NAME_SUFFIX.sub("", entry.strip())
        for entry in PAGE_NAME_SEPARATOR.split(enumeration)
    ]
    if (
        not all(names)
        or not 2 <= len(names) < total
        or len({name.casefold() for name in names}) != len(names)
    ):
        return
    if not all_names_have_page_records(source, intro.end(), end, names, items):
        return
    unresolved_text = [item.description for item in items if item.status != "Confirmed"]
    unresolved_text.extend(question.text for question in questions)
    if any(
        PAGE_WORD.search(text) and OPEN_PAGE_CUE.search(text)
        for text in unresolved_text
    ):
        return

    item_id = f"i{len(items) + 1}"
    remaining = "page" if total - len(names) == 1 else "pages"
    impact = "The stated page total exceeds the number of pages named in the list."
    items.append(
        Item(
            itemId=item_id,
            description=f"Identity of the remaining {remaining}",
            category="deliverable",
            status="Missing",
            evidence=[],
            impact=impact,
        )
    )
    if len(questions) < MAX_QUESTIONS:
        order = len(questions) + 1
        questions.append(
            Question(
                questionId=f"q{order}",
                text=f"What should the remaining {remaining} be?",
                itemIds=[item_id],
                impactArea="deliverable",
                impactReason=impact,
                order=order,
            )
        )


def review_qualifiers(source: str, item: Item, warnings: list[str]) -> None:
    if item.status != "Confirmed":
        return
    quotes = "\n".join(evidence.quote for evidence in item.evidence)
    # A short quote can omit a condition or exclusion elsewhere in its clause.
    contexts = []
    for evidence in item.evidence:
        start, end = evidence.span.start, evidence.span.end
        prefix = CLAUSE_BOUNDARY.split(source[max(0, start - 100) : start])[-1]
        suffix = ""
        if not CLAUSE_BOUNDARY.fullmatch(evidence.quote[-1]):
            suffix = CLAUSE_BOUNDARY.split(source[end : end + 100], maxsplit=1)[0]
        contexts.append(prefix + evidence.quote + suffix)
    context = "\n".join(contexts)
    quoted_counts = page_counts(quotes)
    description_counts = page_counts(item.description)
    if len(quoted_counts) > 1 or (
        quoted_counts
        and description_counts
        and not description_counts.issubset(quoted_counts)
    ):
        item.status = "Unclear"
        warnings.append(
            f"{item.itemId} needs review because its page count or precedence is uncertain."
        )
    elif NEGATION.search(context) and not NEGATION.search(item.description):
        item.status = "Unclear"
        warnings.append(
            f"{item.itemId} needs review because its wording may omit an exclusion."
        )
    elif CONDITION.search(context) and not CONDITION.search(item.description):
        item.status = "Unclear"
        warnings.append(
            f"{item.itemId} needs review because its wording may omit a condition."
        )


def validate_items(
    source: str, raw_items: list[object], warnings: list[str]
) -> tuple[dict[int, Item], dict[int, list[int]]]:
    candidates = []
    for index, raw_item in enumerate(raw_items, start=1):
        try:
            candidates.append((index, ModelItemCandidate.model_validate(raw_item)))
        except ValidationError:
            warnings.append(
                f"Proposed item {index} was omitted because its fields were invalid."
            )

    ref_counts = Counter(candidate.ref for _, candidate in candidates)
    items: dict[int, Item] = {}
    conflicts: dict[int, list[int]] = {}
    for index, candidate in candidates:
        if ref_counts[candidate.ref] > 1:
            warnings.append(
                f"Proposed item {index} was omitted because its reference was duplicated."
            )
            continue
        item = Item(
            itemId=f"i{len(items) + 1}",
            description=candidate.description,
            category=candidate.category,
            status=candidate.status,
            evidence=[],
            impact=candidate.impact,
        )
        try:
            if (candidate.status == "Missing") == bool(candidate.evidence):
                raise ValueError("Evidence does not correspond to the proposed status")
            item.evidence = [
                locate_evidence(source, quote) for quote in candidate.evidence
            ]
        except ValueError:
            item.reviewState = "Evidence error"
            if item.status == "Missing":
                warnings.append(
                    f"{item.itemId} needs review because a quote was removed from a proposed missing decision."
                )
            else:
                item.status = "Unclear"
                warnings.append(
                    f"{item.itemId} needs review because its source evidence could not be verified."
                )
        review_qualifiers(source, item, warnings)
        items[candidate.ref] = item
        conflicts[candidate.ref] = candidate.conflictsWithRefs
    return items, conflicts


def validate_conflicts(
    items: dict[int, Item], conflicts: dict[int, list[int]], warnings: list[str]
) -> None:
    def link(first: Item, second: Item) -> None:
        if second.itemId not in first.conflictsWith:
            first.conflictsWith.append(second.itemId)
            second.conflictsWith.append(first.itemId)
        first.status = second.status = "Unclear"

    for ref, targets in conflicts.items():
        item = items[ref]
        for target_ref in dict.fromkeys(targets):
            target = items.get(target_ref)
            if (
                target is None
                or target_ref == ref
                or not item.evidence
                or not target.evidence
            ):
                warnings.append(
                    f"An invalid conflict link for {item.itemId} was removed."
                )
                if item.status == "Confirmed":
                    item.status = "Unclear"
                continue
            link(item, target)


def validate_questions(
    raw_questions: list[object], items: dict[int, Item], warnings: list[str]
) -> list[Question]:
    seen_text: set[str] = set()
    questions: list[Question] = []
    for index, raw_question in enumerate(raw_questions, start=1):
        if len(questions) == MAX_QUESTIONS:
            warnings.append(
                "Extra clarification questions were omitted to keep the first five."
            )
            break
        try:
            proposed = ModelQuestion.model_validate(raw_question)
        except ValidationError:
            warnings.append(
                f"Proposed question {index} was omitted because its fields were invalid."
            )
            continue
        normalized = " ".join(proposed.text.casefold().split())
        if normalized in seen_text:
            warnings.append(
                f"Proposed question {index} was omitted because it was duplicated."
            )
            continue
        linked_items = [items.get(ref) for ref in dict.fromkeys(proposed.itemRefs)]
        unresolved_ids = [
            item.itemId
            for item in linked_items
            if item is not None
            and item.status != "Confirmed"
            and item.reviewState != "Evidence error"
        ]
        if not unresolved_ids or len(unresolved_ids) != len(linked_items):
            warnings.append(
                f"Proposed question {index} was omitted because its scope links were invalid."
            )
            continue
        seen_text.add(normalized)
        order = len(questions) + 1
        questions.append(
            Question(
                questionId=f"q{order}",
                text=proposed.text,
                itemIds=unresolved_ids,
                impactArea=proposed.impactArea,
                impactReason=proposed.impactReason,
                order=order,
            )
        )
    return questions


def initial_view(items: list[Item]) -> View:
    rows = []
    for item in items:
        if item.reviewState == "Evidence error":
            rows.append(
                ViewRow(itemId=item.itemId, text="To be confirmed", copyEligible=False)
            )
        elif item.status == "Confirmed":
            rows.append(
                ViewRow(itemId=item.itemId, text=item.description, copyEligible=False)
            )
        else:
            rows.append(
                ViewRow(
                    itemId=item.itemId,
                    text=f"{item.description}: To be confirmed",
                    copyEligible=True,
                )
            )
    return View(rows=rows)


def validate_analysis(source: str, model_output: str) -> AnalysisResponse:
    try:
        envelope = ModelEnvelopeCandidate.model_validate_json(model_output)
    except ValidationError:
        raise InvalidStructuredResponse() from None

    warnings: list[str] = []
    items, conflicts = validate_items(source, envelope.items, warnings)
    if envelope.items and not items:
        raise InvalidStructuredResponse()
    validate_conflicts(items, conflicts, warnings)
    questions = validate_questions(envelope.questions, items, warnings)
    item_list = list(items.values())
    add_incomplete_page_list_gap(source, item_list, questions)
    return AnalysisResponse(
        analysisStatus="partial" if warnings else "complete",
        modelUsed=GROQ_MODEL,
        sourceText=source,
        items=item_list,
        questions=questions,
        brief=initial_view(item_list),
        checklist=initial_view(item_list),
        validationWarnings=warnings,
    )
