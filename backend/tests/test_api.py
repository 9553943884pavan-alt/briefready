import asyncio
import json
from collections.abc import Callable

import httpx
import pytest
from groq import AsyncGroq

from app import provider
from app.demo_gate import DemoGate
from app.main import app
from app.page_scope import page_counts

PLACEHOLDER = "replace_with_your_groq_free_key"
SYNTHETIC_KEY = "synthetic-key-for-unit-tests"
SECRET_PROVIDER_DETAIL = "synthetic provider diagnostic that must stay private"


def send_request(method: str, path: str, **kwargs) -> httpx.Response:
    async def request() -> httpx.Response:
        async with (
            provider.groq_lifespan(app),
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://app"
            ) as client,
        ):
            return await client.request(method, path, **kwargs)

    return asyncio.run(request())


@pytest.fixture(autouse=True)
def isolate_key(monkeypatch) -> None:
    monkeypatch.setenv("GROQ_API_KEY", PLACEHOLDER)


@pytest.fixture
def fake_groq(monkeypatch):
    def install(
        handler: Callable[[httpx.Request], httpx.Response],
    ) -> list[httpx.Request]:
        requests = []

        def record(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return handler(request)

        def build_client(**options) -> AsyncGroq:
            assert options["max_retries"] == 0
            return AsyncGroq(
                **options,
                http_client=httpx.AsyncClient(transport=httpx.MockTransport(record)),
            )

        monkeypatch.setenv("GROQ_API_KEY", SYNTHETIC_KEY)
        monkeypatch.setattr(provider, "AsyncGroq", build_client)
        return requests

    return install


def completion(content: dict | str, finish_reason: str = "stop") -> httpx.Response:
    return httpx.Response(
        200,
        json={
            "id": "synthetic-completion",
            "object": "chat.completion",
            "created": 1,
            "model": provider.GROQ_MODEL,
            "choices": [
                {
                    "index": 0,
                    "finish_reason": finish_reason,
                    "message": {
                        "role": "assistant",
                        "content": content
                        if isinstance(content, str)
                        else json.dumps(content),
                    },
                }
            ],
        },
    )


def item(ref: int, description: str, quote: str | None = None, **overrides) -> dict:
    return {
        "ref": ref,
        "description": description,
        "category": "deliverable",
        "status": "Confirmed" if quote else "Missing",
        "evidence": [{"quote": quote, "occurrence": 0}] if quote else [],
        "conflictsWithRefs": [],
        "impact": None,
        **overrides,
    }


def question(text: str, refs: list[int]) -> dict:
    return {
        "text": text,
        "itemRefs": refs,
        "impactArea": "scope",
        "impactReason": "The deliverable could change.",
    }


def test_health_and_missing_configuration() -> None:
    assert send_request("GET", "/health").json() == {"status": "ok"}
    response = send_request("POST", "/analyze", json={"requestText": "Build Home."})
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "API_NOT_CONFIGURED"
    assert "Build Home." not in response.text


@pytest.mark.parametrize(
    ("body", "status", "code"),
    [
        (b'{"requestText":', 400, "INVALID_INPUT"),
        (b'{"requestText":12}', 400, "INVALID_INPUT"),
        (b'{"requestText":"Home","messageId":"m0"}', 400, "INVALID_INPUT"),
        (b'{"requestText":"\\ud800"}', 400, "INVALID_INPUT"),
        (b'{"requestText":" \\t\\n"}', 422, "EMPTY_INPUT"),
        (
            json.dumps({"requestText": "✨" * 8001}, ensure_ascii=False).encode(),
            422,
            "TEXT_TOO_LONG",
        ),
        (json.dumps({"requestText": "x" * 65536}).encode(), 413, "INPUT_TOO_LARGE"),
    ],
)
def test_invalid_inputs(body: bytes, status: int, code: str) -> None:
    response = send_request(
        "POST",
        "/analyze",
        content=body,
        headers={"Content-Type": "application/json", "Origin": "http://localhost:5173"},
    )
    assert response.status_code == status
    assert response.json()["error"]["code"] == code
    assert response.headers["Access-Control-Allow-Origin"] == "http://localhost:5173"


def test_streamed_body_limit_rejects_bytes_without_content_length() -> None:
    async def oversized_body():
        yield b'{"requestText":"' + b"x" * 32_768
        yield b"x" * 32_768 + b'"}'

    response = send_request(
        "POST",
        "/analyze",
        content=oversized_body(),
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 413
    assert response.json()["error"]["code"] == "INPUT_TOO_LARGE"


def test_one_strict_call_preserves_source_and_overlapping_unicode_offsets(
    fake_groq,
) -> None:
    source = "  🛠 e\u0301\r\nababa and contact.\r\n"
    requests = fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(
                        17,
                        "Build the overlapping item",
                        evidence=[{"quote": "aba", "occurrence": 1}],
                        status="Confirmed",
                    ),
                    item(91, "Target date"),
                ],
                "questions": [question("What is the target date?", [91])],
            }
        )
    )
    response = send_request("POST", "/analyze", json={"requestText": source})
    assert response.status_code == 200
    assert len(requests) == 1
    assert requests[0].url.path == "/openai/v1/chat/completions"
    request_payload = json.loads(requests[0].content)
    assert request_payload["model"] == "openai/gpt-oss-120b"
    assert request_payload["response_format"]["type"] == "json_schema"
    assert request_payload["response_format"]["json_schema"]["strict"] is True
    assert "messageId" not in json.dumps(request_payload["response_format"])
    assert (
        json.loads(request_payload["messages"][1]["content"])["requestText"] == source
    )

    analysis = response.json()
    assert analysis["schemaVersion"] == 2
    assert analysis["analysisStatus"] == "complete"
    assert analysis["providerUsed"] == "groq"
    assert analysis["modelUsed"] == "openai/gpt-oss-120b"
    assert analysis["sourceText"] == source
    assert analysis["items"][0]["reviewState"] == "Needs review"
    evidence = analysis["items"][0]["evidence"][0]
    assert evidence == {
        "messageId": "m0",
        "quote": "aba",
        "occurrence": 1,
        "span": {"start": 10, "end": 13},
    }
    assert (
        source[evidence["span"]["start"] : evidence["span"]["end"]] == evidence["quote"]
    )
    assert analysis["questions"][0]["itemIds"] == ["i2"]
    assert analysis["brief"]["rows"][0]["copyEligible"] is False
    assert analysis["checklist"]["rows"][1]["text"] == "Target date: To be confirmed"


