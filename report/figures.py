"""Regenerate the curves and data illustrations from saved experimental records."""
import csv
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from PIL import Image


HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
OUT = HERE / "figures"
OUT.mkdir(exist_ok=True)
RESULTS = ROOT / "results"
BLUE, AMBER, GREY = "#146674", "#bd643f", "#66737b"
plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 9, "axes.spines.top": False,
                     "axes.spines.right": False, "axes.labelcolor": "#30383c",
                     "pdf.fonttype": 42, "savefig.bbox": "tight"})


def csv_rows(file):
    with file.open(encoding="utf-8", newline="") as stream:
        return [{k.strip(): float(v) for k, v in row.items()} for row in csv.DictReader(stream)]


def training():
    rows = csv_rows(RESULTS / "baseline-results.csv")
    epochs = [r["epoch"] for r in rows]
    fig, panels = plt.subplots(1, 2, figsize=(7.1, 2.25), layout="constrained")
    left, right = panels
    for kind, color in (("box", BLUE), ("cls", AMBER), ("dfl", GREY)):
        left.plot(epochs, [r["train/" + kind + "_loss"] for r in rows], color=color, label=kind)
    left.set(ylabel="Training loss", xlabel="Epoch")
    left.legend(frameon=False, fontsize=8)
    for key, label, color in (("metrics/mAP50(B)", "mAP50", AMBER),
                              ("metrics/mAP50-95(B)", "mAP50-95", BLUE)):
        right.plot(epochs, [r[key] for r in rows], color=color, label=label)
    peak = max(rows, key=lambda r: r["metrics/mAP50-95(B)"])
    right.scatter(peak["epoch"], peak["metrics/mAP50-95(B)"], color=BLUE, zorder=3)
    right.set(xlabel="Epoch", ylabel="Validation score", ylim=(0.45, 1.01))
    right.legend(frameon=False, fontsize=8, loc="lower right")
    for ax in panels:
        ax.grid(axis="y", color="#dde3e4", linewidth=.6)
    fig.savefig(OUT / "training.pdf")
    plt.close(fig)


def paired():
    conditions = json.loads((RESULTS / "photometric/augmentation_pair_report.json").read_bytes())["conditions"]
    fig, ax = plt.subplots(figsize=(7.1, 2.2), layout="constrained")
    keys = ["clean", "dark_gain060", "motion_blur_k5", "dark_gain060_motion_blur_k5"]
    for j, key in enumerate(keys):
        models = conditions[key]["models"]
        values = [models[name]["overall"]["metrics/mAP50-95(B)"] for name in ("matched_baseline", "brightness_motion")]
        ax.plot(values, [j, j], color="#bec8cc", linewidth=2.5, zorder=1)
        ax.scatter(values[0], j, marker="o", color=BLUE, s=46, label="Baseline" if not j else None, zorder=2)
        ax.scatter(values[1], j, marker="D", color=AMBER, s=36, label="Brightness + blur" if not j else None, zorder=2)
        ax.text(.841, j, f"{100*(values[1]-values[0]):+.2f} pp", ha="left", va="center", fontsize=9)
    ax.set(yticks=range(4), yticklabels=["Original", "Dark", "Motion blur", "Dark + blur"],
           xlim=(.790, .855), xlabel="Validation mAP50-95")
    ax.set_xticks(np.arange(.79, .851, .01))
    ax.invert_yaxis()
    ax.legend(ncol=2, frameon=False, loc="lower left", bbox_to_anchor=(0, 1.02))
    ax.grid(axis="x", color="#dde3e4", linewidth=.6)
    fig.savefig(OUT / "photometric.pdf")
    plt.close(fig)


def samples():
    names = ("like", "dislike", "one", "other")
    for name in names:
        with Image.open(ROOT / "data/hagrid/previews" / f"val_{name}.jpg") as img:
            img.convert("RGB").save(OUT / f"val_{name}.jpg", quality=94)


def sealed_test():
    file = RESULTS / "final-model/deployed_yolov8n_sealed_test.json"
    if not file.exists():
        return
    report = json.loads(file.read_bytes())
    mat = np.array(report["confusion_matrix"]["matrix"], dtype=int)
    assert report["split"] == "test" and mat[:, :4].sum() == 1225
    labels = ["like", "dislike", "one", "other", "BG"]
    fig, ax = plt.subplots(figsize=(3.1, 2.45), layout="constrained")
    share = mat / np.maximum(mat.sum(axis=0), 1)
    ax.imshow(share, cmap="Blues", vmin=0, vmax=1)
    for row in range(5):
        for col in range(5):
            ax.text(col, row, str(mat[row, col]), ha="center", va="center",
                    color="white" if share[row, col] > .58 else "#273945", fontsize=9)
    ax.set(xticks=range(5), yticks=range(5), xticklabels=labels, yticklabels=labels,
           xlabel="True label", ylabel="Predicted label")
    ax.tick_params(axis="both", length=0, labelsize=8)
    fig.savefig(OUT / "test-confusion.pdf")
    plt.close(fig)
    overall = report["overall"]
    numbers = [f"{row['AP50-95']:.4f}" for row in report["per_class"]]
    text = (
        "按验证集选定第 59 轮权重后，在 A100 上评估 474 名新拍摄者的 996 张测试图。"
        f"对于 1,225 个手部标注，精确率为 {overall['metrics/precision(B)']:.4f}，"
        f"召回率为 {overall['metrics/recall(B)']:.4f}，mAP50 为 {overall['metrics/mAP50(B)']:.4f}，"
        f"mAP50--95 为 {overall['metrics/mAP50-95(B)']:.4f}。"
        f"竖拇指、倒拇指、竖食指和其他手势的 AP50--95 依次为 {'、'.join(numbers)}，“其他”的得分最低。\n\n"
        r"\noindent\begin{minipage}{.35\linewidth}\centering"
        r"\includegraphics[width=\linewidth]{figures/test-confusion.pdf}\end{minipage}\hfill"
        r"\begin{minipage}{.60\linewidth}\small "
        "图 5　测试集混淆矩阵。每列是一类真实手势，颜色越深，该类中落入此格的比例越高。"
        "最右列是误检，最下行是漏检。"
        f"其中有 {mat[3,4]} 次把背景误判为其他手势，也有 {mat[4,3]} 个标为“其他”的手框被漏掉。"
        f"{mat[:,2].sum()} 个竖食指中有 {mat[2,2]} 个判对。"
        r"\end{minipage}\par" + "\n")
    (HERE / "final-test.tex").write_text(text, encoding="utf-8")


