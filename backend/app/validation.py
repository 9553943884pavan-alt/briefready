import re
from collections import Counter
from itertools import combinations

from pydantic import ValidationError

from .errors import InvalidStructuredResponse
from .page_scope import (
    CLAUSE_BOUNDARY,
    CONDITION,
    CORRECTION,
    COUNT_TOKEN,
    NEGATION,
    PAGE_COUNT,
    QUALIFIED_TOTAL,
    SITE_MODIFIERS,
    PageTotal,
    count_value,
    follows_condition_heading,
    group_page_total_proposals,
    page_counts,
    qualified_page_total,
    qualifier_context,
)
from .provider import GROQ_MODEL
from .schemas import (
    AnalysisResponse,
    Evidence,
    Item,
    ModelEnvelopeCandidate,
    ModelEvidence,
    ModelItemCandidate,
    ModelProposal,
    ModelQuestion,
    ModelReplyCandidate,
    OutputLanguage,
    Proposal,
    Question,
    ReconcileRequest,
    ReconcileResponse,
    ReplyEvidence,
    Span,
    Target,
    View,
    ViewRow,
)

MAX_QUESTIONS = 5
HINDI_SITE_REQUEST = re.compile(
    rf"^(?:हमें |hamein )?(?P<total>{COUNT_TOKEN})[ -]+(?:पेज|pages?) (?:की|ki) (?:वेबसाइट|website) (?:चाहिए|chahiye)(?=[:।.!]|$)",
    re.IGNORECASE,
)
PAGE_LIST_INTRO = re.compile(
    rf"\b(?:(?<![0-9.,])(?:{COUNT_TOKEN})[ -]+page[ \t]+(?:website|site)"
    r"[ \t]+(?:with|including|containing)|"
    rf"(?:website|site)[ \t]+(?:with|of)[ \t]+(?:{COUNT_TOKEN})"
    r"[ \t]+pages?[ \t]*(?:including|:))[ \t]+",
    re.IGNORECASE,
)
PAGE_NAME_SEPARATOR = re.compile(
    r",[ \t]*(?:and[ \t]+)?|[ \t]+(?:and|&|और|aur)[ \t]+", re.IGNORECASE
)
PAGE_WORD = re.compile(r"\b(?:(?:web)?pages?|पेज)\b", re.IGNORECASE)
PAGE_NAME_SUFFIX = re.compile(r"[ \t]+pages?$", re.IGNORECASE)
PAGE_OR_SITE = re.compile(r"\b(?:pages?|(?:web)?sites?|पेज|वेबसाइट)\b", re.IGNORECASE)
OPEN_PAGE_CUE = re.compile(
    r"\b(?:which|what|name[ds]?|naming|identit(?:y|ies)|list|remain\w*|other|additional|"
    r"missing|unnamed|unspecified|another|last|final|titles?|first|second|third|fourth|fifth|sixth|seventh|"
    r"eighth|ninth|tenth|[0-9]+(?:st|nd|rd|th)|teesra|tisra|baaki|baki|naam)\b"
    r"|तीसर|बाकी|शेष|नाम|अनिर्दिष्ट",
    re.IGNORECASE,
)
VAGUE_DATE_WORDS = (
    r"asap|soon|as soon as possible|whenever possible|at your earliest convenience"
)
VAGUE_DATE = re.compile(
    r"^(?:(?:(?:i|we)\s+)?(?:need|want)(?:\s+(?:it|this))?(?:\s+(?:done|delivered|launched))?\s+|"
    r"(?:(?:the\s+)?(?:launch|delivery|deadline)\s+(?:is\s+)?))?"
    rf"(?:{VAGUE_DATE_WORDS})$",
    re.IGNORECASE,
)
VAGUE_QUALIFIER = re.compile(
    rf"\b(?:{VAGUE_DATE_WORDS}|{SITE_MODIFIERS})\b",
    re.IGNORECASE,
)
DATE_EVENTS = r"delivery|launch|start|handoff|approval|review|completion"
EVENT_DATE_DECISION = re.compile(
    rf"^(?:when is (?:the )?(?P<when>{DATE_EVENTS})|"
    rf"what is (?:the )?(?:exact |target )?(?P<what>{DATE_EVENTS}) date)$"
)
EVENT_DEADLINE_DECISION = re.compile(
    rf"^(?:when is (?:the )?(?P<when>{DATE_EVENTS}) due|"
    rf"what is (?:the )?(?P<what>{DATE_EVENTS}) deadline)$"
)
GENERAL_DEADLINE = re.compile(
    r"^(?:when (?:is it due|do you need it)|what is (?:the )?(?:due date|deadline))$"
)
REPLACEMENT = re.compile(
    r"\b(?:instead|replace|change|revise|move|switch|supersede|disregard|rather than|ki jagah|ke badle)\b|की जगह|के बजाय|के बदले",
    re.IGNORECASE,
)
EARLY = re.compile(r"\b(?:jaldi|jald|जल्दी|जल्द)(?![\w\u0900-\u0963])", re.IGNORECASE)
BEFORE = re.compile(r"\b(?:before|pehle|pahle|पहले)(?![\w\u0900-\u0963])", re.IGNORECASE)