@pytest.mark.parametrize(
    "invalid_evidence",
    [
        {"quote": "Contact"},
        {"quote": "Contact", "occurrence": 0, "messageId": "m0"},
        {"quote": "Contact", "occurrence": 0, "messageId": "m1"},
    ],
)
def test_partial_records_and_questions_keep_valid_siblings(
    fake_groq, invalid_evidence
) -> None:
    requests = fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(12, "Build Home", "Home"),
                    item(13, "Build About", "About"),
                    item(14, "Use Contact", "Contact", evidence=[invalid_evidence]),
                    item(
                        15, "Untrusted proposed fields", "Home", sourceText="fabricated"
                    ),
                    item(21, "Target date"),
                ],
                "questions": [
                    question("When is it due?", [21]),
                    question(" when IS  it due? ", [21]),
                    question("Which contact detail did you intend?", [14]),
                    question("Did you want the homepage?", [12]),
                    question("Can you clarify the omitted record?", [15]),
                ],
            }
        )
    )
    response = send_request(
        "POST", "/analyze", json={"requestText": "Build Home and Contact."}
    )
    assert response.status_code == 200
    assert len(requests) == 1
    analysis = response.json()
    assert analysis["analysisStatus"] == "partial"
    assert len(analysis["items"]) == 4
    assert analysis["items"][0]["status"] == "Confirmed"
    for invalid in analysis["items"][1:3]:
        assert invalid["status"] == "Unclear"
        assert invalid["reviewState"] == "Evidence error"
        assert invalid["evidence"] == []
    assert analysis["checklist"]["rows"][1]["copyEligible"] is False
    assert [entry["itemIds"] for entry in analysis["questions"]] == [["i4"]]
    assert len(analysis["validationWarnings"]) == 7
    assert all(
        "fabricated" not in warning for warning in analysis["validationWarnings"]
    )


def test_scope_qualifiers_and_conflicts_require_review(fake_groq) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Enable payments", "payments", category="feature"),
                    item(2, "Blog included", "add a blog", category="feature"),
                    item(3, "Two pages", "two pages", conflictsWithRefs=[4]),
                    item(4, "Four pages", "four pages"),
                    item(5, "Six pages", "three pages"),
                ],
                "questions": [question("Which page count should we use?", [3, 4])],
            }
        )
    )
    response = send_request(
        "POST",
        "/analyze",
        json={
            "requestText": (
                "No payments. If approved, add a blog. Use two pages or four pages. A note says three pages."
            )
        },
    )
    assert response.status_code == 200
    analysis = response.json()
    assert all(entry["status"] == "Unclear" for entry in analysis["items"])
    assert "i4" in analysis["items"][2]["conflictsWith"]
    assert "i3" in analysis["items"][3]["conflictsWith"]
    assert all(entry["reviewState"] == "Needs review" for entry in analysis["items"])
    assert analysis["questions"][0]["itemIds"] == ["i3", "i4"]


@pytest.mark.parametrize(
    ("source", "quote", "status"),
    [
        ("Build a blog if the launch is approved.", "Build a blog", "Unclear"),
        ("Build a blog. If approved, add payments.", "Build a blog.", "Confirmed"),
        (
            "If Finance approves the budget:\r\n- Build a blog.",
            "Build a blog",
            "Unclear",
        ),
        (
            "If Finance approves the budget:\n- Add payments.\n- Build a blog.",
            "Build a blog",
            "Unclear",
        ),
    ],
)
def test_condition_after_quote_is_scoped_to_the_commitment(
    fake_groq, source, quote, status
) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [item(1, "Build a blog", quote, category="feature")],
                "questions": [],
            }
        )
    )
    response = send_request("POST", "/analyze", json={"requestText": source})
    assert response.status_code == 200
    result = response.json()
    assert result["items"][0]["status"] == status
    assert result["items"][0]["evidence"][0]["quote"] == quote
    assert bool(result["validationWarnings"]) == (status == "Unclear")


@pytest.mark.parametrize(
    ("marketing", "support"),
    [
        ("The marketing site needs three pages.", "The support site needs two pages."),
        (
            "Build a three-page website for Alpha.",
            "Build a four-page website for Beta.",
        ),
    ],
)
def test_distinct_deliverables_with_different_page_counts_do_not_auto_conflict(
    fake_groq,
    marketing: str,
    support: str,
) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [item(1, marketing, marketing), item(2, support, support)],
                "questions": [],
            }
        )
    )
    response = send_request(
        "POST", "/analyze", json={"requestText": f"{marketing} {support}"}
    )
    assert response.status_code == 200
    result = response.json()
    assert result["analysisStatus"] == "complete"
    assert [entry["status"] for entry in result["items"]] == ["Confirmed", "Confirmed"]
    assert [entry["conflictsWith"] for entry in result["items"]] == [[], []]


@pytest.mark.parametrize(
    ("source", "totals", "named_pages", "expect_gap"),
    [
        (
            "Build a three-page site with Overview, About and Support.",
            ["three-page site"],
            ["Overview", "About", "Support"],
            False,
        ),
        (
            "Build a three-page site with Overview, About and Support.",
            ["three-page site"],
            ["Overview", "About"],
            False,
        ),
        (
            "Build a three-page site including Overview and About. We need it soon.",
            ["three-page site"],
            ["Overview", "About"],
            True,
        ),
        (
            "Build a website with four pages: Overview and Jobs.",
            ["website with four pages"],
            ["Overview", "Jobs"],
            True,
        ),
        (
            "Build a four-page site with Overview and Jobs. Build a two-page support site.",
            ["four-page site", "two-page support site"],
            ["Overview", "Jobs"],
            False,
        ),
        (
            "Build a three-page site with Overview and Jobs. Add Support too.",
            ["three-page site"],
            ["Overview", "Jobs", "Support"],
            False,
        ),
        ("Build a site with Overview and Jobs.", [], ["Overview", "Jobs"], False),
        (
            "हमें तीन पेज की वेबसाइट चाहिए। Home और Contact रखें। जल्दी लॉन्च करें।",
            ["तीन पेज की वेबसाइट"],
            ["Home", "Contact"],
            True,
        ),
        (
            "Teen pages ki website chahiye. Home aur Contact rakho.",
            ["Teen pages"],
            ["Home", "Contact"],
            True,
        ),
        (
            "तीन पेज की वेबसाइट चाहिए। Home और Contact रखें। तीसरा पेज About है।",
            ["तीन पेज"],
            ["Home", "Contact"],
            False,
        ),
    ],
)
def test_incomplete_page_list_requires_one_total_and_exactly_supported_names(
    fake_groq, source, totals, named_pages, expect_gap
) -> None:
    proposed = [
        item(index, f"Build {total}", total) for index, total in enumerate(totals, 1)
    ]
    proposed.extend(
        item(index, f"Include the {name} page", name)
        for index, name in enumerate(named_pages, len(totals) + 1)
    )
    fake_groq(lambda _: completion({"items": proposed, "questions": []}))
    response = send_request("POST", "/analyze", json={"requestText": source})
    assert response.status_code == 200
    result = response.json()
    missing = [entry for entry in result["items"] if entry["status"] == "Missing"]
    if expect_gap:
        assert len(missing) == 1
        assert missing[0]["evidence"] == []
        assert missing[0]["reviewState"] == "Needs review"
        assert result["questions"][0]["itemIds"] == [missing[0]["itemId"]]
        assert "To be confirmed" in result["brief"]["rows"][-1]["text"]
    else:
        assert not missing
        assert result["questions"] == []


