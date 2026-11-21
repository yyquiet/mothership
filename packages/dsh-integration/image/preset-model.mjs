export const name = "mothership-preset-model";
export const inject = ["agentPresets", "agents"];

/** Records a preset default for blank sessions without changing the selection of resumed conversations. */
export function apply(ctx, { defaults }) {
  const selections = new Map(Object.entries(defaults));
  function applyDefault(agent, preset) {
    const selection = selections.get(preset);
    if (!selection) return;
    const boundary = ctx.agents.turnBoundaryOf(agent.session);
    if (boundary.lastTurn === 0 && boundary.openTurnStartSeq === null) agent.model.select(selection);
  }
  ctx.on("agent/created", ({ agent }) => {
    applyDefault(agent, ctx.agentPresets.composedPreset(agent.ctx));
  }, { global: true });
  ctx.on("agent-preset/selected", (id, preset) => {
    const agent = ctx.agents.get(id);
    if (agent) applyDefault(agent, preset);
  }, { global: true });
}