def uncertain_deadline(context: str, description: str) -> bool:
    return bool(
        (EARLY.search(context) and not any(c.isdecimal() for c in context))
        or (BEFORE.search(context) and not BEFORE.search(description))
    )


def evidence_span(source: str, evidence: ModelEvidence) -> Span:
    start = -1
    for _ in range(evidence.occurrence + 1):
        # Advancing one code point preserves overlapping literal matches.
        start = source.find(evidence.quote, start + 1)
        if start == -1:
            raise ValueError("Evidence occurrence is absent")
    end = start + len(evidence.quote)
    if source[start:end] != evidence.quote:
        raise ValueError("Evidence does not match its source slice")
    return Span(start=start, end=end)


def locate_evidence(source: str, raw_evidence: object) -> Evidence:
    evidence = ModelEvidence.model_validate(raw_evidence)
    return Evidence(
        messageId="m0",
        quote=evidence.quote,
        occurrence=evidence.occurrence,
        span=evidence_span(source, evidence),
    )


def check_reply_target(
    candidate: ModelProposal, targets: dict[str, Target], source: str, span: Span
) -> None:
    context = qualifier_context(source, span.start, span.end, scope_negation=True)
    uncertain = (
        CONDITION.search(context)
        or not page_counts(candidate.description).issubset(
            page_counts(candidate.evidence.quote)
        )
        or (
            NEGATION.search(context)
            and not (
                NEGATION.search(candidate.evidence.quote)
                and NEGATION.search(candidate.description)
            )
        )
        or (
            candidate.category == "date"
            and uncertain_deadline(context, candidate.description)
        )
    )
    if candidate.relation in {"new", "unrelated"}:
        if candidate.targetItemId is not None:
            raise ValueError("Unexpected target")
        if candidate.relation == "new" and uncertain:
            raise ValueError("Unresolved qualifier in an additional requirement")
        return
    target = targets.get(candidate.targetItemId or "")
    if target is None:
        raise ValueError("Unknown target")
    if candidate.relation in {"partial", "unanswered"}:
        return

    # Naming a page cannot replace a stated total. Leave a mislinked answer open.
    if uncertain or (
        target.status == "Confirmed"
        and page_counts(target.description)
        and PAGE_WORD.search(context)
        and OPEN_PAGE_CUE.search(context)
        and not page_counts(context)
    ):
        candidate.relation = "partial"
    elif (candidate.relation == "answer" and target.status == "Confirmed") or (
        candidate.relation == "correction"
        and not (CORRECTION.match(context.strip()) or REPLACEMENT.search(context))
    ):
        candidate.relation = "conflict"