def test_incomplete_page_list_does_not_duplicate_model_gap_or_question(
    fake_groq,
) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Build a three-page website", "three-page website"),
                    item(2, "Include an Overview page", "Overview"),
                    item(3, "Include a Jobs page", "Jobs"),
                    item(4, "Third page selection"),
                ],
                "questions": [question("Which page should be the third?", [4])],
            }
        )
    )
    response = send_request(
        "POST",
        "/analyze",
        json={"requestText": "Build a three-page website with Overview and Jobs."},
    )
    assert response.status_code == 200
    result = response.json()
    missing = [entry for entry in result["items"] if entry["status"] == "Missing"]
    assert [entry["description"] for entry in missing] == ["Third page selection"]
    assert [entry["text"] for entry in result["questions"]] == [
        "Which page should be the third?"
    ]


def test_missing_item_with_evidence_stays_an_unresolved_decision(fake_groq) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(7, "Shipping destination", "Ship the order", status="Missing")
                ],
                "questions": [question("Where should the order go?", [7])],
            }
        )
    )
    response = send_request("POST", "/analyze", json={"requestText": "Ship the order."})
    assert response.status_code == 200
    result = response.json()
    assert result["analysisStatus"] == "partial"
    assert result["items"][0]["status"] == "Missing"
    assert result["items"][0]["reviewState"] == "Evidence error"
    assert result["items"][0]["evidence"] == []
    assert len(result["validationWarnings"]) == 2
    assert result["questions"] == []
    placeholder = {"itemId": "i1", "text": "Unverified proposal", "copyEligible": False}
    assert result["brief"]["rows"] == [placeholder]
    assert result["checklist"]["rows"] == [placeholder]


def test_question_with_invalid_and_valid_scope_links_is_omitted(fake_groq) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Build Home", "Home"),
                    item(2, "Include Stripe integration", "Stripe"),
                    item(3, "Delivery destination"),
                    item(4, "Delivery timing", "soon", status="Unclear"),
                ],
                "questions": [
                    question("When can we deliver the Stripe integration?", [2, 3]),
                    question("When is delivery?", [4]),
                ],
            }
        )
    )
    response = send_request(
        "POST", "/analyze", json={"requestText": "Build Home soon."}
    )
    assert response.status_code == 200
    result = response.json()
    assert result["analysisStatus"] == "partial"
    assert [entry["itemIds"] for entry in result["questions"]] == [["i4"]]
    assert (
        "Proposed question 1 was omitted because its scope links were invalid."
        in result["validationWarnings"]
    )


def test_separate_commitments_and_open_decisions_keep_their_status(fake_groq) -> None:
    source = "Package six premium samples with labels. I’ll supply the labels soon."
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Package six samples", "six premium samples"),
                    item(2, "Include labels", "with labels"),
                    item(
                        3,
                        "Client provides labels",
                        "I’ll supply the labels",
                        category="responsibility",
                    ),
                    item(4, "Sample quality standard", "premium", status="Unclear"),
                    item(
                        5,
                        "Label delivery timing",
                        "soon",
                        category="date",
                        status="Unclear",
                    ),
                    item(6, "Sample selection"),
                ],
                "questions": [
                    question("Which samples should be packaged?", [6]),
                    question("When will the labels arrive?", [5]),
                ],
            }
        )
    )
    response = send_request("POST", "/analyze", json={"requestText": source})
    assert response.status_code == 200
    result = response.json()
    assert result["analysisStatus"] == "complete"
    assert [entry["status"] for entry in result["items"]] == [
        "Confirmed",
        "Confirmed",
        "Confirmed",
        "Unclear",
        "Unclear",
        "Missing",
    ]
    assert result["items"][2]["evidence"][0]["quote"] == "I’ll supply the labels"
    assert result["items"][5]["evidence"] == []
    assert [entry["itemIds"] for entry in result["questions"]] == [["i6"], ["i5"]]


@pytest.mark.parametrize(
    ("body", "finish_reason"),
    [
        ("{", "stop"),
        ({"items": []}, "stop"),
        ({"items": [], "questions": [], "sourceText": "fabricated"}, "stop"),
        ({"items": [], "questions": []}, "length"),
    ],
)
def test_invalid_envelope_fails_without_fixture(
    fake_groq, body, finish_reason: str
) -> None:
    requests = fake_groq(lambda _: completion(body, finish_reason))
    response = send_request("POST", "/analyze", json={"requestText": "Build Home."})
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "INVALID_STRUCTURED_RESPONSE"
    assert "Build Home." not in response.text
    assert len(requests) == 1


def test_malformed_provider_http_json_returns_sanitized_error(
    fake_groq, caplog
) -> None:
    requests = fake_groq(
        lambda _: httpx.Response(
            200,
            headers={"Content-Type": "application/json"},
            content=b'{"private diagnostic":',
        )
    )
    response = send_request("POST", "/analyze", json={"requestText": "Build Home."})
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "INVALID_STRUCTURED_RESPONSE"
    assert len(requests) == 1
    assert "private diagnostic" not in response.text + caplog.text
    assert "Build Home." not in response.text + caplog.text


@pytest.mark.parametrize(
    ("provider_status", "status", "code"),
    [
        (400, 502, "INVALID_STRUCTURED_RESPONSE"),
        (401, 503, "PROVIDER_AUTH_FAILED"),
        (429, 429, "PROVIDER_RATE_LIMITED"),
        (500, 503, "PROVIDER_UNAVAILABLE"),
        (504, 504, "PROVIDER_TIMEOUT"),
    ],
)
def test_provider_error_is_sanitized_and_never_retried(
    fake_groq, caplog, provider_status: int, status: int, code: str
) -> None:
    requests = fake_groq(
        lambda _: httpx.Response(
            provider_status,
            json={"error": {"message": SECRET_PROVIDER_DETAIL}},
            headers={"retry-after": "30"},
        )
    )
    response = send_request("POST", "/analyze", json={"requestText": "Build Home."})
    assert response.status_code == status
    assert response.json()["error"]["code"] == code
    assert len(requests) == 1
    assert SECRET_PROVIDER_DETAIL not in response.text
    assert SYNTHETIC_KEY not in response.text
    assert "Build Home." not in response.text
    assert f"HTTP status {provider_status}" in caplog.text
    assert SECRET_PROVIDER_DETAIL not in caplog.text
    assert SYNTHETIC_KEY not in caplog.text
    assert "Build Home." not in caplog.text
    if status == 429:
        assert response.json()["error"]["retryAfterSeconds"] == 30
        assert response.headers["Retry-After"] == "30"


