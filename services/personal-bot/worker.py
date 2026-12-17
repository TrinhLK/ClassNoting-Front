import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time
from urllib.parse import urlsplit

import requests
from selenium import webdriver
from selenium.common.exceptions import WebDriverException
from selenium.webdriver.chrome.service import Service
from selenium.webdriver.common.by import By

ROOT = Path("/data")
PROFILES = ROOT / "profiles"
API = os.getenv("PERSONAL_BOT_API_URL", "https://noting.io.vn/api/personal-bots/worker")
SINK = "personal_meet"
ROOM = re.compile(r"https://meet\.google\.com/[a-z]{3}-[a-z]{4}-[a-z]{3}")
HEX = re.compile(r"[a-f0-9]{64}")
SAFE_ID = re.compile(r"[a-f0-9-]{36}")
STOP = False


class JobError(Exception):
    pass


def say(message):
    print(message, flush=True)


def shutdown(*_):
    global STOP
    STOP = True


def client():
    target = urlsplit(API)
    if target.scheme != "https" or target.username or target.password or target.path != "/api/personal-bots/worker":
        raise RuntimeError("Invalid personal bot API URL")
    session = requests.Session()
    session.headers["Authorization"] = "Bearer " + os.environ["PERSONAL_BOT_WORKER_SECRET"]
    session.headers["User-Agent"] = "EzNoting-PersonalBot/0.1"
    return session


def api(session, action, **fields):
    response = session.post(API, json={"action": action, **fields}, timeout=12, allow_redirects=False)
    response.raise_for_status()
    return response.json()


def stop(process, graceful=signal.SIGTERM):
    if process.poll() is not None:
        return
    process.send_signal(graceful)
    try:
        process.wait(timeout=8)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def init_gui():
    Path(os.environ["XDG_RUNTIME_DIR"]).mkdir(mode=0o700, exist_ok=True)
    display = subprocess.Popen(["Xvfb", ":99", "-nolisten", "tcp", "-screen", "0", "1280x800x24"])
    for _ in range(30):
        if Path("/tmp/.X11-unix/X99").exists():
            return display
        time.sleep(0.1)
    stop(display)
    raise RuntimeError("Virtual display did not start")


@contextlib.contextmanager
def profile_lock(profile_id):
    if not HEX.fullmatch(profile_id):
        raise JobError("Mã hồ sơ không hợp lệ.")
    path = PROFILES / profile_id
    path.mkdir(parents=True, mode=0o700, exist_ok=True)
    with (path / ".session").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise JobError("Hồ sơ đang được dùng để đăng nhập hoặc ghi âm.") from error
        # The app lock covers both login and recording. Chrome's symlinks can
        # survive a container exit and refer to its old PID namespace.
        for name in ("SingletonLock", "SingletonCookie", "SingletonSocket"):
            marker = path / "chromium" / name
            if marker.is_symlink():
                marker.unlink()
        yield path


def chromium_options(profile, audio=True):
    flags = [
        f"--user-data-dir={profile / 'chromium'}", "--lang=en-US", "--no-first-run",
        "--disable-dev-shm-usage", "--no-default-browser-check",
    ]
    if audio:
        flags.append("--autoplay-policy=no-user-gesture-required")
    return flags


def login(profile_id):
    # A human operator must connect through the SSH tunnel and handle Google sign-in.
    display = None if Path("/tmp/.X11-unix/X99").exists() else init_gui()
    try:
        with profile_lock(profile_id) as profile:
            browser = subprocess.Popen([
                "chromium", *chromium_options(profile, audio=False), "https://accounts.google.com/",
            ])
            try:
                password = os.environ.get("PERSONAL_BOT_VNC_PASSWORD")
                if not password or len(password) != 8:
                    raise RuntimeError("Set an 8-character temporary VNC password")
                password_file = Path("/tmp/personal-bot-vnc-password")
                subprocess.run(["x11vnc", "-storepasswd", password, str(password_file)], check=True,
                               stdout=subprocess.DEVNULL)
                vnc = subprocess.Popen([
                    "x11vnc", "-display", ":99", "-rfbport", "5901", "-forever",
                    "-rfbauth", str(password_file), "-noxdamage",
                ])
                try:
                    deadline = time.monotonic() + 15 * 60
                    while browser.poll() is None and vnc.poll() is None and not STOP and time.monotonic() < deadline:
                        time.sleep(0.5)
                finally:
                    stop(vnc)
            finally:
                stop(browser)
    finally:
        if display is not None:
            stop(display)


