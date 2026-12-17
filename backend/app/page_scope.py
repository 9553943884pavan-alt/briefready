"""Recognize explicit totals in a bounded set of English and Hindi clauses."""

import re
from collections import Counter
from dataclasses import dataclass

from .schemas import Item

COUNT_WORDS = {
    word: count
    for count, words in enumerate(
        (
            "zero शून्य",
            "one एक ek",
            "two दो do",
            "three तीन teen",
            "four चार chaar char",
            "five पाँच पांच paanch panch",
            "six छह छः chhe",
            "seven सात saat",
            "eight आठ aath",
            "nine नौ nau",
            "ten दस das",
        )
    )
    for word in words.split()
}
# The English verb "do" is a number only with an adjacent Hindi cue.
DO_AS_TWO = r"do(?=[ -]+(?:पेज|pages?\s+(?:ki|ka|ke|chahiye|hain)\b))"
NUMBER_WORDS = "|".join(word for word in COUNT_WORDS if word != "do")
COUNT_TOKEN = rf"(?<![\d.,])[0-9०-९]{{1,6}}|{DO_AS_TWO}|{NUMBER_WORDS}"
PAGE_COUNT = re.compile(rf"\b({COUNT_TOKEN})[ -]+(?:pages?|पेज)\b", re.IGNORECASE)
QUALIFIED_TOTAL = re.compile(
    r"\b(?:or|at least|at most|up to|minimum|maximum|roughly|about|between|another|additional|extra|separate|second)\b",
    re.IGNORECASE,
)
NEGATION = re.compile(
    r"\b(?:no|not|never|without|exclude[sd]?|omit(?:ted)?|skip(?:ped)?|cannot|can['’]t|don['’]t|nahi+n?|nhi|mat(?= karo| karen| lagao| rakh)|बिना|मत|नहीं|नही)(?![\w\u0900-\u0963])",
    re.IGNORECASE,
)
CONDITION = re.compile(
    r"\b(?:if|unless|provided that|subject to|only after|depends on|maybe|might|optionally|agar|shayad|shaayad|अगर|यदि|शायद)(?![\w\u0900-\u0963])",
    re.IGNORECASE,
)
SITE_MODIFIERS = r"modern|clean|simple|polished|professional|premium|user-friendly"
CONDITIONAL_HEADING = re.compile(
    r"^[ \t]*(?:if|unless|provided that|subject to|only after|agar|अगर|यदि)(?:\s+).+:\s*$",
    re.IGNORECASE,
)
BULLET = re.compile(r"^\s*(?:[-*•]|[0-9]+[.)])\s+")
INDEPENDENT_REQUEST = re.compile(
    r"(?:,|\band\b)\s+(?=(?:add|include|build|design|provide|use|enable|do not)\b)"
    r"|(?:(?<=\bchahiye)|(?<=चाहिए)),\s+",
    re.IGNORECASE,
)
CLAUSE = re.compile(r"(?:[^.!?;।॥\r\n]|(?<=\d)\.(?=\d))+")
CLAUSE_BOUNDARY = re.compile(r"[.!?;।॥\r\n]")
SITE = r"(?:website|site)\b"
SITE_WORD = re.compile(rf"\b{SITE}", re.IGNORECASE)
REQUEST = r"(?:please\s+)?(?:(?:(?:i|we)\s+)?(?:build|design|create|develop|deliver|need|want|make it)\s+)?"
ARTICLE = r"(?:(?P<article>a|an|the|our|this)\s+)?"
SITE_NAME = r"(?:(?P<entity>[\w-]+(?:\s+[\w-]+){0,2})\s+)?"
SITE_CLIENT = re.compile(r"^\s+for\s+([\w'-]+(?:\s+[\w'-]+){0,4})\s*$", re.IGNORECASE)
FOR_CUE = re.compile(r"\bfor\b", re.IGNORECASE)
COUNT_BEFORE_SITE = re.compile(
    rf"^{REQUEST}{ARTICLE}(?:(?:{SITE_MODIFIERS})\s+)*(?P<count>{COUNT_TOKEN})[ -]+page\s+{SITE_NAME}{SITE}",
    re.IGNORECASE,
)
COUNT_AFTER_SITE = re.compile(
    rf"^{REQUEST}{ARTICLE}{SITE_NAME}{SITE}\s+"
    rf"(?:should have|must have|needs?|requires?|will have|has|with|of)\s+"
    rf"(?:a total of\s+)?(?P<count>{COUNT_TOKEN})[ -]+pages?\b",
    re.IGNORECASE,
)
BARE_COUNT = re.compile(
    rf"^{REQUEST}(?:(?:use|make it|make that|change it to|change that to)\s+)?"
    rf"(?P<count>{COUNT_TOKEN})[ -]+(?:pages?|पेज)(?:\s+(?:in total|total|please|for it|चाहिए|chahiye))?$",
    re.IGNORECASE,
)
REPORTED_COUNT = re.compile(
    rf"^(?:(?:my|our|the|a)\s+)?(?:note|checklist|brief|message)\s+"
    rf"(?:says|lists|specifies)\s+(?P<count>{COUNT_TOKEN})[ -]+pages?$",
    re.IGNORECASE,
)
CORRECTION = re.compile(
    r"^(?:actually|correction|on second thought|instead|make that|change that to|सुधार|sudhaar|sudhar)\b[\s,:-]*",
    re.IGNORECASE,
)
DEICTIC_CORRECTION = re.compile(r"^(?:make it|change it to)\s+", re.IGNORECASE)
IMPLICIT_CORRECTION = re.compile(
    rf"^(?:(?:make it|make that|change it to|change that to)\s+)?(?P<count>{COUNT_TOKEN})$",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class PageTotal:
    """A page quantity and its code-point range in the original request."""

    start: int
    end: int
    value: int
    entity: str | None
    correction: bool
    introduces_site: bool


def count_value(token: str) -> int:
    """Read a number token already matched by COUNT_TOKEN."""
    word = token.casefold()
    return COUNT_WORDS[word] if word in COUNT_WORDS else int(word)


def page_counts(text: str) -> set[int]:
    """Return the distinct page quantities explicitly present in text."""
    return {count_value(match.group(1)) for match in PAGE_COUNT.finditer(text)}


def qualified_page_total(text: str) -> bool:
    """Check the wording immediately before each count for alternatives or limits."""
    return any(
        QUALIFIED_TOTAL.search(text[max(0, match.start() - 25) : match.start()])
        for match in PAGE_COUNT.finditer(text)
    )


def qualifier_context(
    source: str, start: int, end: int, *, scope_negation: bool = False
) -> str:
    """Include nearby clause wording omitted by an otherwise exact quote."""
    prefix = CLAUSE_BOUNDARY.split(source[max(0, start - 100) : start])[-1]
    suffix = ""
    if not CLAUSE_BOUNDARY.fullmatch(source[end - 1]):
        suffix = CLAUSE_BOUNDARY.split(source[end : end + 100], maxsplit=1)[0]
    quote = source[start:end]
    if scope_negation:
        preceding = [
            match.end()
            for match in INDEPENDENT_REQUEST.finditer(prefix + quote)
            if match.end() <= len(prefix)
        ]
        prefix = prefix[max(preceding, default=0) :]
        following = INDEPENDENT_REQUEST.search(quote + suffix, pos=len(quote))
        if following is not None:
            suffix = suffix[: following.start() - len(quote)]
    return prefix + quote + suffix


def follows_condition_heading(source: str, start: int) -> bool:
    """Recognize an immediately preceding conditional heading or bullet block."""
    line_start = max(source.rfind("\n", 0, start), source.rfind("\r", 0, start)) + 1
    preceding = source[:line_start].splitlines()
    if BULLET.match(source[line_start:]):
        while preceding and BULLET.match(preceding[-1]):
            preceding.pop()
    return bool(preceding and CONDITIONAL_HEADING.fullmatch(preceding[-1]))


def page_total_entity(clause: str, match: re.Match[str]) -> str | None:
    """Identify a site label or a short explicit client label without guessing."""
    if not SITE_WORD.search(match.group()):
        return None
    name = match.groupdict().get("entity") or ""
    rest = clause[match.end() :]
    client = SITE_CLIENT.fullmatch(rest)
    if client is not None:
        name = f"{name} for {client.group(1)}" if name else client.group(1)
    elif FOR_CUE.search(rest):
        return None
    return " ".join(name.casefold().split())


def source_page_totals(source: str) -> list[PageTotal]:
    """Find individually stated, unconditional totals and marked revisions."""
    totals: list[PageTotal] = []
    for part in CLAUSE.finditer(source):
        clause = part.group().lstrip()
        start = part.end() - len(clause)
        if (
            NEGATION.search(clause)
            or CONDITION.search(clause)
            or qualified_page_total(clause)
            or follows_condition_heading(source, start)
        ):
            continue
        correction = CORRECTION.match(clause)
        if correction is None and totals:
            correction = DEICTIC_CORRECTION.match(clause)
        if correction:
            start += correction.end()
            clause = clause[correction.end() :]
        counts = list(PAGE_COUNT.finditer(clause))
        if len(counts) > 1 or (not counts and correction is None):
            continue
        match = (
            COUNT_BEFORE_SITE.match(clause)
            or COUNT_AFTER_SITE.match(clause)
            or BARE_COUNT.fullmatch(clause.rstrip())
            or REPORTED_COUNT.fullmatch(clause.rstrip())
            or (IMPLICIT_CORRECTION.fullmatch(clause.rstrip()) if correction else None)
        )
        if not match or SITE_WORD.search(clause, match.end()):
            continue
        label = page_total_entity(clause, match)
        totals.append(
            PageTotal(
                start=start + match.start("count"),
                end=start + (counts[0].end() if counts else match.end("count")),
                value=count_value(match.group("count")),
                entity=label,
                correction=correction is not None,
                introduces_site=label == ""
                and match.groupdict().get("article") in {"a", "an"}
                and correction is None,
            )
        )
    return totals


def group_page_total_proposals(
    source: str, items: dict[int, Item]
) -> dict[str | None, list[tuple[int, PageTotal]]]:
    """Associate each recognized total with one matching, source-backed item."""
    totals = source_page_totals(source)
    named_totals = [total for total in totals if total.entity is not None]
    entities = {total.entity for total in named_totals}
    ambiguous_unnamed = sum(total.introduces_site for total in totals) > 1
    # Bare counts inherit a project only when the source names no other site.
    default_entity = (
        next(iter(entities), "")
        if not ambiguous_unnamed
        and len(entities) <= 1
        and len(list(SITE_WORD.finditer(source))) == len(named_totals)
        else None
    )
    candidates = {
        ref: (item, page_counts(item.description))
        for ref, item in items.items()
        if item.category in {"deliverable", "constraint"} and item.evidence
    }
    matches: list[tuple[int, PageTotal]] = []
    for total in totals:
        matching_refs = [
            ref
            for ref, (item, counts) in candidates.items()
            if counts == {total.value}
            and any(
                evidence.span.start <= total.start < total.end <= evidence.span.end
                for evidence in item.evidence
            )
        ]
        if len(matching_refs) == 1:
            matches.append((matching_refs[0], total))

    groups: dict[str | None, list[tuple[int, PageTotal]]] = {}
    matches_per_ref = Counter(ref for ref, _ in matches)
    for ref, total in matches:
        if matches_per_ref[ref] == 1:
            entity = total.entity if total.entity is not None else default_entity
            if entity == "" and ambiguous_unnamed:
                entity = None
            groups.setdefault(entity, []).append((ref, total))
    return groups
