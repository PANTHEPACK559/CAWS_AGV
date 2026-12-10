# 独立交叉审核单模板（REVIEW_XX）

- **对应执行单**：`ORDER_XX`
- **审核对象**：执行单草稿 / 代码 `git diff` 与验收日志
- **审核人**：Codex

---

## 1. 致命阻塞项（Must Fix Before Proceeding）
- [ ] 描述具体数学/逻辑/接口漏洞、涉及文件与行号：

## 2. 边界风险与构造反例（Edge Cases & Counterexamples）
- **反例 1**（如零速边界、轮向跨 ±90°/±180° 分支、转轮扫掠出界、`β_i=0` 奇点等）：
  - 输入条件：
  - 预期失效表现：
  - 建议防线：

## 3. 伪通过检查（Verification Integrity）
- [ ] 是否存在求解器成功但物理密采超限？
- [ ] 是否把 `T_solve`、`T_plan`、`T_meas` 混淆？
- [ ] 是否存在静默放宽容差、裁角、滤波或失败回退冒充成功？

## 4. 审核结论
- `REJECT（退回修改）` / `PASS_WITH_CONDITIONS（附条件放行）` / `PASS（通过）`
