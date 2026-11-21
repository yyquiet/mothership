export const name = "mothership-persona";
export const inject = ["systemPrompt"];

/** Registers enterprise instructions as literal text in the current preset scope. */
export function apply(ctx, config) {
  ctx.effect(() => ctx.systemPrompt.section({
    name: "mothership:agent-instructions",
    order: 20,
    text: config.text,
    interpolate: false,
  }));
}
