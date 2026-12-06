"""Unit tests for the native protocol's event construction.

No test invokes real SendInput: input arrays are captured by a fake _send,
and the failure path uses a fake user32 that reports zero delivered events.
"""
import ctypes
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from native_input import (
    Adapter, INPUT, INPUT_MOUSE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_VIRTUALDESK,
    MOUSEEVENTF_WHEEL, WHEEL_DELTA,
)


class FakeUser32:
    def GetSystemMetrics(self, _metric):
        return 1920

    def SendInput(self, *_args):
        return 0

    def GetAsyncKeyState(self, _key):
        return 0


def fake_adapter():
    adapter = Adapter.__new__(Adapter)
    adapter.diagnostic = False
    adapter.armed = True
    adapter.user32 = FakeUser32()
    return adapter


class NativeInputTests(unittest.TestCase):
    def test_arm_stays_off_when_escape_is_held(self):
        adapter = fake_adapter()
        adapter.armed = False
        adapter.user32.GetAsyncKeyState = lambda _key: 0x8000
        self.assertEqual(adapter.handle({"type": "arm"}), {"armed": False, "reason": "escape"})

    def test_move_and_click_construct_virtual_desktop_events(self):
        adapter = fake_adapter()
        sent = []
        adapter._send = sent.extend
        self.assertEqual(adapter.handle({"type": "move", "x": .5, "y": .25})["armed"], True)
        self.assertEqual(len(sent), 1)
        move = sent[0].union.mi
        self.assertEqual(sent[0].type, INPUT_MOUSE)
        self.assertEqual(move.dx, round(.5 * 65535))
        self.assertEqual(move.dy, round(.25 * 65535))
        self.assertEqual(move.dwFlags, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK)
        sent.clear()
        adapter.handle({"type": "click", "x": 0, "y": 1})
        self.assertEqual(len(sent), 3)
        self.assertEqual(sent[1].union.mi.dwFlags, MOUSEEVENTF_LEFTDOWN | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK)
        self.assertEqual(sent[2].union.mi.dwFlags, MOUSEEVENTF_LEFTUP | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK)

    def test_positive_public_wheel_step_becomes_negative_windows_delta(self):
        adapter = fake_adapter()
        sent = []
        adapter._send = sent.extend
        adapter.handle({"type": "wheel", "steps": 2})
        wheel = sent[0].union.mi
        self.assertEqual(wheel.dwFlags, MOUSEEVENTF_WHEEL)
        self.assertEqual(wheel.mouseData, ctypes.c_uint32(-2 * WHEEL_DELTA).value)

    def test_sendinput_failure_disarms(self):
        adapter = fake_adapter()
        with self.assertRaisesRegex(RuntimeError, "SendInput delivered 0/1"):
            adapter._send([INPUT()])
        self.assertFalse(adapter.armed)


if __name__ == "__main__":
    unittest.main()