def click_transition():
    data = json.loads((RESULTS / "control-ablation/click-transition-diagnostic.json").read_bytes())
    fig, ax = plt.subplots(figsize=(7.2, 2.55), layout="constrained")
    ax.axvspan(300, 600, color="#f6ede2")
    for key, name, color, marker in [
        ("transition", "Original click mode", AMBER, "o"),
        ("trialTransition", "Dwell lock (trial)", BLUE, "s"),
    ]:
        observations = data[key]
        ax.plot([v["timeMs"] for v in observations], [v["errorPx"] for v in observations],
                marker=marker, color=color, label=name, markersize=3.8, linewidth=1.8)
    ax.axvline(600, color=GREY, linestyle="--", linewidth=1)
    clicked = next(v for v in data["transition"] if v["click"])
    ax.annotate(f"Click +{clicked['errorPx']:.1f} px", xy=(clicked["timeMs"], clicked["errorPx"]),
                xytext=(960, 68), ha="right", fontsize=8.5, color=AMBER,
                arrowprops={"arrowstyle": "->", "color": AMBER})
    ax.text(605, 8, "First thumbs-up", color=GREY, fontsize=8.5)
    ax.set(xlim=(-20, 1030), ylim=(-4, 76), xticks=range(0, 1001, 100),
           xlabel="Time (ms)", ylabel="Horizontal pointer offset (px)")
    ax.grid(axis="y", color="#dde3e4", linewidth=.6)
    ax.legend(frameon=False, loc="upper left", fontsize=8.5)
    fig.savefig(OUT / "click-transition.pdf")
    plt.close(fig)


def model_size():
    file = RESULTS / "final-model/model-size-validation.json"
    if not file.exists():
        return
    evidence = json.loads(file.read_bytes())
    models = evidence["models"]
    assert evidence["split"] == "val" and evidence["images"] == 1115
    assert evidence["imgsz"] == 416 and evidence["batch"] == 16
    lines = []
    for name in ("YOLOv8n", "YOLOv8s"):
        row = models[name]
        m = row["overall"]
        assert len(row["weights_sha256"]) == 64
        lines.append(f"{name} & {row['parameters'] / 1e6:.2f} & {row['selection_epoch']} & "
                     f"{m['metrics/mAP50(B)']:.4f} & {m['metrics/mAP50-95(B)']:.4f}" + r"\\")
    delta = 100 * (models["YOLOv8s"]["overall"]["metrics/mAP50-95(B)"] -
                   models["YOLOv8n"]["overall"]["metrics/mAP50-95(B)"])
    ratio = models["YOLOv8s"]["parameters"] / models["YOLOv8n"]["parameters"]
    comparison = (
        r"\subt{增大模型能提高多少精度}" + "\n"
        "两个模型各自从对应的 COCO 权重开始微调，数据划分和训练设置相同。"
        r"按原图验证精度选出各自的最佳轮次（表~\ref{tab:size}）。" + "\n"
        r"\begin{reporttable}{两种模型在同一组验证图上的检测精度}{tab:size}" + "\n"
        r"\begin{tabular}{lrrrr}\toprule" + "\n"
        r"模型 & 参数量（百万）& 选中轮次 & mAP50 & mAP50--95\\\midrule" + "\n" +
        "\n".join(lines) + "\n" + r"\bottomrule\end{tabular}\end{reporttable}" + "\n"
        f"相较于 n，YOLOv8s 用 {ratio:.2f} 倍的参数换来了 {delta:.2f} 个百分点的 mAP50--95 增益。"
        "部署选用较小的 n。其第 59 轮训练记录为 0.83738，在 A100 上重载权重评估为 0.8336。"
        f"表中 n 的 {models['YOLOv8n']['overall']['metrics/mAP50-95(B)']:.4f} "
        f"来自对照实验单独训练的第 {models['YOLOv8n']['selection_epoch']} 轮。"
        r"表~\ref{tab:resolution} 中的 0.8134 则来自部署权重在本机 CPU 上的分辨率实验。" + "\n")
    (HERE / "size-result.tex").write_text(comparison, encoding="utf-8")


if __name__ == "__main__":
    training()
    paired()
    samples()
    sealed_test()
    click_transition()
    model_size()
