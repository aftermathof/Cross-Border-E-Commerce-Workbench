// Local CLI baselines for older in-memory records. Explicit session data takes priority.
export function contextUsage(row) {
  const usage = {...row};
  if (!usage.window) {
    if (row.provider === 'Antigravity' && /^gemini-4-hydrogen-(low|medium|high|xhigh)$/.test(row.model)) {
      usage.window = 1048576;
      usage.windowSource = 'Hydrogen · ACP 窗口';
    } else if (row.provider === 'Codex' && row.model === 'gpt-6.3-astra') {
      usage.window = 258400;
      usage.windowSource = 'Codex 默认有效窗口';
    }
  }
  if (usage.used == null) {
    if (row.lastStepTokens != null) {
      usage.used = row.lastStepTokens;
      usage.usedSource = '最近一步 Token';
    } else if (!row.compacted && !(row.turns > 1) && row.input != null && row.outputTokens != null) {
      const sum = row.input + row.outputTokens;
      if (sum > 0 && (!usage.window || sum <= usage.window)) {
        usage.used = sum;
        usage.usedSource = '按输入与输出估算';
      }
    }
  }
  return usage;
}
