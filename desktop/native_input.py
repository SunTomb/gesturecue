#!/usr/bin/env python3
"""Private stdio mouse adapter for the desktop gesture launcher.

This program intentionally has no listener, HTTP server, or command-line mouse
operation.  It only accepts newline-delimited JSON from its owning launcher.
Input is disabled until an explicit ``arm`` request and is immediately disabled
by Escape, even when Chrome does not have focus.
"""

from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes
import json
import math
import sys
import threading
import time
from typing import Any


INPUT_MOUSE = 0
MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_WHEEL = 0x0800
MOUSEEVENTF_ABSOLUTE = 0x8000
MOUSEEVENTF_VIRTUALDESK = 0x4000
WHEEL_DELTA = 120
VK_ESCAPE = 0x1B
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class INPUT_UNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", wintypes.DWORD), ("union", INPUT_UNION)]


class Adapter:
    def __init__(self, diagnostic: bool) -> None:
        if sys.platform != "win32":
            raise RuntimeError("The native desktop adapter is Windows-only")
        self.diagnostic = diagnostic
        self.armed = False
        self._write_lock = threading.Lock()
        self.user32 = ctypes.WinDLL("user32", use_last_error=True)
        self.user32.SendInput.argtypes = (wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int)
        self.user32.SendInput.restype = wintypes.UINT
        self.user32.GetAsyncKeyState.argtypes = (wintypes.INT,)
        self.user32.GetAsyncKeyState.restype = wintypes.SHORT
        self.user32.GetSystemMetrics.argtypes = (wintypes.INT,)
        self.user32.GetSystemMetrics.restype = wintypes.INT
        self._running = True
        self._watcher = threading.Thread(target=self._watch_escape, daemon=True)
        self._watcher.start()

    def emit(self, value: dict[str, Any]) -> None:
        with self._write_lock:
            print(json.dumps(value, separators=(",", ":")), flush=True)

    def _watch_escape(self) -> None:
        # The high-order bit is set while the physical Esc key is down.
        was_down = False
        while self._running:
            is_down = bool(self.user32.GetAsyncKeyState(VK_ESCAPE) & 0x8000)
            if is_down and not was_down and self.armed:
                self.armed = False
                self.emit({"event": "native-paused", "armed": False, "reason": "escape"})
            was_down = is_down
            time.sleep(0.03)

    @staticmethod
    def _number(value: Any, name: str) -> float:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"{name} must be a number")
        result = float(value)
        if not math.isfinite(result) or not 0 <= result <= 1:
            raise ValueError(f"{name} must be normalized between 0 and 1")
        return result

    def _absolute_input(self, x: float, y: float, flags: int, mouse_data: int = 0) -> INPUT:
        # Virtual-desktop coordinates make normalized coordinates span all monitors.
        width = self.user32.GetSystemMetrics(SM_CXVIRTUALSCREEN)
        height = self.user32.GetSystemMetrics(SM_CYVIRTUALSCREEN)
        if width <= 0 or height <= 0:
            raise RuntimeError("Unable to read virtual screen dimensions")
        return INPUT(
            INPUT_MOUSE,
            INPUT_UNION(
                mi=MOUSEINPUT(
                    round(x * 65535), round(y * 65535), mouse_data,
                    flags | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                    0, 0,
                )
            ),
        )

    def _send(self, inputs: list[INPUT]) -> None:
        if self.diagnostic:
            return
        array_type = INPUT * len(inputs)
        sent = self.user32.SendInput(len(inputs), array_type(*inputs), ctypes.sizeof(INPUT))
        if sent != len(inputs):
            error = ctypes.get_last_error()
            # Do not leave a partially delivered sequence armed for the next frame.
            self.armed = False
            raise RuntimeError(f"SendInput delivered {sent}/{len(inputs)} events (Win32 {error})")

    def handle(self, command: Any) -> dict[str, Any]:
        if not isinstance(command, dict):
            raise ValueError("command must be an object")
        kind = command.get("type")
        if kind == "arm":
            # If Esc is already held, do not create the tiny race in which the
            # watcher has recorded it while unarmed and an arm arrives mid-press.
            if self.user32.GetAsyncKeyState(VK_ESCAPE) & 0x8000:
                self.armed = False
                return {"armed": False, "reason": "escape"}
            self.armed = True
            return {"armed": True, "diagnostic": self.diagnostic}
        if kind == "disarm":
            self.armed = False
            return {"armed": False, "reason": "disarmed"}
        if kind not in {"move", "click", "wheel"}:
            raise ValueError("unknown command type")
        if not self.armed:
            return {"armed": False, "reason": "not-armed"}
        if kind in {"move", "click"}:
            x = self._number(command.get("x"), "x")
            y = self._number(command.get("y"), "y")
            move = self._absolute_input(x, y, MOUSEEVENTF_MOVE)
            if kind == "move":
                self._send([move])
            else:
                down = self._absolute_input(x, y, MOUSEEVENTF_LEFTDOWN)
                up = self._absolute_input(x, y, MOUSEEVENTF_LEFTUP)
                self._send([move, down, up])
        else:
            steps = command.get("steps")
            if isinstance(steps, bool) or not isinstance(steps, int) or not -120 <= steps <= 120:
                raise ValueError("steps must be an integer from -120 to 120")
            if steps == 0:
                return {"armed": True, "diagnostic": self.diagnostic}
            # Windows treats positive wheel deltas as scroll-up; this bridge's
            # public contract deliberately defines positive steps as scroll-down.
            wheel = INPUT(INPUT_MOUSE, INPUT_UNION(mi=MOUSEINPUT(0, 0, ctypes.c_uint32(-steps * WHEEL_DELTA).value, MOUSEEVENTF_WHEEL, 0, 0)))
            self._send([wheel])
        return {"armed": True, "diagnostic": self.diagnostic}

    def close(self) -> None:
        self.armed = False
        self._running = False


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--stdio", action="store_true", help="required private launcher protocol")
    parser.add_argument("--diagnostic", action="store_true", help="validate requests without calling SendInput")
    args = parser.parse_args()
    if not args.stdio:
        parser.error("This adapter only runs as a private --stdio child")
    adapter = Adapter(args.diagnostic)
    try:
        for line in sys.stdin:
            request: Any = {}
            try:
                request = json.loads(line)
                if not isinstance(request, dict) or not isinstance(request.get("id"), str):
                    raise ValueError("request must contain a string id")
                result = adapter.handle(request.get("command"))
                adapter.emit({"id": request["id"], **result})
            except Exception as error:  # protocol errors must not kill the child
                adapter.emit({"id": request.get("id") if isinstance(request, dict) else None, "armed": adapter.armed, "reason": str(error)})
    finally:
        adapter.close()


if __name__ == "__main__":
    main()
