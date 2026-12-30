# 设计、冻结与验收
按项目约定核实根目录、project_id、原生 exp_id、授权和停止点。仅讨论不落盘。沿用已核验成果。使用 assets/spec-template.md，UTF-8、两空格缩进，数组用 JSON。正文只写问题、假设、设计和定性人工核查。设计交代样本键与分母、时空支持、对照、估计量、区间、多重性、已见结果和隔离边界。

## 唯一判据
硬条件只写 YAML checks，每项唯一 id、name、项目内相对 source、JSON 点路径或 JSON Pointer path、operator、同类型 expected、severity、on_failure。eq/ne 比较标量，lt/le/gt/ge 比较数值。sha256 可直接验文件或字段，对照摘要或 "@相对路径"。manifest 不填 path，expected 为 true，核对项目相对 JSON 映射或清单同目录 sha256sum。关键读数加 report: true。
blocking 用 pause 或 pause_and_amend，advisory 用 report。只有探索的阻断性 post 数值判据可预设 record_negative。技术失败、缺证据或 UNKNOWN 停止受影响分支，不自动调参。人工项另判。

## Standard
探索用 exploratory 且 uses_confirmatory_labels 为 false。单次运行省略 stages、applies_to 和 phase。至少一项阻断检查。render-checks 输出表和原稿摘要，确认输入、隔离、授权与判据一次后，直接用该摘要 freeze 原稿，无需 save。只生成 research_specs/<exp_id>/spec.v1.md。执行时核对冻结摘要，最终运行一次 verify。

## Strict
设置 tier 为 Strict。正式验证用 confirmatory，事前锁定主比较，design_locked 和 independent_evaluation 为 true。origin 为 independent 或 exploration，后者填写冻结探索的 parent_exp_id、parent_revision、parent_sha256。复现用 reproduction，写明版本与容差。
stages 按依赖顺序声明，如 prepare: []、fit: ["prepare"]。每项写 applies_to 和 phase，每阶段至少一项 blocking post；每阶段 pre 用 blocking 的 isolation_ok eq true（path 为 isolation_ok）检查训练折、验证集及时间边界，须由实际划分证据计算。综合阶段可用 collect 接收负结果，不能放行下游。
save 后对返回的草案运行 render-checks。获授权后用审阅摘要 freeze 该草案，单独保存冻结摘要，远端独立比对。各阶段前后各跑 gate，只放行指定阶段，最终 verify。修订记前版摘要、原因、时间、已见结果和失效范围。

## 证据
执行脚本把实际规格 SHA-256 写入 qc_source 及所有阻断 JSON 的 spec.sha256。最终 QC 的 negative_results 按检查 ID 记录 source_sha256 和非空 reason，Strict 无负结果也写 {}。有负结果时填 skipped_stages 有序列表和 downstream_auto_approved 为 false，负结果证据与最终 QC 分文件。验收退出码 0/1/2 对应 PASS/FAIL/UNKNOWN，另查负结果及人工项。

模型或分组比较须核对共同样本主键及排除样本去向（不能仅看样本量相等），配对口径不清时暂停比较结论。所有阻断项（含隔离、完整性与关键指标复算）均须由实测数据或独立检查计算得出，缺底层证据记 `UNKNOWN`（退出码 `2`），不得凭文本声明或硬编码 `true` 放行。论文写作或封盘阶段核对正文、图表与源表数字时，直接只读回溯冻结产物与 `qc_source`，不新建规格。

历史审计仅用项目外 retrospective 描述（spec_status 为 retrospective，research_mode 为 audit），按原证据直接核对 checks，不补造事前协议，不写项目。
