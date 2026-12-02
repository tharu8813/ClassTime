'use strict';
// Where the IDE coach sits: inside the target window, toward the top-right, with a small margin.
function coachBounds(ide, size) {
  const width = size.width, height = size.height, margin = 16;
  const room = Math.max(margin, (ide.width || 0) - width - margin);
  return {
    x: Math.round((ide.x || 0) + room),
    y: Math.round((ide.y || 0) + margin),
    width, height
  };
}
module.exports = { coachBounds };
