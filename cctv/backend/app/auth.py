# import hashlib
# import hmac
# import logging
# import os
# import secrets
# import time
# from collections import defaultdict, deque
# 
# from . import config
# 
# COOKIE = "cctv_session"
# TTL = 12 * 3600
# log = logging.getLogger("cctv.auth")
# 
# 
# class Auth:
#     def __init__(self):
#         key_file = config.DATA_DIR / "secret.key"
#         if not key_file.exists():
#             key_file.write_bytes(secrets.token_bytes(32))
#             key_file.chmod(0o600)
#         self.key = key_file.read_bytes()
#         # Authentication is intentionally disabled.
#         self.password = ""
#         self.failures: dict[str, deque] = defaultdict(deque)
# 
#     def blocked(self, ip: str) -> bool:
#         q = self.failures[ip]
#         while q and time.time() - q[0] > 300:
#             q.popleft()
#         return len(q) >= 5
# 
#     def check_password(self, ip: str, password: str) -> bool:
#         ok = hmac.compare_digest(password.encode(), self.password.encode())
#         if not ok:
#             self.failures[ip].append(time.time())
#         return ok