def validate_reply(
    payload: ReconcileRequest, output: str, *, token_limit_reached: bool
) -> ReconcileResponse:
    try:
        result = ModelReplyCandidate.model_validate_json(output)
    except ValidationError:
        raise InvalidStructuredResponse() from None

    targets = {target.itemId: target for target in payload.targets}
    proposals: list[Proposal] = []
    warnings: list[str] = []
    if token_limit_reached:
        warnings.append(
            "The analysis reached its output limit. Check for omitted changes."
        )
    for index, raw in enumerate(result.proposals, start=1):
        try:
            candidate = ModelProposal.model_validate(raw)
            # A unique literal has only one possible position. Count overlaps too.
            quote = candidate.evidence.quote
            if payload.reply.text.find(quote) == payload.reply.text.rfind(quote) >= 0:
                candidate.evidence.occurrence = 0
            span = evidence_span(payload.reply.text, candidate.evidence)
            check_reply_target(candidate, targets, payload.reply.text, span)
            proposal = Proposal(
                **candidate.model_dump(exclude={"evidence"}),
                evidence=ReplyEvidence(
                    **candidate.evidence.model_dump(),
                    messageId=payload.reply.messageId,
                    span=span,
                ),
            )
        except ValueError:
            warnings.append(
                f"Reply proposal {index} could not be verified and was omitted."
            )
            continue
        if proposal not in proposals:
            proposals.append(proposal)

    if warnings and not proposals:
        raise InvalidStructuredResponse()
    return ReconcileResponse(
        operationId=payload.operationId,
        baseRevision=payload.baseRevision,
        replyMessageId=payload.reply.messageId,
        analysisStatus="partial" if warnings else "complete",
        validationWarnings=warnings,
        proposals=proposals,
    )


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


def retain_explicit_site_total(
    source: str, items: list[Item], language: OutputLanguage
) -> None:
    """Recover a single literal opening total when the model lists only parts."""
    match = HINDI_SITE_REQUEST.match(source)
    if not match or len(PAGE_COUNT.findall(source)) != 1:
        return
    clause = CLAUSE_BOUNDARY.split(source, maxsplit=1)[0]
    if (
        CONDITION.search(clause)
        or NEGATION.search(clause)
        or REPLACEMENT.search(source)
    ):
        return
    if any(
        page_counts(item.description)
        or any(entry.span.start < match.end("total") for entry in item.evidence)
        for item in items
    ):
        return
    total = count_value(match["total"])
    description = {
        "en": f"{total}-page website",
        "hi": f"{total} पेज की वेबसाइट",
        "hi-Latn": f"{total} pages ki website",
    }
    items.append(
        Item(
            itemId=f"i{max((int(item.itemId[1:]) for item in items), default=0) + 1}",
            description=description[language],
            category="deliverable",
            status="Confirmed",
            impact=None,
            evidence=[
                locate_evidence(source, {"quote": match.group(), "occurrence": 0})
            ],
        )
    )


