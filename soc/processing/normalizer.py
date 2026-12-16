import uuid
import re

from urllib.parse import unquote_plus

from datetime import datetime, timezone

from .parser import parse_log


SUSPICIOUS_PATTERNS = [
    r"\.\./",
    r"union\s+select",
    r"<script",
    r"etc/passwd",
    r"or\s+1=1",
    r"wp-admin",
]


def is_suspicious(text):
    """Check text against SUSPICIOUS_PATTERNS, raw and URL-decoded.

    Browsers and HTTP clients URL-encode request parameters, so an attack
    such as ' OR 1=1 reaches the Nginx access log as %27+OR+1%3D1 and never
    matches the raw patterns. Decoding (including + as a space) closes that
    gap. Decoding twice also catches double-encoded payloads (%252e%252e%252f).
    """
    text = str(text)
    candidates = [text]
    for _ in range(2):
        decoded = unquote_plus(candidates[-1])
        if decoded == candidates[-1]:
            break
        candidates.append(decoded)

    return any(
        re.search(pattern, candidate, re.IGNORECASE)
        for candidate in candidates
        for pattern in SUSPICIOUS_PATTERNS
    )



def describe_event(data, message, event_type):
    method = data.get("method")
    path = data.get("path")

    is_http_event = (
        data.get("source_type") == "nginx"
        or event_type in {"http_request", "suspicious_web_request"}
    )
    if is_http_event and method and path:
        source_ip = data.get("source_ip")
        status = data.get("http_status") or data.get("status") or data.get("status_code")
        source = f" from {source_ip}" if source_ip else ""
        kind = (
            "Suspicious web request"
            if event_type == "suspicious_web_request"
            else "HTTP request"
        )
        description = f"{kind}{source}: {method} {path}"
        if status is not None:
            description += f" (HTTP {status})"
        return description

    return data.get("description") or message or "Security event received"


def normalize_event(record, default_source=None):

    data = parse_log(record)

    message = str(
        data.get("description")
        or data.get("message")
        or data.get("log")
        or ""
    )

    source = (
        data.get("source_machine")
        or default_source
        or "UNKNOWN"
    )

    source_ip = data.get("source_ip")

    event_type = data.get("event_type")

    # Identify failed authentication attempts
    if not event_type:

        if "password authentication failed" in message.lower():

            event_type = "database_authentication_failure"

        elif (
            "failed login" in message.lower()
            or "authentication failure" in message.lower()
            or "invalid password" in message.lower()
        ):

            event_type = "authentication_failure"

    # Identify suspicious HTTP requests
    if data.get("path"):

        path = str(data["path"])

        if is_suspicious(path):

            event_type = "suspicious_web_request"

    # Also inspect raw messages for suspicious patterns
    if not event_type or event_type == "unknown":

        if is_suspicious(message):

            event_type = "suspicious_web_request"

    if not event_type:
        event_type = "system_event"

    severity = data.get("severity")

    if not severity:

        severity = {
            "authentication_failure": "medium",
            "database_authentication_failure": "high",
            "suspicious_web_request": "high",
            "system_event": "low"
        }.get(event_type, "low")

    timestamp = data.get("timestamp")

    if timestamp:

        try:

            timestamp = datetime.fromisoformat(
                str(timestamp).replace("Z", "+00:00")
            )

            if timestamp.tzinfo is None:
                timestamp = timestamp.replace(tzinfo=timezone.utc)

        except ValueError:

            timestamp = datetime.now(timezone.utc)

    else:

        timestamp = datetime.now(timezone.utc)

    return {

        "event_id": str(uuid.uuid4()),

        "timestamp": timestamp,

        "source_machine": source,

        "event_type": event_type,

        "severity": severity,

        "source_ip": source_ip,

        "destination_ip": data.get("destination_ip"),

        "username": data.get("username"),

        "description": describe_event(data, message, event_type),

        "status": "new",

        "raw_log": data
    }