def test_overlapping_quote_ordinal_out_of_range_and_question_cap(fake_groq) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(
                        1,
                        "Evidence to verify",
                        "aba",
                        evidence=[{"quote": "aba", "occurrence": 2}],
                    ),
                    item(2, "One open decision"),
                ],
                "questions": [
                    question(f"Question {number}?", [2]) for number in range(1, 8)
                ],
            }
        )
    )
    response = send_request("POST", "/analyze", json={"requestText": "ababa"})
    assert response.status_code == 200
    result = response.json()
    assert result["analysisStatus"] == "partial"
    assert result["items"][0]["reviewState"] == "Evidence error"
    assert result["items"][0]["evidence"] == []
    assert [(entry["order"], entry["text"]) for entry in result["questions"]] == [
        (number, f"Question {number}?") for number in range(1, 6)
    ]


@pytest.mark.parametrize(
    ("source", "first_quote", "second_quote"),
    [
        (
            "Build a two-page website. The website must have four pages.",
            "two-page website",
            "four pages",
        ),
        (
            "My note says two pages. My checklist says four pages. I have not decided.",
            "two pages",
            "four pages",
        ),
        (
            "Build a modern two-page website. We need four pages.",
            "modern two-page website",
            "four pages",
        ),
    ],
)
def test_same_project_page_counts_link_without_model_conflicts(
    fake_groq, source: str, first_quote: str, second_quote: str
) -> None:
    requests = fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Two pages", first_quote),
                    item(2, "Four pages", second_quote),
                ],
                "questions": [],
            }
        )
    )
    response = send_request("POST", "/analyze", json={"requestText": source})
    assert response.status_code == 200
    assert len(requests) == 1
    result = response.json()
    assert result["analysisStatus"] == "partial"
    first, second = result["items"]
    assert first["status"] == second["status"] == "Unclear"
    assert first["conflictsWith"] == [second["itemId"]]
    assert second["conflictsWith"] == [first["itemId"]]
    assert [first["evidence"][0]["quote"], second["evidence"][0]["quote"]] == [
        first_quote,
        second_quote,
    ]
    assert result["questions"][0]["itemIds"] == [first["itemId"], second["itemId"]]


@pytest.mark.parametrize(
    ("source", "old_quote", "new_quote"),
    [
        (
            "Build a two-page site. Actually, use four pages.",
            "two-page site",
            "four pages",
        ),
        ("Two pages. Actually, make it four.", "Two pages", "make it four"),
        ("Two pages. Make it four pages.", "Two pages", "four pages"),
        (
            "Build a two-page website. Actually, make it a four-page website.",
            "two-page website",
            "four-page website",
        ),
    ],
)
def test_explicit_page_correction_collapses_old_commitment_and_redirects_refs(
    fake_groq, source: str, old_quote: str, new_quote: str
) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(4, "Four pages", new_quote, conflictsWithRefs=[3]),
                    item(3, "Two pages", old_quote, conflictsWithRefs=[4]),
                ],
                "questions": [question("What is the revised page count?", [3, 4])],
            }
        )
    )
    response = send_request("POST", "/analyze", json={"requestText": source})
    assert response.status_code == 200
    result = response.json()
    assert result["analysisStatus"] == "partial"
    (revised,) = result["items"]
    assert revised["description"] == "Four pages"
    assert revised["status"] == "Unclear"
    assert revised["conflictsWith"] == []
    assert [entry["quote"] for entry in revised["evidence"]] == [old_quote, new_quote]
    assert result["questions"][0]["itemIds"] == [revised["itemId"]]


def test_correction_stays_open_when_multiple_prior_counts_might_apply(
    fake_groq,
) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Two pages", "two pages"),
                    item(2, "Four pages", "four pages"),
                    item(3, "Five pages", "five pages"),
                ],
                "questions": [],
            }
        )
    )
    response = send_request(
        "POST",
        "/analyze",
        json={
            "requestText": "Use two pages. We need four pages. Actually, five pages."
        },
    )
    assert response.status_code == 200
    result = response.json()
    assert [entry["status"] for entry in result["items"]] == ["Unclear"] * 3
    assert [entry["conflictsWith"] for entry in result["items"]] == [["i2"], ["i1"], []]


def test_model_links_cannot_create_a_conflict_between_distinct_named_sites(
    fake_groq,
) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(
                        1,
                        "Marketing website needs two pages",
                        "two pages",
                        conflictsWithRefs=[2],
                    ),
                    item(
                        2,
                        "Support website needs four pages",
                        "four pages",
                        conflictsWithRefs=[1],
                    ),
                ],
                "questions": [question("Which page count is correct?", [1, 2])],
            }
        )
    )
    response = send_request(
        "POST",
        "/analyze",
        json={
            "requestText": "The marketing site needs two pages. The support site needs four pages."
        },
    )
    assert response.status_code == 200
    result = response.json()
    assert result["analysisStatus"] == "partial"
    assert [entry["status"] for entry in result["items"]] == ["Confirmed", "Confirmed"]
    assert [entry["conflictsWith"] for entry in result["items"]] == [[], []]
    assert result["questions"] == []


def test_unspecified_distinct_site_requests_stay_unresolved_without_a_false_link(
    fake_groq,
) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Three-page site", "three-page website"),
                    item(2, "Four-page site", "four-page website"),
                ],
                "questions": [],
            }
        )
    )
    response = send_request(
        "POST",
        "/analyze",
        json={"requestText": "Build a three-page website. Build a four-page website."},
    )
    assert response.status_code == 200
    result = response.json()
    assert [entry["status"] for entry in result["items"]] == ["Unclear", "Unclear"]
    assert [entry["conflictsWith"] for entry in result["items"]] == [[], []]


def test_separate_contact_form_is_not_demoted_by_a_payments_exclusion(
    fake_groq,
) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Include payments", "payments", category="feature"),
                    item(
                        2,
                        "Include a contact form",
                        "a contact form",
                        category="feature",
                    ),
                ],
                "questions": [],
            }
        )
    )
    response = send_request(
        "POST",
        "/analyze",
        json={
            "requestText": "Build a site with no payments and include a contact form."
        },
    )
    assert response.status_code == 200
    result = response.json()
    assert [entry["status"] for entry in result["items"]] == ["Unclear", "Confirmed"]


@pytest.mark.parametrize(
    ("source_phrase", "expected"),
    [("We need it ASAP", "Unclear"), ("We need it ASAP, by 1 June 2027", "Confirmed")],
)
def test_sentence_length_vague_date_quote_is_checked_without_demoting_an_exact_date(
    fake_groq, source_phrase: str, expected: str
) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [item(1, source_phrase, source_phrase, category="date")],
                "questions": [],
            }
        )
    )
    response = send_request(
        "POST", "/analyze", json={"requestText": f"Build a site. {source_phrase}."}
    )
    assert response.status_code == 200
    result = response.json()
    assert result["items"][0]["status"] == expected
    assert result["items"][0]["evidence"][0]["quote"] == source_phrase