def add_incomplete_page_list_gap(
    source: str, items: list[Item], questions: list[Question], language: OutputLanguage
) -> None:
    totals = list(PAGE_COUNT.finditer(source))
    intro = PAGE_LIST_INTRO.search(source) or HINDI_SITE_REQUEST.match(source)
    if (
        len(totals) != 1
        or intro is None
        or not intro.start() <= totals[0].start() < intro.end()
    ):
        return
    total_match = totals[0]
    total = count_value(total_match.group(1))
    left = CLAUSE_BOUNDARY.split(source[: intro.start()])[-1]
    start = intro.end()
    if intro.re is HINDI_SITE_REQUEST:
        start += 1  # Skip the sentence separator before the list.
    enumeration = CLAUSE_BOUNDARY.split(source[start:], maxsplit=1)[0]
    end = start + len(enumeration)
    if intro.re is HINDI_SITE_REQUEST:
        enumeration = re.sub(
            r"\s+(?:रखें|रखो|rakho)\s*$", "", enumeration, flags=re.IGNORECASE
        )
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
    if not all_names_have_page_records(source, start, end, names, items):
        return
    # A question can mention pages for a different decision, such as visual style.
    # Only an actual unresolved page-identity record suppresses this gap.
    if any(
        item.status != "Confirmed"
        and item.reviewState != "Evidence error"
        and PAGE_WORD.search(item.description)
        and OPEN_PAGE_CUE.search(item.description)
        for item in items
    ):
        return

    item_id = f"i{max(int(item.itemId[1:]) for item in items) + 1}"
    remaining = "page" if total - len(names) == 1 else "pages"
    description = f"Identity of the remaining {remaining}"
    prompt = f"What should the remaining {remaining} be?"
    impact = "The stated page total exceeds the number of pages named in the list."
    if language == "hi":
        description = "बाकी पेज के नाम"
        prompt = "बाकी पेज के नाम क्या हैं?"
        impact = "सूची में कुल संख्या से कम पेज के नाम दिए गए हैं।"
    elif language == "hi-Latn":
        description = "Baaki pages ke naam"
        prompt = "Baaki pages ke naam kya hain?"
        impact = "List mein kul sankhya se kam pages ke naam diye gaye hain."
    items.append(
        Item(
            itemId=item_id,
            description=description,
            category="deliverable",
            status="Missing",
            evidence=[],
            impact=impact,
        )
    )
    questions.append(
        Question(
            questionId="q0",
            text=prompt,
            itemIds=[item_id],
            impactArea="deliverable",
            impactReason=impact,
            order=0,
        )
    )


def review_qualifiers(source: str, item: Item, warnings: list[str]) -> None:
    if item.status != "Confirmed":
        return
    quotes = "\n".join(evidence.quote for evidence in item.evidence)
    # A short quote may omit "not". Add the full exclusion only when it is
    # literally present once and encloses the verified quote in this message.
    if NEGATION.search(item.description) and not NEGATION.search(quotes):
        start = source.find(item.description)
        if (
            start >= 0
            and start == source.rfind(item.description)
            and any(
                start <= e.span.start and e.span.end <= start + len(item.description)
                for e in item.evidence
            )
        ):
            item.evidence.append(
                locate_evidence(source, {"quote": item.description, "occurrence": 0})
            )
            quotes += "\n" + item.description
    # A short quote can omit a condition or exclusion elsewhere in its clause.
    context = "\n".join(
        qualifier_context(source, evidence.span.start, evidence.span.end)
        for evidence in item.evidence
    )
    quoted_counts = page_counts(quotes)
    description_counts = page_counts(item.description)
    if description_counts and (
        len(quoted_counts) > 1 or not description_counts.issubset(quoted_counts)
    ):
        item.status = "Unclear"
        warnings.append(
            f"{item.itemId} needs review because its page count or precedence is uncertain."
        )
    elif not (NEGATION.search(item.description) and NEGATION.search(quotes)) and any(
        NEGATION.search(
            qualifier_context(
                source, entry.span.start, entry.span.end, scope_negation=True
            )
        )
        for entry in item.evidence
    ):
        item.status = "Unclear"
        warnings.append(
            f"{item.itemId} needs review because its wording may omit an exclusion."
        )
    elif not CONDITION.search(item.description) and (
        CONDITION.search(context)
        or any(
            follows_condition_heading(source, entry.span.start)
            for entry in item.evidence
        )
    ):
        item.status = "Unclear"
        warnings.append(
            f"{item.itemId} needs review because its wording may omit a condition."
        )
    elif (
        description_counts
        and qualified_page_total(context)
        and not qualified_page_total(item.description)
    ):
        item.status = "Unclear"
        warnings.append(
            f"{item.itemId} needs review because its wording may omit a limit or alternative."
        )
    elif item.category == "date" and (
        uncertain_deadline(context, item.description)
        or all(
            VAGUE_DATE.fullmatch(evidence.quote.strip(" \t.!।"))
            for evidence in item.evidence
        )
    ):
        item.status = "Unclear"
        item.impact = item.impact or "The wording leaves the delivery date open."
        warnings.append(f"{item.itemId} needs review because the timing is imprecise.")


