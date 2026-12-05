'use strict';
// Where the IDE coach sits: inside the target window, at the selected top corner with a small margin.
function coachBounds(ide, size, corner = 'right') {
  const width = size.width, height = size.height, margin = 16;
  const room = corner === 'left' ? margin : Math.max(margin, (ide.width || 0) - width - margin);
  return {
    x: Math.round((ide.x || 0) + room),
    y: Math.round((ide.y || 0) + margin),
    width, height
  };
}
module.exports = { coachBounds };