def test_equivalent_questions_share_a_date_decision_without_merging_distinct_events(
    fake_groq,
) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Project timeline", category="date"),
                    item(2, "Asset handoff timeline", category="date"),
                ],
                "questions": [
                    question("When is delivery?", [1]),
                    question("What is the exact delivery date?", [1]),
                    question("When is the launch?", [1]),
                    question("What is the delivery deadline?", [1]),
                    question("What is the delivery date?", [2]),
                ],
            }
        )
    )
    response = send_request(
        "POST", "/analyze", json={"requestText": "Build a site and send the assets."}
    )
    assert response.status_code == 200
    result = response.json()
    assert [(entry["text"], entry["itemIds"]) for entry in result["questions"]] == [
        ("When is delivery?", ["i1"]),
        ("When is the launch?", ["i1"]),
        ("What is the delivery deadline?", ["i1"]),
        ("What is the delivery date?", ["i2"]),
    ]
    assert any(
        "repeats a date decision" in warning for warning in result["validationWarnings"]
    )


@pytest.mark.parametrize(
    ("alternative", "description", "expected_status"),
    [
        ("If we secure funding, use four pages.", "Use four pages", "Unclear"),
        (
            "If we secure funding, use four pages.",
            "Use four pages if we secure funding",
            "Confirmed",
        ),
        ("Do not use four pages.", "Use four pages", "Unclear"),
        ("Do not use four pages.", "Do not use four pages", "Confirmed"),
        ("Use up to four pages.", "Use four pages", "Unclear"),
        (
            "Use four pages for the onboarding guide.",
            "Guide needs four pages",
            "Confirmed",
        ),
    ],
)
def test_page_counts_for_qualifiers_and_other_deliverables_do_not_link(
    fake_groq, alternative: str, description: str, expected_status: str
) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Two-page site", "two-page site"),
                    item(2, description, "four pages"),
                ],
                "questions": [],
            }
        )
    )
    response = send_request(
        "POST",
        "/analyze",
        json={"requestText": f"Build a two-page site. {alternative}"},
    )
    assert response.status_code == 200
    result = response.json()
    assert [entry["status"] for entry in result["items"]] == [
        "Confirmed",
        expected_status,
    ]
    assert [entry["conflictsWith"] for entry in result["items"]] == [[], []]
    assert result["questions"] == []


def test_quarantined_missing_claim_does_not_suppress_an_independently_verified_gap(
    fake_groq,
) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Three-page website", "three-page website"),
                    item(2, "Include Home page", "Home"),
                    item(3, "Include Contact page", "Contact"),
                    item(
                        4,
                        "Third page is Pricing",
                        "unsupported claim",
                        status="Missing",
                        impact="Pricing needs a calculator.",
                    ),
                ],
                "questions": [question("Can you provide the pricing?", [4])],
            }
        )
    )
    response = send_request(
        "POST",
        "/analyze",
        json={"requestText": "Build a three-page website with Home and Contact."},
    )
    assert response.status_code == 200
    result = response.json()
    quarantined, missing = result["items"][-2:]
    assert quarantined["reviewState"] == "Evidence error"
    assert quarantined["evidence"] == []
    assert quarantined["impact"] is None
    assert missing["status"] == "Missing"
    assert missing["reviewState"] == "Needs review"
    assert result["questions"][0]["itemIds"] == [missing["itemId"]]
    assert "Pricing" not in str(result["brief"])


def test_clarification_priority_is_set_before_the_cap_and_dedupes_punctuation(
    fake_groq,
) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Three-page website", "three-page website"),
                    item(2, "Include Home page", "Home"),
                    item(3, "Include Contact page", "Contact"),
                    item(
                        4,
                        "Visual direction",
                        "modern",
                        status="Unclear",
                        category="constraint",
                    ),
                    item(5, "Website deadline", "ASAP", category="date"),
                ],
                "questions": [
                    question("Could you share visual references?", [4]),
                    question(" Could you share visual references ! ", [4]),
                    question("What spacing do you prefer?", [4]),
                    question("What typeface do you prefer?", [4]),
                    question("How much illustration do you want?", [4]),
                    question("Which color palette should we use?", [4]),
                    question("What is the latest acceptable launch date?", [5]),
                ],
            }
        )
    )
    response = send_request(
        "POST",
        "/analyze",
        json={
            "requestText": "Build a modern three-page website with Home and Contact. Launch ASAP."
        },
    )
    assert response.status_code == 200
    result = response.json()
    assert result["items"][4]["status"] == "Unclear"
    questions = result["questions"]
    assert len(questions) == 5
    assert [entry["itemIds"] for entry in questions[:2]] == [["i6"], ["i5"]]
    assert [entry["order"] for entry in questions] == [1, 2, 3, 4, 5]
    assert questions[2]["text"] == "Could you share visual references?"
    assert any("duplicated" in entry for entry in result["validationWarnings"])
    assert any("Lower-priority" in entry for entry in result["validationWarnings"])


@pytest.mark.parametrize("quote", ["modern three-page website", "three-page website"])
def test_confirmed_page_total_with_embedded_unresolved_qualifier_needs_review(
    fake_groq, quote: str
) -> None:
    source = "Build a modern three-page website with Home and Contact."
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Build a modern three-page website", quote),
                    item(
                        2,
                        "Design should be modern",
                        "modern",
                        status="Unclear",
                        category="constraint",
                    ),
                    item(3, "Include Home page", "Home"),
                    item(4, "Include Contact page", "Contact"),
                ],
                "questions": [question("What does modern mean for this design?", [2])],
            }
        )
    )
    response = send_request("POST", "/analyze", json={"requestText": source})
    assert response.status_code == 200
    result = response.json()
    mixed, qualifier, home, contact, gap = result["items"]
    assert result["analysisStatus"] == "partial"
    assert mixed["status"] == "Unclear"
    assert mixed["reviewState"] == "Needs review"
    assert mixed["description"] == "Build a modern three-page website"
    assert mixed["evidence"][0]["quote"] == quote
    assert [qualifier["status"], home["status"], contact["status"], gap["status"]] == [
        "Unclear",
        "Confirmed",
        "Confirmed",
        "Missing",
    ]
    assert [entry["itemIds"] for entry in result["questions"]] == [
        [gap["itemId"]],
        [qualifier["itemId"]],
    ]


def test_repeated_qualifier_elsewhere_does_not_demote_a_distinct_commitment(
    fake_groq,
) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Design the Modern logo", "Modern logo"),
                    item(
                        2,
                        "Use a modern website style",
                        "modern",
                        status="Unclear",
                        category="constraint",
                    ),
                ],
                "questions": [],
            }
        )
    )
    response = send_request(
        "POST",
        "/analyze",
        json={"requestText": "Design the Modern logo. Use a modern website style."},
    )
    assert response.status_code == 200
    result = response.json()
    assert result["analysisStatus"] == "complete"
    assert [entry["status"] for entry in result["items"]] == ["Confirmed", "Unclear"]


