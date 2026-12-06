# Windows desktop mouse mode

`node desktop/desktop_launcher.cjs` starts the existing `web/` page on a random
`127.0.0.1` port, in a fresh temporary Chrome profile. It provides no network
mouse endpoint. Its only native-input bridge is the private Playwright binding
`window.gestureDesktopInput(command)` in that page's main frame.

Native input remains off until the page sends `{ type: 'arm' }`. The accepted
commands are `{type:'move',x:0..1,y:0..1}`, `{type:'click',x,y}`, and
`{type:'wheel',steps:-120..120}`; positive wheel steps mean scroll **down**.
`{type:'disarm'}` always turns it off. Every call resolves to `{armed:boolean}`
with an optional `reason`. A physical `Esc` is polled globally by the private
child and immediately disarms even when another window is focused; the page is
notified with `gesture-desktop-status` whose `detail` contains the result.

The launcher imports the already pinned `qa/node_modules/playwright-core`
(`1.65.1`) and requires installed Google Chrome. Set `GESTURE_DESKTOP_PYTHON`
if `python` is not the desired Windows Python executable.

Run the safe end-to-end check with `node desktop/test_adapter.cjs`. It starts
the child using `--diagnostic`, validates actual browser binding calls, and
never calls Windows `SendInput`.

Normal desktop mode uses Windows `SendInput`, which can target the active
desktop even if Chrome loses focus. Keep the Chrome window visible beside the
controlled app so its camera processing is not throttled; the launcher also
passes Chrome background-throttling flags, but Windows focus policy and a
locked/UAC secure desktop can still prevent expected behavior. This is a local
single-user demo adapter, not a remote-control service.
