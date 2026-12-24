// The real core, ready only after a fixed delay, for the rows that act while the
// core loads. Without it the load window depends on how the rig delivers messages.

await new Promise((resolve) => setTimeout(resolve, 400));

export * from '../../AmbientFX.js';
