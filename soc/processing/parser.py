import json
import re


NGINX_PATTERN = re.compile(
    r'(?P<ip>\S+) \S+ \S+ '
    r'\[(?P<timestamp>.*?)\] '
    r'"(?P<method>\S+) (?P<path>\S+) [^"]*" '
    r'(?P<status>\d{3}) (?P<size>\S+)'
)

UVICORN_LOGIN_FAILURE_PATTERN = re.compile(
    r'(?P<ip>(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-fA-F:]+\]):\d+\s+-\s+'
    r'"POST\s+/api/users/login/?(?:\?\S*)?\s+HTTP/[^\"]+"\s+'
    r'(?P<status>401|403)\b',
    re.IGNORECASE,
)


def parse_log(record):

    if isinstance(record, dict):

        message = (
            record.get("log")
            or record.get("message")
            or record.get("msg")
        )

        if isinstance(message, str):

            parsed_message = parse_log(message)

            return {**record, **parsed_message}

        return record

    if not isinstance(record, str):
        return {"message": str(record)}

    # Try JSON first
    try:

        parsed = json.loads(record)

        if isinstance(parsed, dict):
            return parsed

    except json.JSONDecodeError:
        pass

    # Try Nginx access log
    match = NGINX_PATTERN.search(record)

    if match:

        return {
            "source_ip": match.group("ip"),
            "timestamp": match.group("timestamp"),
            "method": match.group("method"),
            "path": match.group("path"),
            "http_status": int(match.group("status")),
            "message": record,
            "source_type": "nginx"
        }

    # TechStore login failures appear in Uvicorn's access log with the
    # client address and HTTP status, while the app's own failure message
    # currently has no source_ip. Use this access record for correlation.
    match = UVICORN_LOGIN_FAILURE_PATTERN.search(record)

    if match:
        source_ip = match.group("ip").strip("[]")
        status = int(match.group("status"))
        return {
            "event_type": "authentication_failure",
            "source_ip": source_ip,
            "method": "POST",
            "path": "/api/users/login",
            "http_status": status,
            "description": (
                f"Failed login request from {source_ip}: "
                f"POST /api/users/login (HTTP {status})"
            ),
            "message": record,
            "source_type": "techstore_api",
        }

    # PostgreSQL authentication failure
    if "password authentication failed" in record.lower():

        ip_match = re.search(
            r'(?<![\d.])(\d{1,3}(?:\.\d{1,3}){3})(?![\d.])',
            record
        )

        user_match = re.search(
            r'password authentication failed for user "([^"]+)"',
            record,
            re.IGNORECASE
        )

        return {
            "event_type": "database_authentication_failure",
            "source_ip": ip_match.group(1) if ip_match else None,
            "username": user_match.group(1) if user_match else None,
            "description": record,
            "message": record
        }

    # Generic fallback
    return {
        "message": record,
        "description": record
    }