def test_complete_usable_envelope_at_token_limit_is_partial_without_a_second_call(
    fake_groq,
) -> None:
    requests = fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Build Home", "Home"),
                    item(2, "Build Account", "Account"),
                ],
                "questions": [],
            },
            finish_reason="length",
        )
    )
    response = send_request("POST", "/analyze", json={"requestText": "Build Home."})
    assert response.status_code == 200
    assert len(requests) == 1
    result = response.json()
    assert result["analysisStatus"] == "partial"
    first, second = result["items"]
    assert first["reviewState"] == "Needs review"
    assert second["reviewState"] == "Evidence error"
    assert any("output limit" in entry for entry in result["validationWarnings"])


@pytest.mark.parametrize(
    "body",
    [
        '{"items":[{"description":"private provider output"}',
        {"items": [item(1, "Build Account", "Account")], "questions": []},
    ],
)
def test_token_limit_keeps_sanitized_error_when_no_usable_record_survives(
    fake_groq, body
) -> None:
    requests = fake_groq(lambda _: completion(body, finish_reason="length"))
    response = send_request("POST", "/analyze", json={"requestText": "Build Home."})
    assert response.status_code == 502
    assert len(requests) == 1
    assert response.json()["error"]["code"] == "INVALID_STRUCTURED_RESPONSE"
    assert "private provider output" not in response.text


def test_style_question_does_not_hide_a_missing_page_identity(fake_groq) -> None:
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Three-page website", "three-page website"),
                    item(2, "Home page", "Home"),
                    item(3, "Contact page", "Contact"),
                    item(
                        4,
                        "Modern visual style needs definition",
                        "modern",
                        status="Unclear",
                        category="constraint",
                    ),
                ],
                "questions": [
                    question("Which pages should use the modern visual style?", [4])
                ],
            }
        )
    )
    response = send_request(
        "POST",
        "/analyze",
        json={
            "requestText": "Build a modern three-page website with Home and Contact."
        },
    )
    assert response.status_code == 200
    result = response.json()
    gap = result["items"][-1]
    assert gap["status"] == "Missing"
    assert gap["description"] == "Identity of the remaining page"
    assert any(
        question["itemIds"] == [gap["itemId"]] for question in result["questions"]
    )


def test_copy_owner_is_not_a_page_total_conflict(fake_groq) -> None:
    source = (
        "I'll supply copy for the three-page Alpha site and the four-page Beta site."
    )
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(
                        1,
                        "Client will supply copy for both websites",
                        source,
                        category="responsibility",
                    )
                ],
                "questions": [],
            }
        )
    )
    response = send_request("POST", "/analyze", json={"requestText": source})
    assert response.status_code == 200
    result = response.json()
    assert result["items"][0]["status"] == "Confirmed"
    assert result["items"][0]["reviewState"] == "Needs review"


def test_demo_budget_rejects_before_provider_call(monkeypatch, fake_groq) -> None:
    requests = fake_groq(lambda _: completion({"items": [], "questions": []}))

    async def busy(_self: DemoGate, _peer: str | None = None) -> int:
        return 11

    monkeypatch.setattr(DemoGate, "acquire", busy)
    response = send_request("POST", "/analyze", json={"requestText": "Build Home."})
    assert response.status_code == 429
    assert response.json()["error"] == {
        "code": "DEMO_BUSY",
        "message": "The public demo is busy. Try again shortly.",
        "retryable": True,
        "retryAfterSeconds": 11,
    }
    assert response.headers["Retry-After"] == "11"
    assert requests == []


def reply_payload(
    text: str = "The third page should be About. Launch the website by 22 December 2026.",
) -> dict:
    return {
        "operationId": "51-52",
        "baseRevision": 4,
        "reply": {"messageId": "m2", "text": text},
        "targets": [
            {
                "itemId": "i1",
                "description": "Three-page site",
                "category": "deliverable",
                "status": "Confirmed",
                "quotes": ["three-page"],
            },
            {
                "itemId": "i2",
                "description": "Launch date",
                "category": "date",
                "status": "Unclear",
                "quotes": ["ASAP"],
            },
            {
                "itemId": "i3",
                "description": "Name of third page",
                "category": "deliverable",
                "status": "Missing",
                "quotes": [],
            },
        ],
    }


def proposal(quote: str, target: str | None = "i3", relation: str = "answer") -> dict:
    return {
        "targetItemId": target,
        "relation": relation,
        "category": "date" if target == "i2" else "deliverable",
        "description": quote,
        "impact": "Review the plan.",
        "evidence": {"quote": quote, "occurrence": 0},
    }


def test_reply_proposes_two_answers_in_one_call_without_review_fields(
    fake_groq,
) -> None:
    payload = reply_payload()
    answers = [
        proposal("The third page should be About."),
        proposal("Launch the website by 22 December 2026.", "i2"),
    ]
    requests = fake_groq(lambda _: completion({"proposals": answers}))
    response = send_request("POST", "/reconcile", json=payload)
    assert response.status_code == 200
    assert len(requests) == 1
    sent = json.loads(requests[0].content)
    assert json.loads(sent["messages"][1]["content"]) == {
        "targets": payload["targets"],
        "replyText": payload["reply"]["text"],
    }
    schema = sent["response_format"]["json_schema"]
    assert schema["strict"] and "messageId" not in json.dumps(schema)
    result = response.json()
    assert result["operationId"] == "51-52"
    assert result["baseRevision"] == 4
    assert result["replyMessageId"] == "m2"
    assert result["analysisStatus"] == "complete"
    assert len(result["proposals"]) == 2
    for answer, output in zip(answers, result["proposals"], strict=True):
        start = payload["reply"]["text"].index(answer["description"])
        assert output == {
            **answer,
            "evidence": {
                **answer["evidence"],
                "messageId": "m2",
                "span": {"start": start, "end": start + len(answer["description"])},
            },
        }


@pytest.mark.parametrize(
    ("text", "target", "relation", "expected"),
    [
        ("Maybe About, I'll confirm.", "i3", "partial", "partial"),
        ("No decision on date yet.", "i2", "unanswered", "unanswered"),
        ("Thanks!", None, "unrelated", "unrelated"),
        ("Add a shop.", None, "new", "new"),
        ("Five pages.", "i1", "answer", "conflict"),
        ("तीसरा पेज About रखो।", "i1", "answer", "partial"),
        ("The third page is About.", "i1", "conflict", "partial"),
        ("Correction, five pages instead of three.", "i1", "correction", "correction"),
        ("Five pages.", "i1", "conflict", "conflict"),
    ],
)
def test_reply_relations(fake_groq, text, target, relation, expected) -> None:
    fake_groq(lambda _: completion({"proposals": [proposal(text, target, relation)]}))
    result = send_request("POST", "/reconcile", json=reply_payload(text)).json()
    assert result["proposals"][0]["relation"] == expected


