---
schema_version: 4
tier: Standard
project_id: REPLACE_PROJECT
exp_id: REPLACE_ID
revision: 1
spec_status: draft
research_mode: exploratory
uses_confirmatory_labels: false
qc_source: outputs/REPLACE_RUN/qc.json
checks:
  - id: integrity
    name: protected_inputs_changed
    source: outputs/REPLACE_RUN/qc.json
    path: protected_inputs_changed
    operator: eq
    expected: 0
    severity: blocking
    on_failure: pause
---
# REPLACE_QUESTION
## 假设
REPLACE_HYPOTHESIS
## 设计
REPLACE_DESIGN（写清样本主键与分母、排除去向、对照与配对口径、主指标与区间、隔离边界）
## 人工核查
REPLACE_REVIEW（核对预设假设覆盖、负结果/不可检验项及结论适用边界）
