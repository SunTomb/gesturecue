# 转码测试用视频

在仓库根目录运行 `python qa/build_recording_transcode_fixture.py`，可生成 12 秒的 SMPTE 彩条文件 `qa/fixtures/recording-transcode-colorbars.webm`。将它交给 `convert_demo_to_mp4.cmd` 可验证 WebM 到 H.264 MP4 的转换和时长检查。课程演示使用本人操作摄像头录制的视频。
