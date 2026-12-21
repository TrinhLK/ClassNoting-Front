"""Expose bounded chat completions behind a Cloudflare Access service policy."""

import json
import os
import socket
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import BoundedSemaphore
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import jwt

MAX_BODY = 65536
MAX_OUTPUT = 1024
MAX_MESSAGES = 32
QUEUE_WAIT = 15
MODEL = "qwen4-35b-a3b"


class ChatServer(ThreadingHTTPServer):
    def __init__(self, address, issuer, audience):
        self.issuer = issuer
        self.audience = audience
        self.keys = jwt.PyJWKClient(issuer + "/cdn-cgi/access/certs", timeout=4)
        self.connections = BoundedSemaphore(12)
        self.inference = BoundedSemaphore(1)
        self.admitted = BoundedSemaphore(3)
        super().__init__(address, ChatHandler)

    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(10)
        return connection, address

    def process_request(self, request, client_address):
        if not self.connections.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.connections.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.connections.release()

    def authorized(self, token):
        if not token or len(token) > 8192:
            return False
        try:
            key = self.keys.get_signing_key_from_jwt(token)
            jwt.decode(token, key.key, algorithms=["RS256"], issuer=self.issuer,
                       audience=self.audience, options={"require": ["exp", "iss", "aud"]})
            return True
        except jwt.PyJWTError:
            return False


def chat_payload(body):
    if not isinstance(body, dict):
        raise ValueError("The request must be a JSON object.")
    if body.get("model", MODEL) != MODEL:
        raise ValueError("The only available model is " + MODEL + ".")
    if set(body) - {"model", "messages", "max_tokens", "max_completion_tokens", "temperature", "response_format", "stream"}:
        raise ValueError("The request contains an unsupported option.")
    if body.get("stream") is not None and body["stream"] is not False:
        raise ValueError("Streaming is unavailable.")
    messages = body.get("messages")
    if not isinstance(messages, list) or not 1 <= len(messages) <= MAX_MESSAGES:
        raise ValueError("Provide between 1 and 32 chat messages.")
    for item in messages:
        if (not isinstance(item, dict) or set(item) != {"role", "content"}
                or item["role"] not in ("system", "user", "assistant")
                or not isinstance(item["content"], str)):
            raise ValueError("Only text messages with system, user or assistant roles are accepted.")
    tokens = body.get("max_completion_tokens", body.get("max_tokens", 512))
    if type(tokens) is not int or not 1 <= tokens <= MAX_OUTPUT:
        raise ValueError("max_tokens must be between 1 and 1024.")
    temperature = body.get("temperature", 0.2)
    if type(temperature) not in (int, float) or not 0 <= temperature <= 1:
        raise ValueError("temperature must be between 0 and 1.")
    # The runtime must parse JSON schema before generation. Restrict clients to
    # a JSON object and keep schema validation in each calling application.
    form = body.get("response_format")
    if form not in (None, {"type": "text"}, {"type": "json_object"}):
        raise ValueError("response_format must be text or json_object.")
    result = {"model": MODEL, "messages": messages, "max_tokens": tokens,
              "temperature": temperature, "stream": False, "reasoning_effort": "off"}
    if form == {"type": "json_object"}:
        result["response_format"] = form
    return result


class ChatHandler(BaseHTTPRequestHandler):
    def log_message(self, _format, *_args):
        # Avoid logging URLs, JWTs, or transcript contents.
        pass

    def respond(self, status, payload, retry_after=None):
        data = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        if retry_after is not None:
            self.send_header("Retry-After", str(retry_after))
        self.end_headers()
        self.wfile.write(data)

    def fail(self, status, message, retry_after=None):
        self.respond(status, {"error": {"message": message, "code": status}}, retry_after)

    def do_POST(self):
        try:
            if not self.server.authorized(self.headers.get("Cf-Access-Jwt-Assertion")):
                return self.fail(401, "Valid application credentials are required.")
            if self.path != "/v1/chat/completions":
                return self.fail(404, "Endpoint not found.")
            if self.headers.get("Transfer-Encoding") or self.headers.get_content_type() != "application/json":
                return self.fail(415, "Send a bounded application/json request.")
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 1 <= size <= MAX_BODY:
                    return self.fail(413, "The request body must be at most 64 KiB.")
                payload = chat_payload(json.loads(self.rfile.read(size)))
            except (UnicodeDecodeError, ValueError, socket.timeout) as error:
                message = str(error) if type(error) is ValueError else "Invalid JSON request."
                return self.fail(400, message)
            if not self.server.admitted.acquire(blocking=False):
                return self.fail(429, "The inference queue is full.", 15)
            try:
                if not self.server.inference.acquire(timeout=QUEUE_WAIT):
                    return self.fail(429, "The model is busy. Try again shortly.", 15)
                try:
                    self.forward(payload)
                finally:
                    self.server.inference.release()
            finally:
                self.server.admitted.release()
        except (BrokenPipeError, ConnectionResetError):
            pass

    def forward(self, payload):
        request = Request("http://127.0.0.1:8081/v1/chat/completions",
                          data=json.dumps(payload).encode(),
                          headers={"Content-Type": "application/json"})
        try:
            with urlopen(request, timeout=100) as response:
                self.respond(200, json.load(response))
        except HTTPError as error:
            if error.code in (400, 413, 422):
                return self.fail(error.code, "The model rejected the input. Check the context and output length.")
            return self.fail(503, "The model is temporarily unavailable.", 15)
        except TimeoutError:
            return self.fail(504, "The model did not return a response in time.")
        except URLError as error:
            if isinstance(error.reason, TimeoutError):
                return self.fail(504, "The model did not return a response in time.")
            return self.fail(503, "The model is temporarily unavailable.", 15)
        except ValueError:
            return self.fail(422, "The model did not return a valid response.")


if __name__ == "__main__":
    ChatServer(("127.0.0.1", 8082), os.environ["ACCESS_ISSUER"], os.environ["ACCESS_AUDIENCE"]).serve_forever()