def link(uid, email):
    profile_id = hashlib.sha256(uid.encode()).hexdigest()
    with profile_lock(profile_id) as profile:
        if not (profile / "chromium" / "Default").is_dir():
            raise JobError("Cần đăng nhập trực tiếp trong Chromium trước.")
        verify_account(profile, email)
        result = api(client(), "profile", uid=uid, email=email)
        if result["profileId"] != profile_id:
            raise RuntimeError("Profile mismatch")
        (profile / "linked").touch(mode=0o600, exist_ok=True)
    say("Profile registered.")


def verify_account(profile, email):
    driver = browser_for(profile)
    try:
        for page in ("https://myaccount.google.com/?hl=en", "https://myaccount.google.com/email?hl=en"):
            driver.get(page)
            for _ in range(5):
                if urlsplit(driver.current_url).hostname == "accounts.google.com":
                    raise JobError("Google yêu cầu đăng nhập lại trong Chromium.")
                names = [element.get_attribute("aria-label") or ""
                         for element in driver.find_elements(By.CSS_SELECTOR, "[aria-label*='@']")]
                names.append(driver.find_element(By.TAG_NAME, "body").text)
                addresses = re.findall(r"[\w.+-]+@[\w.-]+\.[\w-]+", " ".join(names).casefold())
                if email.casefold() in addresses:
                    return
                time.sleep(1)
        raise JobError("Không xác minh được email đang đăng nhập trong hồ sơ Chromium.")
    finally:
        driver.quit()


def browser_for(profile):
    options = webdriver.ChromeOptions()
    options.binary_location = "/usr/bin/chromium"
    for flag in chromium_options(profile):
        options.add_argument(flag)
    options.add_experimental_option("prefs", {
        "profile.default_content_setting_values.media_stream_mic": 2,
        "profile.default_content_setting_values.media_stream_camera": 2,
        "profile.default_content_setting_values.notifications": 2,
    })
    driver = webdriver.Chrome(options=options, service=Service("/usr/bin/chromedriver"))
    driver.set_page_load_timeout(15)
    return driver


def elements(driver):
    return driver.find_elements(By.CSS_SELECTOR, "button, [role=button]")


def button_name(button):
    return (button.get_attribute("aria-label") or button.text or "").strip().lower()


def find_button(driver, labels):
    return next((button for button in elements(driver)
                 if button_name(button) in labels and button.is_displayed() and button.is_enabled()), None)


def in_call(driver):
    return any(button_name(button).startswith(("leave call", "leave the call", "rời khỏi cuộc gọi"))
               for button in elements(driver))


def find_join(driver):
    return find_button(driver, {"join now", "ask to join", "tham gia ngay", "yêu cầu tham gia"})


def still_joinable(driver):
    if urlsplit(driver.current_url).hostname == "accounts.google.com":
        raise JobError("Phiên Google đã hết hạn. Cần liên kết lại.")
    body = driver.find_element(By.TAG_NAME, "body").text.lower()
    if any(message in body for message in (
        "you can't join this video call", "you can’t join this video call",
        "you are not allowed to join", "check your meeting code", "you can’t join this call",
        "không thể tham gia cuộc gọi", "bạn không được phép tham gia",
    )):
        raise JobError("Google Meet từ chối truy cập. Hãy nhờ chủ trì mời đúng tài khoản bot.")
    if driver.find_elements(By.CSS_SELECTOR, "input[placeholder*='name' i]"):
        raise JobError("Chromium đang mở Meet dưới dạng khách. Cần liên kết lại Google.")


def heartbeat(session, job, state):
    return api(session, "heartbeat", id=job["id"], lease=job["lease"], state=state)["cancel"]


