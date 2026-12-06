#!/usr/bin/env bash
# Start in tmux on the selected physical GPU. A completed arm can be skipped on restart.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
CODE=ml
OUT=results/brightness_motion_pair
GPU_INDEX="${1:?expected a physical GPU index}"
mkdir -p "$OUT" logs
exec 9>"$OUT/pair.lock"
if [[ ${2:-} == --continue-after-active ]]; then
  flock 9
else
  flock -n 9 || { echo "A paired run is already active"; exit 1; }
fi
if [[ -s "$OUT/baseline.complete" && -s "$OUT/brightness-motion.complete" &&
      -s results/augmentation_pair_formal/comparison.md && $(cat "$OUT/phase") == complete ]]; then
  exit 0
fi
export PYTHONUNBUFFERED=1 GESTURE_CACHE_RAM=1 GESTURE_WORKERS=0
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1
export YOLO_AUTOINSTALL=false PYTHONNOUSERSITE=1
set_phase() { echo "$*" > "$OUT/phase.tmp"; mv "$OUT/phase.tmp" "$OUT/phase"; }
trap 'set_phase "FAILED line=$LINENO rc=$?"' ERR
check_gpu() {
  local uuid active free
  uuid=$(nvidia-smi -i "$GPU_INDEX" --query-gpu=uuid --format=csv,noheader)
  while true; do
    active=$(nvidia-smi --query-compute-apps=gpu_uuid,pid,used_memory --format=csv,noheader)
    free=$(nvidia-smi -i "$GPU_INDEX" --query-gpu=memory.free --format=csv,noheader,nounits)
    if (( free >= 16384 )); then
      if ! grep -Fq "$uuid" <<< "$active"; then return 0; fi
      if [[ -s "$OUT/brightness-motion.complete" ]]; then
        echo "Continuing the paired experiment on $uuid, ${free} MiB free; current applications:"
        grep -F "$uuid" <<< "$active"
        return 0
      fi
    fi
    echo "$(date -Is) waiting for training GPU $GPU_INDEX (${free} MiB free)"
    sleep 60
  done
}
set_phase "checking resources"
check_gpu
sha256sum -c <<'HASHES'
31e20dde3def09e2cf938c7be6fe23d9150bbbe503982af13345706515f2ef95  weights/yolov8n.pt
5b1933e3fcca24f1c0784826ec362bcefd96857daa50b0de2e42f9551c8012dc  data/hagrid/manifests/train.tsv
d67e8bb8a3ea363ee4620e079ee6a35a4a7c53c8ee4044d120f95d2213a3180a  data/hagrid/manifests/val.tsv
HASHES
python -c 'import sys,torch,torchvision,cv2,ultralytics,numpy; print(sys.executable,sys.version,torch.__version__,torchvision.__version__,torch.version.cuda,cv2.__version__,ultralytics.__version__,numpy.__version__)' > "$OUT/environment.txt"
sha256sum "$CODE"/{train_baseline.py,brightness_motion.py,run_photometric_pair.sh} \
  weights/yolov8n.pt data/hagrid/data.yaml data/hagrid/manifests/{train,val}.tsv > "$OUT/inputs-current.sha256"
for arm in brightness-motion baseline; do
  if [[ $arm == baseline ]]; then name=yolov8n_matched_baseline_416_seed42
  else name=yolov8n_brightness_motion_416_seed42; fi
  if [[ -f "$OUT/$arm.complete" ]]; then continue; fi
  resume=()
  if [[ -s "runs/$name/weights/last.pt" ]]; then resume=(--resume "$PWD/runs/$name/weights/last.pt"); fi
  set_phase "training $arm"
  echo "$(date -Is) training $arm on GPU $GPU_INDEX"
  check_gpu
  python "$CODE/train_baseline.py" --data "$PWD/data/hagrid/data.yaml" --weights "$PWD/weights/yolov8n.pt" \
    --project "$PWD/runs" --name "$name" --photometric "$arm" --device "$GPU_INDEX" --epochs 60 --batch 16 \
    "${resume[@]}" >> "logs/photometric-$arm.log" 2>&1
  test -s "runs/$name/weights/best.pt"
  sha256sum "runs/$name/weights/best.pt" "runs/$name/results.csv" > "$OUT/$arm.complete"
done
set_phase "training complete"
echo "$(date -Is) both training arms finished"
check_gpu
set_phase "paired validation"
python "$CODE/eval_augmentation_pair.py" --data "$PWD/data/hagrid/data.yaml" --device "$GPU_INDEX" \
  --model "matched_baseline=$PWD/runs/yolov8n_matched_baseline_416_seed42/weights/best.pt" \
  --model "brightness_motion=$PWD/runs/yolov8n_brightness_motion_416_seed42/weights/best.pt" \
  --output-dir "$PWD/results/augmentation_pair_formal" >> logs/photometric-paired-val.log 2>&1
set_phase "complete"
