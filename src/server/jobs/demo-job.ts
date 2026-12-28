import type { JobExecutor } from './executor.js';

export interface DemoStepRunner {
  run(step: 1 | 2 | 3, prevOutputs: string[]): Promise<string>;
}

/**
 * 阶段 1 验收用三步示例任务处理器：
 * 每步调用传入的模型/回调并将结果写入 `job_steps`，
 * 用于验证进程强杀后重启显示“已中断”、继续后第 1/2 步零重复调用。
 */
export function registerThreeStepDemoJob(executor: JobExecutor, runner: DemoStepRunner): void {
  executor.register('setup_concepts', async (ctx) => {
    const s1 = await ctx.runStep({
      stepKey: 'demo_step_1',
      label: '步骤 1/3：构思基础概念',
      doneIndex: 1,
      totalSteps: 3,
      hashInput: { bookId: ctx.job.bookId, seed: ctx.job.params.seed ?? 'default' },
      compute: () => runner.run(1, []),
    });

    const s2 = await ctx.runStep({
      stepKey: 'demo_step_2',
      label: '步骤 2/3：推演核心冲突',
      doneIndex: 2,
      totalSteps: 3,
      hashInput: { prev: s1 },
      compute: () => runner.run(2, [s1]),
    });

    await ctx.runStep({
      stepKey: 'demo_step_3',
      label: '步骤 3/3：整理最终方案',
      doneIndex: 3,
      totalSteps: 3,
      hashInput: { prev: [s1, s2] },
      compute: () => runner.run(3, [s1, s2]),
    });
  });
}
