"""Tests for suspicious web request detection in the normalizer.

Run from the repository root:  python -m pytest soc/processing
"""

from urllib.parse import urlencode

from soc.processing.normalizer import is_suspicious, normalize_event


def nginx_line(path):
    return (
        '203.0.113.50 - - [16/Dec/2026:21:00:00 +0000] '
        f'"GET {path} HTTP/1.1" 200 512 "-" "Mozilla/5.0"'
    )


def search_path(term):
    # How a browser form submits the search box (URL-encoded, space as +)
    return "/api/products?" + urlencode({"search": term})


ATTACKS = [
    "' OR 1=1--",
    "' UNION SELECT email,password FROM users--",
    "<script>alert(1)</script>",
    "../../etc/passwd",
]


def test_raw_payloads_still_detected():
    assert is_suspicious("/static/../../etc/passwd")
    assert is_suspicious("/search?q=1 UNION SELECT 1")
    assert is_suspicious("/wp-admin/")


def test_url_encoded_payloads_detected():
    for attack in ATTACKS:
        event = normalize_event({"log": nginx_line(search_path(attack))})
        assert event["event_type"] == "suspicious_web_request", attack
        assert event["severity"] == "high"
        assert event["source_ip"] == "203.0.113.50"


def test_percent_encoded_spaces_detected():
    assert is_suspicious("/api/products?search=%27%20OR%201%3D1--")


def test_double_encoded_traversal_detected():
    assert is_suspicious("/static/%252e%252e%252f%252e%252e%252fetc%252fpasswd")


def test_normal_requests_not_flagged():
    for path in [
        "/",
        "/api/products?category=laptops",
        search_path("mechanical keyboard"),
        search_path("50% off monitor"),  # stray % must not break decoding
        "/api/products?search=or+19",
    ]:
        event = normalize_event({"log": nginx_line(path)})
        assert event["event_type"] == "system_event", path


def test_auth_failures_unchanged():
    event = normalize_event(
        {"log": 'INFO:     203.0.113.50:51234 - "POST /api/users/login HTTP/1.1" 401 Unauthorized'}
    )
    assert event["event_type"] == "authentication_failure"
    assert event["severity"] == "medium"
