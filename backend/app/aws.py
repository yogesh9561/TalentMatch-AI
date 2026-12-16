"""Shared boto3 session/clients (named profile locally, Lambda role in AWS)."""
from functools import lru_cache

import boto3
from botocore.config import Config

from .config import settings


@lru_cache(maxsize=1)
def session() -> boto3.Session:
    if settings.aws_profile:
        return boto3.Session(profile_name=settings.aws_profile, region_name=settings.aws_region)
    return boto3.Session(region_name=settings.aws_region)


@lru_cache(maxsize=None)
def client(name: str):
    if name == "s3" and settings.s3_endpoint_url:
        # Local S3-compatible server (MinIO): path-style URLs, static credentials.
        return boto3.client(
            "s3", endpoint_url=settings.s3_endpoint_url, region_name=settings.aws_region,
            aws_access_key_id=settings.s3_access_key, aws_secret_access_key=settings.s3_secret_key,
            config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
        )
    if name == "s3":
        # Regional virtual-hosted endpoint: presigned URLs work immediately for new buckets
        # (the global endpoint 307-redirects, which breaks browser CORS preflight).
        return session().client(
            "s3",
            endpoint_url=f"https://s3.{settings.aws_region}.amazonaws.com",
            config=Config(signature_version="s3v4", s3={"addressing_style": "virtual"}),
        )
    return session().client(name)


@lru_cache(maxsize=None)
def table(name: str):
    return dynamodb_resource().Table(name)
@lru_cache(maxsize=1)
def dynamodb_resource():
    if settings.dynamodb_endpoint_url:  # DynamoDB Local accepts any credentials
        return boto3.resource(
            "dynamodb", endpoint_url=settings.dynamodb_endpoint_url, region_name=settings.aws_region,
            aws_access_key_id="local", aws_secret_access_key="local",
        )
    return session().resource("dynamodb")