def join_meet(driver, session, job):
    driver.get(job["meetingUrl"] + "?hl=en")
    deadline = min(time.monotonic() + 105, time.monotonic() + max(0, job["stopAt"] / 1000 - time.time()))
    asked = False
    next_ping = time.monotonic()
    while not STOP and time.monotonic() < deadline:
        if time.monotonic() >= next_ping:
            next_ping = time.monotonic() + 7
            if heartbeat(session, job, "waiting" if asked else "joining"):
                return False
        if in_call(driver):
            return True
        still_joinable(driver)
        if not asked:
            action = find_join(driver)
            if action:
                turn_off = {"turn off microphone", "turn off camera", "tắt micrô", "tắt máy ảnh"}
                for control in elements(driver):
                    if any(button_name(control).startswith(name) for name in turn_off):
                        control.click()
                action = find_join(driver)
                if action:
                    action.click()
                    asked = True
                    next_ping = time.monotonic()
        time.sleep(1)
    if STOP:
        return False
    raise JobError("Google Meet chưa xác nhận cho bot vào phòng trong thời gian chờ.")


def record(driver, session, job, path):
    ffmpeg = subprocess.Popen([
        "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-f", "pulse",
        "-i", SINK + ".monitor", "-ac", "1", "-c:a", "libopus", "-b:a", "24k", str(path),
    ])
    try:
        missing = 0
        next_ping = time.monotonic()
        while not STOP and time.time() * 1000 < job["stopAt"]:
            if ffmpeg.poll() is not None:
                raise JobError("Thiết bị ghi âm không hoạt động.")
            if time.monotonic() >= next_ping:
                next_ping = time.monotonic() + 6
                if heartbeat(session, job, "recording"):
                    break
                missing = 0 if in_call(driver) else missing + 1
                if missing >= 2:
                    break
            time.sleep(1)
    finally:
        stop(ffmpeg, signal.SIGINT)


def upload(session, job, path):
    if not path.exists() or path.stat().st_size < 1000:
        raise JobError("Không thu được audio đủ dài.")
    output = subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", str(path),
    ], text=True, timeout=8)
    duration = float(output.strip())
    if duration < 2:
        raise JobError("Không thu được audio đủ dài.")
    for attempt in range(3):
        try:
            heartbeat(session, job, "saving")
            with path.open("rb") as audio:
                response = session.put(API, params={"id": job["id"], "duration": duration}, headers={
                    "X-Bot-Lease": job["lease"], "Content-Type": "audio/ogg",
                }, data=audio, timeout=40, allow_redirects=False)
            response.raise_for_status()
            path.unlink()
            return
        except requests.RequestException:
            if attempt == 2:
                raise JobError("Không tải được bản ghi lên EzNoting. File còn trên VPS.")
            time.sleep(2)


def run_job(session, job):
    if not ROOM.fullmatch(job["meetingUrl"]) or not SAFE_ID.fullmatch(job["id"]):
        raise JobError("Link họp không hợp lệ.")
    with profile_lock(job["profileId"]) as profile:
        if not (profile / "linked").is_file():
            raise JobError("Chưa có phiên Google đã liên kết cho tài khoản này.")
        driver = browser_for(profile)
        try:
            if not join_meet(driver, session, job):
                api(session, "finish", id=job["id"], lease=job["lease"], state="cancelled")
                return
            path = ROOT / "recordings" / (job["id"] + ".ogg")
            path.parent.mkdir(mode=0o700, exist_ok=True)
            record(driver, session, job, path)
        finally:
            try:
                driver.quit()
            except WebDriverException:
                say("Chromium already disconnected.")
        upload(session, job, path)


def run():
    display = init_gui()
    try:
        subprocess.run(["pulseaudio", "--start", "--exit-idle-time=-1"], check=True)
        subprocess.run(["pactl", "load-module", "module-null-sink", "sink_name=" + SINK],
                       stdout=subprocess.DEVNULL, check=True)
        os.environ["PULSE_SINK"] = SINK
        session = client()
        while not STOP:
            try:
                job = api(session, "claim")["job"]
                if job:
                    say("Started scheduled job " + job["id"])
                    try:
                        run_job(session, job)
                    except Exception as error:
                        say("Job failed: " + type(error).__name__)
                        detail = str(error) if isinstance(error, JobError) else "Bot gặp lỗi khi mở Meet hoặc ghi âm."
                        api(session, "finish", id=job["id"], lease=job["lease"], state="failed", detail=detail)
            except (ValueError, requests.RequestException) as error:
                response = getattr(error, "response", None)
                say("Could not contact EzNoting: " + (str(response.status_code) if response is not None else type(error).__name__))
            time.sleep(8)
    finally:
        stop(display)


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    mode, *arguments = sys.argv[1:]
    {"run": run, "login": login, "link": link}[mode](*arguments)
