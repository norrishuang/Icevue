"""Turn catalog client failures into sanitized, actionable messages."""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from typing import Any
from urllib.parse import urlparse

from botocore.exceptions import BotoCoreError, NoCredentialsError, PartialCredentialsError
from pyiceberg.exceptions import (
    AuthorizationExpiredError,
    BadRequestError,
    ForbiddenError,
    OAuthError,
    RESTError,
    ServerError,
    ServiceUnavailableError,
    SignError,
    UnauthorizedError,
)
from requests.exceptions import ConnectionError as RequestsConnectionError
from requests.exceptions import SSLError
from requests.exceptions import Timeout as RequestsTimeout

_MAX_DETAIL_LENGTH = 300
_SECRET_KEY_PATTERN = re.compile(r"(secret|password|token|credential|access-key|session)", re.I)
_SECRET_ASSIGNMENT_PATTERN = re.compile(
    r"(?i)\b(token|credential|password|secret[\w.-]*|access[-_]?key[\w.-]*|"
    r"session[-_]?token|authorization)\b(\s*[=:]\s*)(\"[^\"]*\"|'[^']*'|[^\s,;&]+)"
)
_BEARER_PATTERN = re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]+")

# AWS REST endpoints that only accept SigV4-signed requests.
_SIGV4_SERVICES = {"s3tables": "Amazon S3 Tables", "glue": "AWS Glue"}


def _secret_values(properties: Mapping[str, Any]) -> list[str]:
    values = [
        str(value)
        for key, value in properties.items()
        if value and _SECRET_KEY_PATTERN.search(key)
    ]
    # Replace longer values first so a secret never survives as a fragment.
    return sorted({value for value in values if len(value) >= 4}, key=len, reverse=True)


def sanitize(text: str, properties: Mapping[str, Any]) -> str:
    """Remove configured secrets and credential-looking fragments from ``text``."""

    for value in _secret_values(properties):
        text = text.replace(value, "***")
    text = _BEARER_PATTERN.sub("Bearer ***", text)
    text = _SECRET_ASSIGNMENT_PATTERN.sub(lambda match: f"{match[1]}{match[2]}***", text)
    text = " ".join(text.split())
    if len(text) > _MAX_DETAIL_LENGTH:
        text = f"{text[: _MAX_DETAIL_LENGTH - 1].rstrip()}…"
    return text


def _aws_endpoint(uri: str | None) -> tuple[str, str | None] | None:
    """Return ``(service, region)`` when ``uri`` points at a SigV4-only AWS endpoint."""

    if not uri:
        return None
    host = (urlparse(uri).hostname or "").lower()
    if not host.endswith(".amazonaws.com"):
        return None
    labels = host.split(".")
    for service in _SIGV4_SERVICES:
        if service in labels:
            index = labels.index(service)
            region = labels[index + 1] if index + 1 < len(labels) - 2 else None
            return service, region
    return None


def _sigv4_enabled(properties: Mapping[str, Any]) -> bool:
    return str(properties.get("rest.sigv4-enabled", "")).strip().lower() == "true"


def sigv4_hint(properties: Mapping[str, Any]) -> str | None:
    """Describe missing SigV4 settings for AWS REST endpoints, if any."""

    endpoint = _aws_endpoint(properties.get("uri"))
    if endpoint is None:
        return None
    service, region = endpoint
    label = _SIGV4_SERVICES[service]
    required = {
        "rest.sigv4-enabled": "true",
        "rest.signing-name": service,
        "rest.signing-region": region or "<region>",
    }
    missing = {
        key: value
        for key, value in required.items()
        if not str(properties.get(key, "")).strip()
        or (key == "rest.sigv4-enabled" and not _sigv4_enabled(properties))
    }
    if missing:
        return (
            f"{label} requires SigV4-signed requests. Add these PyIceberg properties: "
            f"{json.dumps(missing)}."
        )
    signing_name = str(properties.get("rest.signing-name", "")).strip().lower()
    if signing_name != service:
        return f'{label} expects "rest.signing-name": "{service}" (found "{signing_name}").'
    signing_region = str(properties.get("rest.signing-region", "")).strip()
    if region and signing_region != region:
        return (
            f'The endpoint is in {region} but "rest.signing-region" is "{signing_region}".'
        )
    return None


def _status_label(exc: Exception) -> str:
    match = re.search(r"\b([45]\d\d)\b", str(exc))
    return f" (HTTP {match[1]})" if match else ""


def describe_catalog_error(
    exc: BaseException,
    properties: Mapping[str, Any],
    action: str = "connect to the Iceberg catalog",
) -> str:
    """Build a user-facing message for a failed catalog operation."""

    uri = sanitize(str(properties.get("uri") or "the configured endpoint"), properties)
    detail = sanitize(str(exc), properties)
    hint = sigv4_hint(properties)

    if isinstance(exc, (ForbiddenError, UnauthorizedError, AuthorizationExpiredError)):
        status = " (HTTP 401)" if isinstance(exc, UnauthorizedError) else " (HTTP 403)"
        summary = f"The catalog rejected the request{status}"
        if hint:
            guidance = hint
        elif _aws_endpoint(properties.get("uri")):
            guidance = (
                "Check that the AWS credentials available to the Icevue server are valid "
                "and allowed to access this catalog and warehouse."
            )
        else:
            guidance = "Check the token, credential, OAuth scope and catalog permissions."
        return f"Unable to {action}. {summary}. {guidance}{_detail_suffix(detail)}"

    if isinstance(exc, OAuthError):
        return (
            f"Unable to {action}. OAuth authentication failed. Check the credential, "
            f"OAuth2 server URI and scope.{_detail_suffix(detail)}"
        )

    if isinstance(exc, (NoCredentialsError, PartialCredentialsError, SignError)):
        return (
            f"Unable to {action}. SigV4 signing failed because AWS credentials are missing "
            "or incomplete on the Icevue server. Configure an AWS profile, environment "
            f"credentials or an instance role.{_detail_suffix(detail)}"
        )

    if isinstance(exc, SSLError):
        return (
            f"Unable to {action}. The TLS connection to {uri} failed. Check the endpoint "
            f"certificate and URL scheme.{_detail_suffix(detail)}"
        )

    if isinstance(exc, RequestsTimeout):
        return f"Unable to {action}. The request to {uri} timed out."

    if isinstance(exc, RequestsConnectionError):
        return (
            f"Unable to {action}. Could not reach {uri}. Check the endpoint URL, DNS "
            "and network access from the Icevue server."
        )

    if isinstance(exc, (ServerError, ServiceUnavailableError)):
        return (
            f"Unable to {action}. The catalog server reported an error"
            f"{_status_label(exc)}. Try again later.{_detail_suffix(detail)}"
        )

    if isinstance(exc, (BadRequestError, RESTError)):
        guidance = f" {hint}" if hint else " Check the endpoint, warehouse and prefix."
        return (
            f"Unable to {action}. The catalog rejected the configuration"
            f"{_status_label(exc)}.{guidance}{_detail_suffix(detail)}"
        )

    if isinstance(exc, BotoCoreError):
        return f"Unable to {action}. The AWS client failed.{_detail_suffix(detail)}"

    guidance = f" {hint}" if hint else ""
    return f"Unable to {action}.{guidance}{_detail_suffix(f'{type(exc).__name__}: {detail}')}"


def _detail_suffix(detail: str) -> str:
    return f" Details: {detail}" if detail else ""