def review_embedded_qualifiers(
    source: str, items: list[Item], warnings: list[str]
) -> None:
    """Keep a mixed proposal open when it repeats a nearby unresolved qualifier."""
    unresolved_terms = [
        (
            match.group().casefold(),
            evidence.span.start + match.start(),
            evidence.span.start + match.end(),
        )
        for item in items
        if item.status == "Unclear" and item.reviewState != "Evidence error"
        for evidence in item.evidence
        for match in VAGUE_QUALIFIER.finditer(evidence.quote)
    ]
    for item in items:
        if item.status != "Confirmed":
            continue
        proposed_terms = {
            match.group().casefold()
            for match in VAGUE_QUALIFIER.finditer(item.description)
        }
        embedded = any(
            term in proposed_terms
            # Overlapping spans have an empty slice. An immediately adjacent
            # quote may omit the qualifier while the description retains it.
            and not source[
                min(end, entry.span.end) : max(start, entry.span.start)
            ].strip(" \t-,–—")
            for term, start, end in unresolved_terms
            for entry in item.evidence
        )
        if embedded:
            item.status = "Unclear"
            item.impact = (
                item.impact
                or "Review the explicit commitment together with its unresolved qualifier."
            )
            warnings.append(
                f"{item.itemId} needs review because its wording includes a separately flagged qualifier."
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
            item.impact = None
            if item.status == "Missing":
                warnings.append(
                    f"{item.itemId} needs review because evidence was supplied for a proposed missing decision."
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


def link_conflict(first: Item, second: Item) -> None:
    if second.itemId not in first.conflictsWith:
        first.conflictsWith.append(second.itemId)
        second.conflictsWith.append(first.itemId)
    first.status = second.status = "Unclear"


def reconcile_page_totals(
    groups: dict[str | None, list[tuple[int, PageTotal]]],
    items: dict[int, Item],
    warnings: list[str],
    language: OutputLanguage,
) -> tuple[dict[int, int], list[Question]]:
    """Apply explicit revisions before linking totals that may both be current."""
    redirects: dict[int, int] = {}
    questions: list[Question] = []
    for entity, proposals in groups.items():
        active = apply_page_corrections(
            proposals, entity is not None, items, redirects, warnings
        )
        if len({total.value for _, total in active}) < 2:
            continue
        if entity is None:
            for item, _ in active:
                item.status = "Unclear"
                item.impact = (
                    item.impact
                    or "Confirm which deliverable this page total applies to."
                )
            warnings.append(
                "The deliverables for some page totals could not be identified."
            )
        else:
            questions.append(page_conflict_question(entity, active, warnings, language))
    return redirects, questions


def apply_page_corrections(
    proposals: list[tuple[int, PageTotal]],
    same_scope: bool,
    items: dict[int, Item],
    redirects: dict[int, int],
    warnings: list[str],
) -> list[tuple[Item, PageTotal]]:
    """Collapse a correction with one identifiable predecessor and retain both quotes."""
    active: dict[int, PageTotal] = {}
    uncertain_corrections: set[int] = set()
    for ref, total in proposals:
        active[ref] = total
        if not total.correction:
            continue
        item = items[ref]
        item.status = "Unclear"
        earlier_refs = [earlier for earlier in active if earlier != ref]
        if same_scope and len(earlier_refs) == 1:
            older_ref = earlier_refs[0]
            older = items.pop(older_ref)
            active.pop(older_ref)
            redirects.update(
                {
                    original: ref
                    for original, target in redirects.items()
                    if target == older_ref
                }
            )
            redirects[older_ref] = ref
            item.evidence = [*older.evidence, *item.evidence]
            item.impact = "A later correction revises the requested page total. Confirm which count governs the page checklist."
        else:
            item.impact = (
                "The correction leaves the affected page total open for review."
            )
            uncertain_corrections.add(ref)
        warnings.append(
            f"{item.itemId} needs review because the source corrects a page total."
        )
    return [
        (items[ref], total)
        for ref, total in active.items()
        if ref not in uncertain_corrections
    ]


def page_conflict_question(
    entity: str,
    conflicting: list[tuple[Item, PageTotal]],
    warnings: list[str],
    language: OutputLanguage,
) -> Question:
    """Link unequal counts and give the reviewer an impact-linked question."""
    for (item, total), (other, other_total) in combinations(conflicting, 2):
        if total.value != other_total.value:
            link_conflict(item, other)
    impact = "The page count changes the deliverable list and estimate."
    prompt = (
        f"What is the final page count for the {entity} website?"
        if entity
        else "What is the final page count?"
    )
    if language == "hi":
        prompt = f"{entity} वेबसाइट के लिए कुल कितने पेज चाहिए?".lstrip()
        impact = "पेज की संख्या से काम और अनुमान बदलेंगे।"
    elif language == "hi-Latn":
        prompt = f"{entity} website ke liye kul kitne pages chahiye?".lstrip()
        impact = "Pages ki sankhya se kaam aur estimate badlenge."
    for item, _ in conflicting:
        item.impact = item.impact or impact
    warnings.append("Different page totals need review for the same scope.")
    return Question(
        questionId="q0",
        text=prompt,
        itemIds=[item.itemId for item, _ in conflicting],
        impactArea="deliverable",
        impactReason=impact,
        order=0,
    )


def validate_conflicts(
    items: dict[int, Item],
    conflicts: dict[int, list[int]],
    redirects: dict[int, int],
    named_scopes: dict[int, str],
    warnings: list[str],
) -> None:
    for ref, targets in conflicts.items():
        resolved_ref = redirects.get(ref, ref)
        item = items[resolved_ref]
        for target_ref in dict.fromkeys(targets):
            resolved_target = redirects.get(target_ref, target_ref)
            if resolved_target == resolved_ref and target_ref != ref:
                # An explicit correction may collapse two former proposals.
                continue
            first_scope, second_scope = (
                named_scopes.get(ref),
                named_scopes.get(target_ref),
            )
            if first_scope and second_scope and first_scope != second_scope:
                warnings.append(
                    f"A conflict link for {item.itemId} joined different named sites and was removed."
                )
                continue
            target = items.get(resolved_target)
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
            link_conflict(item, target)


def date_decision(normalized_text: str) -> str | None:
    """Identify narrowly equivalent date questions without merging distinct events."""
    if GENERAL_DEADLINE.fullmatch(normalized_text):
        return "deadline"
    for pattern, decision in (
        (EVENT_DATE_DECISION, "date"),
        (EVENT_DEADLINE_DECISION, "deadline"),
    ):
        match = pattern.fullmatch(normalized_text)
        if match:
            return f"{match.group('when') or match.group('what')} {decision}"
    return None


def validate_questions(
    raw_questions: list[object],
    items: dict[int, Item],
    redirects: dict[int, int],
    warnings: list[str],
) -> list[Question]:
    seen_text: set[str] = set()
    seen_date_decisions: set[tuple[frozenset[str], str]] = set()
    questions: list[Question] = []
    for index, raw_question in enumerate(raw_questions, start=1):
        try:
            proposed = ModelQuestion.model_validate(raw_question)
        except ValidationError:
            warnings.append(
                f"Proposed question {index} was omitted because its fields were invalid."
            )
            continue
        # Python's \w alone drops Hindi vowel signs, collapsing distinct questions.
        normalized = " ".join(
            re.findall(r"[\w\u0900-\u0963]+", proposed.text.casefold())
        )
        if not normalized:
            warnings.append(
                f"Proposed question {index} was omitted because it contained no words."
            )
            continue
        if normalized in seen_text:
            warnings.append(
                f"Proposed question {index} was omitted because it was duplicated."
            )
            continue
        linked_items = [
            items.get(ref)
            for ref in dict.fromkeys(
                redirects.get(ref, ref) for ref in proposed.itemRefs
            )
        ]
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
        decision = (
            date_decision(normalized)
            if all(
                item is not None and item.category == "date" for item in linked_items
            )
            else None
        )
        if decision is not None:
            key = (frozenset(unresolved_ids), decision)
            if key in seen_date_decisions:
                warnings.append(
                    f"Proposed question {index} was omitted because it repeats a date decision."
                )
                continue
            seen_date_decisions.add(key)
        seen_text.add(normalized)
        questions.append(
            Question(
                questionId="q0",
                text=proposed.text,
                itemIds=unresolved_ids,
                impactArea=proposed.impactArea,
                impactReason=proposed.impactReason,
                order=0,
            )
        )
    return questions


def prioritize_questions(
    questions: list[Question], items: list[Item], warnings: list[str]
) -> list[Question]:
    by_id = {item.itemId: item for item in items}

    def priority(question: Question) -> int:
        linked = [by_id[item_id] for item_id in question.itemIds]
        if any(item.conflictsWith for item in linked):
            return 0
        categories = {item.category for item in linked}
        if "deliverable" in categories or question.impactArea == "deliverable":
            return 1
        if categories & {"date", "responsibility"} or question.impactArea in {
            "schedule",
            "responsibility",
        }:
            return 2
        if categories & {"feature", "constraint"} or question.impactArea == "scope":
            return 3
        return 4

    if len(questions) > MAX_QUESTIONS:
        warnings.append(
            "Lower-priority clarification questions were omitted to keep five."
        )
    ranked = sorted(questions, key=priority)[:MAX_QUESTIONS]
    for order, question in enumerate(ranked, 1):
        question.questionId = f"q{order}"
        question.order = order
    return ranked


def initial_view(items: list[Item]) -> View:
    rows = []
    for item in items:
        if item.reviewState == "Evidence error":
            rows.append(
                ViewRow(
                    itemId=item.itemId, text="Unverified proposal", copyEligible=False
                )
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


def validate_analysis(
    source: str,
    model_output: str,
    *,
    token_limit_reached: bool = False,
    language: OutputLanguage = "en",
) -> AnalysisResponse:
    try:
        envelope = ModelEnvelopeCandidate.model_validate_json(model_output)
    except ValidationError:
        raise InvalidStructuredResponse() from None

    warnings: list[str] = []
    items, conflicts = validate_items(source, envelope.items, warnings)
    if envelope.items and not items:
        raise InvalidStructuredResponse()
    if token_limit_reached:
        if not any(item.reviewState == "Needs review" for item in items.values()):
            raise InvalidStructuredResponse()
        warnings.append(
            "The analysis reached its output limit. Some requirements or questions may be missing."
        )
    page_groups = group_page_total_proposals(source, items)
    redirects, page_questions = reconcile_page_totals(
        page_groups, items, warnings, language
    )
    named_scopes = {
        ref: entity
        for entity, totals in page_groups.items()
        if entity
        for ref, _ in totals
    }
    validate_conflicts(items, conflicts, redirects, named_scopes, warnings)
    questions = validate_questions(envelope.questions, items, redirects, warnings)
    for question in page_questions:
        if not any(
            set(question.itemIds).intersection(existing.itemIds)
            for existing in questions
        ):
            questions.append(question)
    item_list = list(items.values())
    retain_explicit_site_total(source, item_list, language)
    add_incomplete_page_list_gap(source, item_list, questions, language)
    review_embedded_qualifiers(source, item_list, warnings)
    questions = prioritize_questions(questions, item_list, warnings)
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
