// Stable application ports over one backend's replaceable execution context.
// The durable queue owns task admission; this slot owns non-queue preparations.
export const createExecutionBackendSlot = ({ backendId, context }) => {
  let current = context, calls = 0, changing = false;
  const busy = () => Object.assign(new Error('目标测试后端仍有操作或准备资源，配置等待应用。'), {
    code: 'OPERATOR_TEST_BACKEND_BUSY', status: 409, details: { backendId },
  });
  return {
    current: () => current,
    port: key => Object.freeze(Object.fromEntries(Object.entries(current[key]).map(([name, value]) =>
      [name, typeof value !== 'function' ? value : async (...args) => {
        if (changing) throw busy();
        const selected = current[key];
        calls++;
        try { return await selected[name](...args); }
        finally { calls--; }
      }]))),
    async replace({ build, register }) {
      if (changing || calls || current.hasPendingOperations?.()) throw busy();
      changing = true;
      try {
        if (await current.preparation.hasBarrier()) throw busy();
        const next = build();
        await register(next.tool);
        current.environments.clear();
        current = next;
        return current;
      } finally { changing = false; }
    },
  };
};
