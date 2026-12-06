# HaGRID preparation quality report

Seed: `42`

## Split sizes

|split|images|users|
|---|---:|---:|
|train|4882|2114|
|val|1115|497|
|test|996|474|

## Leakage checks

- user_id intersections: `{'train_val': 0, 'train_test': 0, 'val_test': 0}`
- image SHA-256 intersections: `{'train_val': 0, 'train_test': 0, 'val_test': 0}`
- invalid YOLO boxes: `0`

## Fixed browser/Python validation list

`manifests/val_fixed_30.txt` contains 30 validation images with all four labels.
