"""Build the course-report table and plot from completed paired validation metrics."""
from pathlib import Path


def write_summary(report, output_dir):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    output_dir = Path(output_dir)
    conditions = [
        ("clean", "正常光照", "Original"),
        ("dark_gain060", "亮度 ×0.60", "Dark"),
        ("motion_blur_k5", "水平运动模糊 5 px", "Blur"),
        ("dark_gain060_motion_blur_k5", "暗光叠加模糊", "Dark + blur"),
    ]
    keys = ["metrics/mAP50-95(B)", "metrics/mAP50(B)", "metrics/precision(B)", "metrics/recall(B)"]
    class_rows = []
    rows = [
        "# YOLOv8n 亮度与运动模糊增强对比", "",
        "两组从同一份 COCO 权重训练，在相同验证图上评估各自按验证集 mAP50–95 选出的权重。"
        "差值为增强组减基线，单位为百分点。", "",
        "| 验证条件 | 基线 mAP50–95 | 增强 mAP50–95 | 差值（百分点） | 基线 / 增强 mAP50 | 基线 / 增强 Precision | 基线 / 增强 Recall |",
        "|---|---:|---:|---:|---:|---:|---:|",
    ]
    base_scores, aug_scores = [], []
    for key, label, _ in conditions:
        models = report["conditions"][key]["models"]
        base, aug = models["matched_baseline"], models["brightness_motion"]
        b, a = base["overall"], aug["overall"]
        base_scores.append(b[keys[0]])
        aug_scores.append(a[keys[0]])
        cells = [label, f"{base_scores[-1]:.4f}", f"{aug_scores[-1]:.4f}",
                 f"{100*(aug_scores[-1]-base_scores[-1]):+.2f}"]
        cells.extend(f"{b[k]:.4f} / {a[k]:.4f}" for k in keys[1:])
        rows.append("| " + " | ".join(cells) + " |")
        by_id = {item["classId"]: item for item in base["per_class"]}
        for item in aug["per_class"]:
            earlier = by_id[item["classId"]]
            class_rows.append(f"| {label} | {item['className']} | {earlier['AP50-95']:.4f} | "
                              f"{item['AP50-95']:.4f} | {earlier['recall']:.4f} | {item['recall']:.4f} |")
    rows += ["", "## 各类手势", "", "| 条件 | 类别 | 基线 AP50–95 | 增强 AP50–95 | 基线 Recall | 增强 Recall |",
             "|---|---|---:|---:|---:|---:|", *class_rows, "",
             "所有退化条件都来自同一批验证原图。随机种子为 42，比较的是两种增强联合启用的效果。"
             "真实摄像头上的点击成功率、误触和 FPS 需要单独测量。", "",
             "[原始指标与权重哈希](./augmentation_pair_report.json) · [对比图](./map_comparison.png)"]

    fig, ax = plt.subplots(figsize=(7.6, 3.8), layout="constrained")
    x = list(range(len(conditions)))
    ax.bar([v - .18 for v in x], base_scores, .36, label="Baseline", color="#424e65")
    ax.bar([v + .18 for v in x], aug_scores, .36, label="Brightness + motion blur", color="#ba761d")
    ax.set(xticks=x, xticklabels=[v[2] for v in conditions], ylim=(0, 1), ylabel="Validation mAP50–95")
    ax.legend(loc="lower left", frameon=True)
    fig.savefig(output_dir / "map_comparison.png", dpi=180)
    plt.close(fig)
    temporary = output_dir / "comparison.md.tmp"
    temporary.write_text("\n".join(rows) + "\n", encoding="utf-8")
    temporary.replace(output_dir / "comparison.md")