@pytest.mark.parametrize(
    ("text", "quote", "target", "relation", "expected"),
    [
        ("Maybe About, I'll confirm.", "About", "i3", "answer", "partial"),
        ("Not About, please.", "About", "i3", "answer", "partial"),
        ("Five pages.", "Five pages", "i1", "correction", "conflict"),
        (
            "Use Pricing instead.",
            "Use Pricing instead",
            "i3",
            "correction",
            "correction",
        ),
        (
            "Correction, five pages if approved.",
            "five pages",
            "i1",
            "correction",
            "partial",
        ),
        (
            "Maybe About. Launch on Friday.",
            "Launch on Friday",
            "i2",
            "answer",
            "answer",
        ),
    ],
)
def test_reply_checks_context_around_short_quotes(
    fake_groq, text, quote, target, relation, expected
) -> None:
    fake_groq(lambda _: completion({"proposals": [proposal(quote, target, relation)]}))
    result = send_request("POST", "/reconcile", json=reply_payload(text)).json()
    assert result["proposals"][0]["relation"] == expected


def test_reply_derives_unique_position_but_never_guesses_a_repeated_match(
    fake_groq,
) -> None:
    unique = {**proposal("About"), "evidence": {"quote": "About", "occurrence": 1}}
    repeated = {**proposal("page"), "evidence": {"quote": "page", "occurrence": 2}}
    fake_groq(lambda _: completion({"proposals": [unique, repeated]}))
    response = send_request("POST", "/reconcile", json=reply_payload("page page About"))
    assert response.status_code == 200
    result = response.json()
    assert result["analysisStatus"] == "partial"
    assert len(result["proposals"]) == 1
    assert result["proposals"][0]["evidence"] == {
        "quote": "About",
        "occurrence": 0,
        "span": {"start": 10, "end": 15},
        "messageId": "m2",
    }


def test_reply_rejects_bad_siblings_and_duplicates_but_keeps_overlapping_match(
    fake_groq,
) -> None:
    valid = {**proposal("aa"), "evidence": {"quote": "aa", "occurrence": 1}}
    invalid = [
        proposal("aa", "i999"),
        proposal("aa", None),
        proposal("aa", "i3", "new"),
        proposal("ASAP"),
        {**valid, "reviewState": "Accepted"},
        {**valid, "evidence": {**valid["evidence"], "messageId": "m0"}},
    ]
    fake_groq(lambda _: completion({"proposals": [*invalid, valid, valid]}))
    result = send_request(
        "POST", "/reconcile", json=reply_payload("🖌e\u0301\r\naaa")
    ).json()
    assert result["analysisStatus"] == "partial"
    assert result["validationWarnings"]
    assert len(result["proposals"]) == 1
    assert result["proposals"][0]["evidence"]["span"] == {"start": 6, "end": 8}


@pytest.mark.parametrize(
    "body",
    [
        "{",
        {"proposals": [proposal("invented")]},
        {"proposals": [], "baseRevision": 100},
    ],
)
def test_reply_rejects_unusable_output(fake_groq, body) -> None:
    requests = fake_groq(lambda _: completion(body))
    response = send_request("POST", "/reconcile", json=reply_payload())
    assert response.status_code == 502
    assert len(requests) == 1


def test_reply_rejects_invalid_context_before_inference(fake_groq) -> None:
    requests = fake_groq(lambda _: completion({"proposals": []}))
    payload = reply_payload()
    for invalid in [
        {"reply": {"messageId": "m0", "text": "About"}},
        {"reply": {"messageId": "m9", "text": "About"}},
        {"targets": payload["targets"] * 2},
        {"targets": [{**payload["targets"][0], "accepted": True}]},
        {"reply": {"messageId": "m1", "text": " "}},
        {"reply": {"messageId": "m1", "text": "a" * 2001}},
    ]:
        response = send_request("POST", "/reconcile", json={**payload, **invalid})
        assert response.status_code == 400
        assert "About" not in response.text
    payload["targets"][0]["quotes"] = ["a" * 6000, "b" * 6000]
    assert send_request("POST", "/reconcile", json=payload).status_code == 422
    assert requests == []


@pytest.mark.parametrize("status", [429, 504])
def test_reply_provider_failures_are_safe_and_never_retried(fake_groq, status) -> None:
    requests = fake_groq(
        lambda _: httpx.Response(
            status,
            json={"error": {"message": SECRET_PROVIDER_DETAIL}},
            headers={"retry-after": "12"},
        )
    )
    response = send_request("POST", "/reconcile", json=reply_payload())
    assert response.status_code == status
    assert len(requests) == 1
    assert response.json()["error"]["retryable"]
    assert SECRET_PROVIDER_DETAIL not in response.text
    assert "About" not in response.text
    if status == 429:
        assert response.headers["Retry-After"] == "12"


@pytest.mark.parametrize(
    "language, instruction",
    [("en", "English"), ("hi", "Hindi in Devanagari"), ("hi-Latn", "Romanized Hindi")],
)
def test_output_language_applies_once_per_call_and_keeps_exact_quotes(
    fake_groq, language, instruction
) -> None:
    quote = "क्षेत्र की सूची"
    text = f"📌 {quote}\r\n३ पेज — {quote}"
    evidence = {"quote": quote, "occurrence": 1}
    responses = iter(
        [
            {
                "items": [item(1, "List", evidence=[evidence], status="Confirmed")],
                "questions": [],
            },
            {"proposals": [{**proposal(quote), "evidence": evidence}]},
        ]
    )
    requests = fake_groq(lambda _: completion(next(responses)))
    intake = send_request(
        "POST", "/analyze", json={"requestText": text, "outputLanguage": language}
    ).json()
    reply = send_request(
        "POST", "/reconcile", json={**reply_payload(text), "outputLanguage": language}
    ).json()
    assert intake["sourceText"] == text
    assert len(requests) == 2
    for request in requests:
        prompt = json.loads(request.content)["messages"][0]["content"]
        assert f"Output language: {instruction}" in prompt
    for message_id, entry in [
        ("m0", intake["items"][0]["evidence"][0]),
        ("m2", reply["proposals"][0]["evidence"]),
    ]:
        assert entry == {
            **evidence,
            "span": {"start": text.rindex(quote), "end": len(text)},
            "messageId": message_id,
        }


def test_reject_unknown_output_language_before_both_calls(fake_groq) -> None:
    requests = fake_groq(lambda _: completion({}))
    for path, payload in [
        ("/analyze", {"requestText": "Home"}),
        ("/reconcile", reply_payload()),
    ]:
        response = send_request(
            "POST", path, json={**payload, "outputLanguage": "auto"}
        )
        assert response.status_code == 400
    assert not requests


def test_romanized_number_needs_a_hindi_cue_for_english_do():
    assert page_counts("Do pages need updates?") == set()
    assert page_counts("Do pages ki website chahiye.") == {2}


