/* How a lifecycle step names who asked for it (stored with the school and in the trail) */
export const actorLabel = actor =>
  actor?.email ? actor.email : actor?.cli ? `cli:${actor.cli}` : actor?.system ? `system:${actor.system}` : "unknown";