@pytest.mark.parametrize(
    "source,quote,description,category,status",
    [
        ("३ पेज चाहिए।", "३ पेज", "Three pages", "deliverable", "Confirmed"),
        ("तीन पेज चाहिए।", "तीन पेज", "5 pages", "deliverable", "Unclear"),
        ("Teen pages chahiye.", "Teen pages", "तीन पेज", "deliverable", "Confirmed"),
        ("पाँच पेज चाहिए।", "पाँच पेज", "Three pages", "deliverable", "Unclear"),
        (
            "Home aur Contact chahiye, payment gateway nahi chahiye.",
            "Contact",
            "Contact page",
            "deliverable",
            "Confirmed",
        ),
        (
            "Home aur Contact chahiye, payment gateway nahi chahiye.",
            "payment gateway",
            "Include payment gateway",
            "feature",
            "Unclear",
        ),
        ("Logo नहीं चाहिए।", "Logo नहीं चाहिए", "Logo required", "feature", "Unclear"),
        ("Logo नहीं चाहिए।", "Logo", "Do not include a logo", "feature", "Unclear"),
        (
            "Logo नहीं चाहिए।",
            "Logo नहीं चाहिए",
            "Do not include a logo",
            "feature",
            "Confirmed",
        ),
        (
            "Logo नहीं चाहिए। फोटो मैं भेजूँगा।",
            "फोटो मैं भेजूँगा",
            "Client provides photos",
            "responsibility",
            "Confirmed",
        ),
        (
            "Agar approval mile to blog banao.",
            "blog",
            "Build a blog",
            "feature",
            "Unclear",
        ),
        ("अगर मंज़ूरी मिले तो ब्लॉग जोड़ें।", "ब्लॉग", "Add a blog", "feature", "Unclear"),
        ("जल्दी चाहिए।", "जल्दी चाहिए", "Deliver tomorrow", "date", "Unclear"),
        (
            "jaldi launch karo",
            "jaldi launch karo",
            "Launch tomorrow",
            "date",
            "Unclear",
        ),
        ("२२ दिसंबर से पहले", "२२ दिसंबर से पहले", "On 22 December", "date", "Unclear"),
        (
            "22 December se pehle",
            "22 December se pehle",
            "Before 22 December",
            "date",
            "Confirmed",
        ),
    ],
)
def test_multilingual_qualifiers(
    fake_groq, source, quote, description, category, status
):
    fake_groq(
        lambda _: completion(
            {"items": [item(1, description, quote, category=category)], "questions": []}
        )
    )
    result = send_request("POST", "/analyze", json={"requestText": source}).json()
    assert result["items"][0]["status"] == status
    assert result["items"][0]["evidence"][0]["quote"] == quote


@pytest.mark.parametrize(
    "source,quote,target,relation,expected",
    [
        ("शायद About रखेंगे।", "About", "i3", "answer", "partial"),
        ("Agar time mila to About.", "About", "i3", "answer", "partial"),
        ("About नहीं चाहिए।", "About", "i3", "answer", "partial"),
        ("जल्दी", "जल्दी", "i2", "answer", "partial"),
        ("22 December se pehle", "22 December", "i2", "answer", "partial"),
        ("पाँच पेज चाहिए।", "पाँच पेज", "i1", "answer", "conflict"),
        ("सुधार: पाँच पेज चाहिए।", "सुधार: पाँच पेज चाहिए", "i1", "correction", "correction"),
        (
            "Teen ki jagah paanch pages.",
            "Teen ki jagah paanch pages",
            "i1",
            "correction",
            "correction",
        ),
    ],
)
def test_multilingual_replies(fake_groq, source, quote, target, relation, expected):
    fake_groq(lambda _: completion({"proposals": [proposal(quote, target, relation)]}))
    result = send_request("POST", "/reconcile", json=reply_payload(source)).json()
    assert result["proposals"][0]["relation"] == expected


def test_mistranslated_reply_count_cannot_be_accepted_as_answer(fake_groq):
    change = {**proposal("५ पेज"), "description": "Seven pages"}
    fake_groq(lambda _: completion({"proposals": [change]}))
    result = send_request("POST", "/reconcile", json=reply_payload("५ पेज चाहिए।"))
    assert result.json()["proposals"][0]["relation"] == "partial"


def test_omitted_negation_needs_literal_support_in_the_same_clause(fake_groq):
    text = "Logo नहीं चाहिए"
    fake_groq(lambda _: completion({"items": [item(1, text, "Logo")], "questions": []}))
    response = send_request("POST", "/analyze", json={"requestText": text})
    claim = response.json()["items"][0]
    assert claim["status"] == "Confirmed"
    assert [e["quote"] for e in claim["evidence"]] == ["Logo", text]


@pytest.mark.parametrize("language,fragment", [("hi", "पेज"), ("hi-Latn", "kitne")])
def test_cross_language_page_conflict(fake_groq, language, fragment):
    fake_groq(
        lambda _: completion(
            {
                "items": [
                    item(1, "Three pages", "तीन पेज"),
                    item(2, "पाँच पेज", "5 pages"),
                ],
                "questions": [],
            }
        )
    )
    result = send_request(
        "POST",
        "/analyze",
        json={"requestText": "तीन पेज चाहिए। 5 pages.", "outputLanguage": language},
    ).json()
    assert result["items"][0]["conflictsWith"] == ["i2"]
    assert fragment in result["questions"][0]["text"]


@pytest.mark.parametrize(
    "source,total",
    [
        (
            "Teen pages ki website chahiye: Home, About aur Contact.",
            "Teen pages ki website chahiye",
        ),
        ("तीन पेज की वेबसाइट चाहिए। होम और संपर्क रखें।", "तीन पेज की वेबसाइट चाहिए"),
        ("Teen pages ki website nahi chahiye.", None),
        ("Agar budget ho, teen pages ki website chahiye.", None),
        ("अगर मंजूरी मिले:\nतीन पेज की वेबसाइट चाहिए।", None),
        ("Teen pages ki website chahiye. Paanch pages.", None),
    ],
)
def test_missing_explicit_site_total_retains_source_and_review_gate(
    fake_groq, source, total
):
    fake_groq(
        lambda _: completion(
            {"items": [item(1, "Deadline", category="date")], "questions": []}
        )
    )
    result = send_request("POST", "/analyze", json={"requestText": source}).json()
    if total is None:
        assert len(result["items"]) == 1
        return
    added = result["items"][1]
    assert added["description"] == "3-page website"
    assert added["evidence"][0]["quote"] == total
    assert added["reviewState"] == "Needs review"
    assert result["brief"]["rows"][1]["copyEligible"] is False


def test_security_headers_cover_success_and_body_errors() -> None:
    for response in (
        send_request("GET", "/health"),
        send_request(
            "POST",
            "/analyze",
            content=b"x" * 65537,
            headers={"Content-Type": "application/json"},
        ),
    ):
        assert response.headers["x-content-type-options"] == "nosniff"
        policy = response.headers["content-security-policy"]
        assert "frame-ancestors 'none'" in policy
        assert "https://briefready-19.firebaseapp.com" in policy
        assert "object-src blob:;" in policy
        assert "connect-src 'self' blob:" in policy
        assert "https://firestore.googleapis.com" in policy
